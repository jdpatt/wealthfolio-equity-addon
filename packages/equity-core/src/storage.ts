/**
 * Storage layer over an injected async, string-only KV (verified SDK shape: get -> string|null,
 * set(key, string), delete). This layer owns JSON serialization.
 *
 * SIZE CAP DECISION: Wealthfolio enforces 250_000 bytes on the whole serialized row
 * {addon_id, key, value}, not on the value alone. So the cap here is measured as the UTF-8 byte
 * length of JSON.stringify({addon_id: addonId, key, value}) (addonId configurable, default
 * "equity"), which also accounts for the extra escaping of the JSON-in-a-string value.
 * Sales chunk packing uses the same exact measure.
 *
 * Write order: record(s) first, then index (so a crash leaves an unindexed record, which
 * repairIndex() can re-adopt, never an index entry pointing at nothing). Deletes run the other
 * way round (index first, then record) for the same reason.
 * Single-writer assumption: index updates are read-modify-write with no locking.
 */
import { yearOf, type ISODate } from "./dates.js";
import type { Award, EsppOffering, SaleEvent, Settings, WithholdingSplit } from "./model.js";
import { DEFAULT_SETTINGS } from "./model.js";

export interface KeyValueStore {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
  delete(key: string): Promise<void>;
}

export const DEFAULT_MAX_VALUE_BYTES = 250_000;
/**
 * 2 (0.6.0): withholding split into federal, state and other. 3 (0.8.0): those buckets renamed to income tax,
 * regional tax and social. Older data is migrated on read.
 */
export const CURRENT_SCHEMA_VERSION = 3;
export const EXPORT_FORMAT = "equity-core-export";
const KEY_RE = /^[A-Za-z0-9_.:-]{1,128}$/;
const ID_RE = /^[A-Za-z0-9_.-]{1,64}$/; // no ':' so ids cannot collide with key structure

export type StorageErrorCode = "invalid-key" | "invalid-id" | "too-large" | "unsupported-schema" | "corrupt" | "invalid-import";

export class EquityStorageError extends Error {
  constructor(
    readonly code: StorageErrorCode,
    message: string,
  ) {
    super(message);
    this.name = new.target.name;
  }
}
export class InvalidKeyError extends EquityStorageError {
  constructor(key: string) {
    super("invalid-key", `Invalid storage key: ${JSON.stringify(key)}`);
  }
}
export class ValueTooLargeError extends EquityStorageError {
  constructor(
    readonly key: string,
    readonly bytes: number,
    readonly maxBytes: number,
  ) {
    super("too-large", `Value for ${key} is ${bytes} bytes, over the ${maxBytes} byte cap`);
  }
}
export class UnsupportedSchemaError extends EquityStorageError {
  constructor(readonly found: unknown) {
    super("unsupported-schema", `Unsupported schema version ${String(found)} (this build supports up to ${CURRENT_SCHEMA_VERSION})`);
  }
}
export class StorageCorruptionError extends EquityStorageError {
  constructor(message: string) {
    super("corrupt", message);
  }
}

export function validateKey(key: string): string {
  if (typeof key !== "string" || !KEY_RE.test(key)) throw new InvalidKeyError(String(key));
  return key;
}
function assertId(id: string): string {
  if (typeof id !== "string" || !ID_RE.test(id)) throw new EquityStorageError("invalid-id", `Invalid id: ${JSON.stringify(id)}`);
  return id;
}

/** Bytes of the whole storage row the host will measure against the cap. */
export function rowBytes(addonId: string, key: string, value: string): number {
  return utf8Length(JSON.stringify({ addon_id: addonId, key, value }));
}
/** Extra bytes a string adds to a row once JSON-escaped (additive over concatenation). */
const escapedLength = (s: string): number => utf8Length(JSON.stringify(s)) - 2;

export function utf8Length(s: string): number {
  let n = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 0x80) n += 1;
    else if (c < 0x800) n += 2;
    else if (c >= 0xd800 && c <= 0xdbff) {
      n += 4;
      i++;
    } else n += 3;
  }
  return n;
}

export const Keys = {
  index: "eq:index",
  settings: "eq:settings",
  priceCache: "eq:cache:prices",
  award: (id: string) => validateKey(`eq:award:${assertId(id)}`),
  espp: (id: string) => validateKey(`eq:espp:${assertId(id)}`),
  sales: (year: number, chunk = 0) => validateKey(chunk === 0 ? `eq:sales:${year}` : `eq:sales:${year}:${chunk}`),
} as const;

// ------------------------------------------------------------------ shapes
export interface EquityIndex {
  schemaVersion: number;
  awardIds: string[];
  offeringIds: string[];
  /** year -> number of chunks (base `eq:sales:<year>` plus `:1`, `:2`, ...). Sale ids live inside chunks. */
  saleChunks: Record<string, number>;
  /** record name ("settings", "award:<id>", "espp:<id>", "sales:<year>") -> ISO timestamp. */
  modified: Record<string, string>;
}

export interface PriceCache {
  fetchedAt: string;
  prices: Record<string, { price: number; asOf: ISODate | null }>;
}

interface SalesChunk {
  year: number;
  sales: SaleEvent[];
}

export interface ExportBundle {
  format: typeof EXPORT_FORMAT;
  schemaVersion: number;
  exportedAt: string;
  index: EquityIndex;
  settings: Settings | null;
  awards: Award[];
  offerings: EsppOffering[];
  sales: Record<string, SaleEvent[]>;
}

export interface RepairCandidates {
  awardIds?: readonly string[];
  offeringIds?: readonly string[];
  /** Years to probe for sale chunks (no list-keys API exists, so unknown years must be named). */
  saleYears?: readonly number[];
}

export interface RepairReport {
  addedAwards: string[];
  removedAwards: string[];
  addedOfferings: string[];
  removedOfferings: string[];
  saleChunks: Record<string, number>;
}

export interface RepositoryOptions {
  /** Cap applied to the whole serialized row (see header). Default 250_000. */
  maxValueBytes?: number;
  addonId?: string;
  /** Injected clock for `modified` stamps (default: new Date().toISOString()). */
  now?: () => string;
}

const emptyIndex = (): EquityIndex => ({ schemaVersion: CURRENT_SCHEMA_VERSION, awardIds: [], offeringIds: [], saleChunks: {}, modified: {} });
const uniq = <T>(xs: readonly T[]): T[] => [...new Set(xs)];

export class EquityRepository {
  readonly maxValueBytes: number;
  readonly addonId: string;
  private readonly now: () => string;

  constructor(
    private readonly kv: KeyValueStore,
    opts: RepositoryOptions = {},
  ) {
    this.maxValueBytes = opts.maxValueBytes ?? DEFAULT_MAX_VALUE_BYTES;
    this.addonId = opts.addonId ?? "equity";
    this.now = opts.now ?? (() => new Date().toISOString());
  }

  // ---------------------------------------------------------- low level
  /** Validates key, enforces the byte cap, then writes JSON text. Nothing is written on failure. */
  private async putJson(key: string, value: unknown): Promise<void> {
    validateKey(key);
    const text = JSON.stringify(value);
    const bytes = rowBytes(this.addonId, key, text);
    if (bytes > this.maxValueBytes) throw new ValueTooLargeError(key, bytes, this.maxValueBytes);
    await this.kv.set(key, text);
  }

  private async getJson<T>(key: string): Promise<T | null> {
    validateKey(key);
    const raw = await this.kv.get(key);
    if (raw === null || raw === undefined) return null;
    try {
      return JSON.parse(raw) as T;
    } catch {
      throw new StorageCorruptionError(`Value at ${key} is not valid JSON`);
    }
  }

  // ---------------------------------------------------------- index
  async getIndex(): Promise<EquityIndex> {
    const idx = await this.getJson<Partial<EquityIndex>>(Keys.index);
    if (!idx) return emptyIndex();
    const v = idx.schemaVersion;
    if (typeof v !== "number" || !Number.isInteger(v) || v < 1) throw new StorageCorruptionError("Index has no valid schemaVersion");
    if (v > CURRENT_SCHEMA_VERSION) throw new UnsupportedSchemaError(v);
    return { ...emptyIndex(), ...idx, schemaVersion: v };
  }

  private async updateIndex(mutate: (idx: EquityIndex) => void): Promise<void> {
    const idx = await this.getIndex();
    mutate(idx);
    await this.putJson(Keys.index, idx);
  }

  // ---------------------------------------------------------- settings
  async getSettings(): Promise<Settings> {
    return normalizeSettings(await this.getJson<unknown>(Keys.settings));
  }
  async saveSettings(settings: Settings): Promise<void> {
    await this.putJson(Keys.settings, settings);
    await this.updateIndex((i) => void (i.modified["settings"] = this.now()));
  }

  // ---------------------------------------------------------- awards
  async getAward(id: string): Promise<Award | null> {
    const a = await this.getJson<Award>(Keys.award(id));
    return a && normalizeAward(a);
  }
  async listAwards(): Promise<Award[]> {
    return this.loadMany((await this.getIndex()).awardIds, (id) => this.getAward(id));
  }
  async saveAward(award: Award): Promise<void> {
    const key = Keys.award(award.id);
    await this.putJson(key, award);
    await this.updateIndex((i) => {
      if (!i.awardIds.includes(award.id)) i.awardIds.push(award.id);
      i.modified[`award:${award.id}`] = this.now();
    });
  }
  async deleteAward(id: string): Promise<void> {
    const key = Keys.award(id);
    await this.updateIndex((i) => {
      i.awardIds = i.awardIds.filter((x) => x !== id);
      delete i.modified[`award:${id}`];
    });
    await this.kv.delete(key);
  }

  // ---------------------------------------------------------- ESPP offerings
  async getOffering(id: string): Promise<EsppOffering | null> {
    return this.getJson<EsppOffering>(Keys.espp(id));
  }
  async listOfferings(): Promise<EsppOffering[]> {
    return this.loadMany((await this.getIndex()).offeringIds, (id) => this.getOffering(id));
  }
  async saveOffering(o: EsppOffering): Promise<void> {
    const key = Keys.espp(o.id);
    await this.putJson(key, o);
    await this.updateIndex((i) => {
      if (!i.offeringIds.includes(o.id)) i.offeringIds.push(o.id);
      i.modified[`espp:${o.id}`] = this.now();
    });
  }
  async deleteOffering(id: string): Promise<void> {
    const key = Keys.espp(id);
    await this.updateIndex((i) => {
      i.offeringIds = i.offeringIds.filter((x) => x !== id);
      delete i.modified[`espp:${id}`];
    });
    await this.kv.delete(key);
  }

  private async loadMany<T>(ids: readonly string[], load: (id: string) => Promise<T | null>): Promise<T[]> {
    const out: T[] = [];
    for (const id of ids) {
      const r = await load(id);
      if (r) out.push(r); // dangling index entries are skipped; repairIndex() drops them
    }
    return out;
  }

  // ---------------------------------------------------------- sales
  /** Greedy packing into chunks that each serialise to <= maxValueBytes. */
  private packSales(year: number, sales: readonly SaleEvent[]): SaleEvent[][] {
    const emptyText = JSON.stringify({ year, sales: [] });
    const overheadFor = (n: number) => rowBytes(this.addonId, Keys.sales(year, n), emptyText);
    const chunks: SaleEvent[][] = [];
    let cur: SaleEvent[] = [];
    let size = overheadFor(0);
    for (const s of sales) {
      const len = escapedLength(JSON.stringify(s));
      const add = len + (cur.length ? 1 : 0); // comma separator
      if (cur.length && size + add > this.maxValueBytes) {
        chunks.push(cur);
        cur = [];
        size = overheadFor(chunks.length);
      }
      const addNow = len + (cur.length ? 1 : 0);
      if (size + addNow > this.maxValueBytes) {
        throw new ValueTooLargeError(Keys.sales(year, chunks.length), size + addNow, this.maxValueBytes);
      }
      cur.push(s);
      size += addNow;
    }
    if (cur.length) chunks.push(cur);
    return chunks;
  }

  async getSales(year: number): Promise<SaleEvent[]> {
    const count = (await this.getIndex()).saleChunks[String(year)] ?? 0;
    const out: SaleEvent[] = [];
    for (let n = 0; n < count; n++) {
      const c = await this.getJson<SalesChunk>(Keys.sales(year, n));
      if (c) out.push(...c.sales);
    }
    return out;
  }

  /** Replaces all sales for a year, spilling to `eq:sales:<year>:<n>` chunks when near the cap. */
  async saveSales(year: number, sales: readonly SaleEvent[]): Promise<void> {
    const chunks = this.packSales(year, sales);
    const oldCount = (await this.getIndex()).saleChunks[String(year)] ?? 0;
    for (let n = 0; n < chunks.length; n++) await this.putJson(Keys.sales(year, n), { year, sales: chunks[n] } satisfies SalesChunk);
    await this.updateIndex((i) => {
      if (chunks.length === 0) {
        delete i.saleChunks[String(year)];
        delete i.modified[`sales:${year}`];
      } else {
        i.saleChunks[String(year)] = chunks.length;
        i.modified[`sales:${year}`] = this.now();
      }
    });
    for (let n = chunks.length; n < oldCount; n++) await this.kv.delete(Keys.sales(year, n)); // stale tail, after index
  }

  /** Insert or replace by id inside the year of `sale.sellDate`; keeps (sellDate, id) order. */
  async upsertSale(sale: SaleEvent): Promise<void> {
    const year = yearOf(sale.sellDate);
    const all = (await this.getSales(year)).filter((s) => s.id !== sale.id);
    all.push(sale);
    all.sort((a, b) => (a.sellDate < b.sellDate ? -1 : a.sellDate > b.sellDate ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    await this.saveSales(year, all);
  }

  /** Every stored sale, oldest year first. */
  async listSales(): Promise<SaleEvent[]> {
    const years = Object.keys((await this.getIndex()).saleChunks).map(Number).sort((a, b) => a - b);
    const out: SaleEvent[] = [];
    for (const y of years) out.push(...(await this.getSales(y)));
    return out;
  }

  /**
   * Inserts or replaces many sales by id, writing each year touched once. A sale whose date moved to
   * another year is removed from the old year, so an id is never stored twice.
   */
  async upsertSales(sales: readonly SaleEvent[]): Promise<void> {
    if (sales.length === 0) return;
    const byYear = new Map<number, SaleEvent[]>();
    for (const s of sales) byYear.set(yearOf(s.sellDate), [...(byYear.get(yearOf(s.sellDate)) ?? []), s]);
    const ids = new Set(sales.map((s) => s.id));
    const indexed = Object.keys((await this.getIndex()).saleChunks).map(Number);
    for (const year of new Set([...indexed, ...byYear.keys()])) {
      const before = await this.getSales(year);
      const batch = byYear.get(year) ?? [];
      const kept = before.filter((s) => !ids.has(s.id));
      if (batch.length === 0 && kept.length === before.length) continue;
      const all = [...kept, ...batch];
      all.sort((a, b) => (a.sellDate < b.sellDate ? -1 : a.sellDate > b.sellDate ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
      await this.saveSales(year, all);
    }
  }

  /** Removes every sale recorded from one Wealthfolio activity (unmapping a SELL). */
  async deleteSalesForActivity(activityId: string, sellDate: ISODate): Promise<void> {
    const year = yearOf(sellDate);
    await this.saveSales(
      year,
      (await this.getSales(year)).filter((s) => s.activityId !== activityId),
    );
  }

  async deleteSale(year: number, id: string): Promise<void> {
    await this.saveSales(
      year,
      (await this.getSales(year)).filter((s) => s.id !== id),
    );
  }

  // ---------------------------------------------------------- price cache (disposable, not indexed)
  getPriceCache(): Promise<PriceCache | null> {
    return this.getJson<PriceCache>(Keys.priceCache);
  }
  savePriceCache(c: PriceCache): Promise<void> {
    return this.putJson(Keys.priceCache, c);
  }
  clearPriceCache(): Promise<void> {
    return this.kv.delete(Keys.priceCache);
  }

  // ---------------------------------------------------------- repair
  /**
   * Rebuilds the index from known ids: the union of ids already in the index and `candidates`,
   * keeping those whose record exists and dropping dangling ones. Sale chunk counts are re-probed
   * for indexed years plus `candidates.saleYears`. A corrupt/missing index is rebuilt from
   * candidates alone. A future schema version still throws.
   */
  async repairIndex(candidates: RepairCandidates = {}): Promise<RepairReport> {
    let old: EquityIndex;
    try {
      old = await this.getIndex();
    } catch (e) {
      if (e instanceof StorageCorruptionError) old = emptyIndex();
      else throw e;
    }
    const keep = async (ids: string[], keyOf: (id: string) => string) => {
      const kept: string[] = [];
      for (const id of ids) if ((await this.kv.get(keyOf(id))) != null) kept.push(id);
      return kept;
    };
    const cleanIds = (ids: readonly string[] | undefined) => uniq((ids ?? []).filter((x) => ID_RE.test(x)));
    const awardIds = await keep(uniq([...old.awardIds, ...cleanIds(candidates.awardIds)]), Keys.award);
    const offeringIds = await keep(uniq([...old.offeringIds, ...cleanIds(candidates.offeringIds)]), Keys.espp);
    const years = uniq([...Object.keys(old.saleChunks), ...(candidates.saleYears ?? []).map(String)]);
    const saleChunks: Record<string, number> = {};
    for (const y of years) {
      let n = 0;
      while ((await this.kv.get(Keys.sales(Number(y), n))) != null) n++;
      if (n > 0) saleChunks[y] = n;
    }
    const modified: Record<string, string> = {};
    const stamp = this.now();
    const live = new Set([
      "settings",
      ...awardIds.map((i) => `award:${i}`),
      ...offeringIds.map((i) => `espp:${i}`),
      ...Object.keys(saleChunks).map((y) => `sales:${y}`),
    ]);
    for (const k of live) modified[k] = old.modified[k] ?? stamp;
    if ((await this.kv.get(Keys.settings)) == null) delete modified["settings"];

    const next: EquityIndex = { schemaVersion: CURRENT_SCHEMA_VERSION, awardIds, offeringIds, saleChunks, modified };
    await this.putJson(Keys.index, next);
    return {
      addedAwards: awardIds.filter((x) => !old.awardIds.includes(x)),
      removedAwards: old.awardIds.filter((x) => !awardIds.includes(x)),
      addedOfferings: offeringIds.filter((x) => !old.offeringIds.includes(x)),
      removedOfferings: old.offeringIds.filter((x) => !offeringIds.includes(x)),
      saleChunks,
    };
  }

  // ---------------------------------------------------------- export / import
  async exportAll(): Promise<ExportBundle> {
    const index = await this.getIndex();
    const sales: Record<string, SaleEvent[]> = {};
    for (const y of Object.keys(index.saleChunks)) sales[y] = await this.getSales(Number(y));
    return {
      format: EXPORT_FORMAT,
      schemaVersion: CURRENT_SCHEMA_VERSION,
      exportedAt: this.now(),
      index,
      settings: await this.getJson<Settings>(Keys.settings),
      awards: await this.listAwards(),
      offerings: await this.listOfferings(),
      sales,
    };
  }

  async exportJson(): Promise<string> {
    return JSON.stringify(await this.exportAll(), null, 2);
  }

  /**
   * Imports a bundle (object or JSON text). Rejects unknown/future schema versions before writing
   * anything. mode "replace" (default) removes existing records absent from the bundle; "merge"
   * keeps them. Records are written first, the index last, stale records removed after.
   */
  async importAll(input: ExportBundle | string, opts: { mode?: "replace" | "merge" } = {}): Promise<void> {
    const mode = opts.mode ?? "replace";
    let b: unknown;
    try {
      b = typeof input === "string" ? JSON.parse(input) : input;
    } catch {
      throw new EquityStorageError("invalid-import", "Import is not valid JSON");
    }
    const bundle = b as Partial<ExportBundle> | null;
    if (!bundle || typeof bundle !== "object" || bundle.format !== EXPORT_FORMAT) throw new EquityStorageError("invalid-import", "Not an equity-core export");
    const v = bundle.schemaVersion;
    if (typeof v !== "number" || !Number.isInteger(v) || v < 1) throw new EquityStorageError("invalid-import", "Missing or invalid schemaVersion");
    if (v > CURRENT_SCHEMA_VERSION) throw new UnsupportedSchemaError(v);
    if (!Array.isArray(bundle.awards) || !Array.isArray(bundle.offerings) || typeof bundle.sales !== "object" || bundle.sales === null) {
      throw new EquityStorageError("invalid-import", "Bundle is missing awards, offerings or sales");
    }
    const awards = bundle.awards;
    const offerings = bundle.offerings;
    const salesByYear = bundle.sales;
    for (const a of awards) assertId(a.id);
    for (const o of offerings) assertId(o.id);
    const chunkPlans = Object.entries(salesByYear).map(([y, list]) => {
      if (!/^\d{4}$/.test(y) || !Array.isArray(list)) throw new EquityStorageError("invalid-import", `Bad sales year ${y}`);
      return { year: Number(y), chunks: this.packSales(Number(y), list) }; // also enforces the cap up front
    });

    const old = await this.getIndexLenient();
    for (const a of awards) await this.putJson(Keys.award(a.id), normalizeAward(a));
    for (const o of offerings) await this.putJson(Keys.espp(o.id), o);
    for (const p of chunkPlans) {
      for (let n = 0; n < p.chunks.length; n++) await this.putJson(Keys.sales(p.year, n), { year: p.year, sales: p.chunks[n] });
    }
    if (bundle.settings) await this.putJson(Keys.settings, normalizeSettings(bundle.settings));

    const stamp = this.now();
    const next: EquityIndex = mode === "merge" ? { ...old, modified: { ...old.modified } } : emptyIndex();
    next.awardIds = uniq([...(mode === "merge" ? old.awardIds : []), ...awards.map((a) => a.id)]);
    next.offeringIds = uniq([...(mode === "merge" ? old.offeringIds : []), ...offerings.map((o) => o.id)]);
    next.saleChunks = mode === "merge" ? { ...old.saleChunks } : {};
    for (const p of chunkPlans) if (p.chunks.length) next.saleChunks[String(p.year)] = p.chunks.length;
    next.modified = { ...(mode === "merge" ? old.modified : bundle.index?.modified ?? {}) };
    for (const a of awards) next.modified[`award:${a.id}`] ??= stamp;
    for (const o of offerings) next.modified[`espp:${o.id}`] ??= stamp;
    if (bundle.settings) next.modified["settings"] ??= stamp;
    await this.putJson(Keys.index, next);

    if (mode === "replace") {
      for (const id of old.awardIds) if (!next.awardIds.includes(id)) await this.kv.delete(Keys.award(id));
      for (const id of old.offeringIds) if (!next.offeringIds.includes(id)) await this.kv.delete(Keys.espp(id));
      for (const [y, count] of Object.entries(old.saleChunks)) {
        const keepN = next.saleChunks[y] ?? 0;
        for (let n = keepN; n < count; n++) await this.kv.delete(Keys.sales(Number(y), n));
      }
      if (!bundle.settings) await this.kv.delete(Keys.settings);
    }
  }

  private async getIndexLenient(): Promise<EquityIndex> {
    try {
      return await this.getIndex();
    } catch (e) {
      if (e instanceof StorageCorruptionError) return emptyIndex();
      throw e;
    }
  }
}

/**
 * Defaults filled in, and only known keys kept, so fields dropped from Settings (e.g. taxRates and esppRates,
 * which moved to the tax addon) disappear from stored data and old exports on the next read or import.
 */
export function normalizeSettings(raw: unknown): Settings {
  const o = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const known = Object.entries(o).filter(([k]) => Object.hasOwn(DEFAULT_SETTINGS, k));
  const out = { ...DEFAULT_SETTINGS, ...Object.fromEntries(known) } as Settings;
  // Schema 1 had one election; it moves to income tax, to be split by the owner.
  if (o["withholding"] === undefined && typeof o["withholdElectionPct"] === "number") out.withholding = legacySplit(o["withholdElectionPct"]);
  else out.withholding = { ...DEFAULT_SETTINGS.withholding, ...renameSplit(out.withholding) };
  if (out.taxRules !== "us" && out.taxRules !== "none") out.taxRules = DEFAULT_SETTINGS.taxRules;
  out.withholdingLabels = stringRecord(out.withholdingLabels);
  out.manualCurrencies = stringRecord(out.manualCurrencies);
  return out;
}

/** The string values of a plain object, else an empty record. */
function stringRecord<T extends Record<string, string>>(v: unknown): T {
  if (!v || typeof v !== "object" || Array.isArray(v)) return {} as T;
  return Object.fromEntries(Object.entries(v).filter(([, x]) => typeof x === "string")) as T;
}

const legacySplit = (pct: number): WithholdingSplit => ({ incomeTaxPct: pct, regionalTaxPct: 0, socialPct: 0 });

/** Schema 2 bucket names, and the schema 3 names they became. */
const SCHEMA2_BUCKETS: Record<string, keyof WithholdingSplit> = { federalPct: "incomeTaxPct", statePct: "regionalTaxPct", otherPct: "socialPct" };

/** A schema 2 split (or partial override) with its buckets renamed; a schema 3 one comes back unchanged. */
function renameSplit<T extends Partial<WithholdingSplit>>(split: T): T {
  if (!split || typeof split !== "object" || !Object.keys(split).some((k) => Object.hasOwn(SCHEMA2_BUCKETS, k))) return split;
  return Object.fromEntries(Object.entries(split).map(([k, v]) => [SCHEMA2_BUCKETS[k] ?? k, v])) as T;
}

/**
 * Migrates an award to schema 3. Schema 1: its single election override becomes a full override with the
 * whole election as income tax, so the total (and the withheld shares) stay the same. Schema 2: the award's
 * override and each recorded vest's split get the new bucket names.
 */
export function normalizeAward(award: Award): Award {
  const legacy = (award as Award & { withholdElectionPct?: unknown }).withholdElectionPct;
  let out = award;
  if (legacy !== undefined) {
    const { withholdElectionPct: _drop, ...rest } = award as Award & { withholdElectionPct?: unknown };
    out = typeof legacy === "number" && rest.withholding === undefined ? { ...rest, withholding: legacySplit(legacy) } : rest;
  }
  const withholding = out.withholding && renameSplit(out.withholding);
  const vests = out.vests.map((v) => {
    const w = v.withholding && renameSplit(v.withholding);
    return w === v.withholding ? v : { ...v, withholding: w };
  });
  return withholding !== out.withholding || vests.some((v, i) => v !== out.vests[i]) ? { ...out, withholding, vests } : out;
}
