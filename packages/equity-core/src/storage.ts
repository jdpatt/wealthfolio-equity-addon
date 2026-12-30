/**
 * Storage layer over an injected async, string-only KV (verified SDK shape: get -> string|null,
 * set(key, string), delete). This layer owns JSON serialization.
 *
 * SIZE CAP DECISION: Wealthfolio enforces 250_000 bytes on the whole serialized row
 * {addon_id, key, value}, not on the value alone. So the cap here is measured as the UTF-8 byte
 * length of JSON.stringify({addon_id: addonId, key, value}) (addonId configurable, default
 * "equity"), which also accounts for the extra escaping of the JSON-in-a-string value.
 *
 * Write order: record(s) first, then index (so a crash leaves an unindexed record, which
 * repairIndex() can re-adopt, never an index entry pointing at nothing). Deletes run the other
 * way round (index first, then record) for the same reason.
 * Single-writer assumption: index updates are read-modify-write with no locking.
 */
import { renameSymbolInAssets, renameSymbolInSettings } from "./symbols.js";
import { compareStrings, yearOf, type ISODate } from "./dates.js";
import type { Award, EquityPlan, WithholdingSplit, EsppOffering, SaleEvent, Settings } from "./model.js";
import { DEFAULT_PLAN_ID, DEFAULT_SETTINGS } from "./model.js";

export interface KeyValueStore {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
  delete(key: string): Promise<void>;
}

export const DEFAULT_MAX_VALUE_BYTES = 250_000;
/** The only schema this build reads or writes. Older and newer data is refused. */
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
    super("unsupported-schema", `Unsupported schema version ${String(found)} (this build supports only ${CURRENT_SCHEMA_VERSION})`);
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
  assetRefs: "eq:assets",
  award: (id: string) => validateKey(`eq:award:${assertId(id)}`),
  espp: (id: string) => validateKey(`eq:espp:${assertId(id)}`),
  sales: (year: number) => validateKey(`eq:sales:${year}`),
} as const;

// ------------------------------------------------------------------ shapes
export interface EquityIndex {
  schemaVersion: number;
  awardIds: string[];
  offeringIds: string[];
  /** Years that have an `eq:sales:<year>` record, ascending. */
  saleYears: number[];
  /** record name ("settings", "award:<id>", "espp:<id>", "sales:<year>") -> ISO timestamp. */
  modified: Record<string, string>;
}

/** Where a symbol's quotes live in Wealthfolio, remembered from the last holding seen for it. */
export interface AssetRef {
  assetId: string;
  currency?: string;
  name?: string;
}
/** symbol (upper-cased) -> asset. */
export type AssetRefs = Record<string, AssetRef>;

interface SalesRecord {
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
  /** Years to probe for sales records (no list-keys API exists, so unknown years must be named). */
  saleYears?: readonly number[];
}

export interface RepairReport {
  addedAwards: string[];
  removedAwards: string[];
  addedOfferings: string[];
  removedOfferings: string[];
  saleYears: number[];
}

export interface RepositoryOptions {
  /** Cap applied to the whole serialized row (see header). Default 250_000. */
  maxValueBytes?: number;
  addonId?: string;
  /** Injected clock for `modified` stamps (default: new Date().toISOString()). */
  now?: () => string;
}

const emptyIndex = (): EquityIndex => ({ schemaVersion: CURRENT_SCHEMA_VERSION, awardIds: [], offeringIds: [], saleYears: [], modified: {} });
const uniq = <T>(xs: readonly T[]): T[] => [...new Set(xs)];
const sortedYears = (ys: readonly number[]): number[] => uniq(ys).sort((a, b) => a - b);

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
    await this.kv.set(key, this.checkedText(key, value));
  }

  /** The JSON text to store under `key`; throws ValueTooLargeError when the row would be over the cap. */
  private checkedText(key: string, value: unknown): string {
    validateKey(key);
    const text = JSON.stringify(value);
    const bytes = rowBytes(this.addonId, key, text);
    if (bytes > this.maxValueBytes) throw new ValueTooLargeError(key, bytes, this.maxValueBytes);
    return text;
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
    if (v !== CURRENT_SCHEMA_VERSION) throw new UnsupportedSchemaError(v);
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
    return this.getJson<Award>(Keys.award(id));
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
  async getSales(year: number): Promise<SaleEvent[]> {
    return (await this.getJson<SalesRecord>(Keys.sales(year)))?.sales ?? [];
  }

  /** Replaces all sales for a year in `eq:sales:<year>`; an empty list removes the record. */
  async saveSales(year: number, sales: readonly SaleEvent[]): Promise<void> {
    if (sales.length === 0) {
      await this.updateIndex((i) => {
        i.saleYears = i.saleYears.filter((y) => y !== year);
        delete i.modified[`sales:${year}`];
      });
      await this.kv.delete(Keys.sales(year));
      return;
    }
    await this.putJson(Keys.sales(year), { year, sales: [...sales] } satisfies SalesRecord);
    await this.updateIndex((i) => {
      i.saleYears = sortedYears([...i.saleYears, year]);
      i.modified[`sales:${year}`] = this.now();
    });
  }

  /** Every stored sale, oldest year first. */
  async listSales(): Promise<SaleEvent[]> {
    const out: SaleEvent[] = [];
    const years = (await this.getIndex()).saleYears;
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
    const indexed = (await this.getIndex()).saleYears;
    for (const year of new Set([...indexed, ...byYear.keys()])) {
      const before = await this.getSales(year);
      const batch = byYear.get(year) ?? [];
      const kept = before.filter((s) => !ids.has(s.id));
      if (batch.length === 0 && kept.length === before.length) continue;
      const all = [...kept, ...batch];
      all.sort((a, b) => compareStrings(a.sellDate, b.sellDate) || compareStrings(a.id, b.id));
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

  // ---------------------------------------------------------- asset refs (not indexed, not exported)
  async getAssetRefs(): Promise<AssetRefs> {
    return (await this.getJson<AssetRefs>(Keys.assetRefs)) ?? {};
  }
  saveAssetRefs(refs: AssetRefs): Promise<void> {
    return this.putJson(Keys.assetRefs, refs);
  }

  // ---------------------------------------------------------- symbols
  /**
   * Gives a stock its new symbol everywhere: awards, offerings, stored assets and what settings keep by symbol. Settings
   * are saved last.
   */
  async renameSymbols(renames: ReadonlyMap<string, string>): Promise<void> {
    for (const a of await this.listAwards()) if (renames.has(a.symbol)) await this.saveAward({ ...a, symbol: renames.get(a.symbol)! });
    for (const o of await this.listOfferings()) if (renames.has(o.symbol)) await this.saveOffering({ ...o, symbol: renames.get(o.symbol)! });
    let refs = await this.getAssetRefs();
    let settings = await this.getSettings();
    for (const [from, to] of renames) {
      refs = renameSymbolInAssets(refs, from, to);
      settings = renameSymbolInSettings(settings, from, to);
    }
    await this.saveAssetRefs(refs);
    await this.saveSettings(settings);
  }

  /**
   * Version 1.0.0 could keep its own symbol for a stock and list Wealthfolio's tickers for it (`Settings.tickers`,
   * current first). Such records take Wealthfolio's current ticker as their symbol; the setting then goes, last, so
   * a run that was cut short is repeated.
   */
  async adoptTickers(stored?: unknown): Promise<void> {
    const tickers = stored ?? (await this.getJson<{ tickers?: unknown }>(Keys.settings))?.tickers;
    if (!tickers || typeof tickers !== "object") return;
    const renames = new Map(Object.entries(tickers).flatMap(([from, list]) => {
      const to: unknown = Array.isArray(list) ? list[0] : null;
      return typeof to === "string" && to && to !== from ? [[from, to] as const] : [];
    }));
    if (renames.size) await this.renameSymbols(renames);
  }

  // ---------------------------------------------------------- repair
  /**
   * Rebuilds the index from known ids: the union of ids already in the index and `candidates`,
   * keeping those whose record exists and dropping dangling ones. Sale years are re-probed
   * for indexed years plus `candidates.saleYears`. A corrupt/missing index is rebuilt from
   * candidates alone. A schema version other than the current one still throws.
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
    const saleYears: number[] = [];
    for (const y of sortedYears([...old.saleYears, ...(candidates.saleYears ?? [])])) if ((await this.kv.get(Keys.sales(y))) != null) saleYears.push(y);
    const modified: Record<string, string> = {};
    const stamp = this.now();
    const live = new Set([
      "settings",
      ...awardIds.map((i) => `award:${i}`),
      ...offeringIds.map((i) => `espp:${i}`),
      ...saleYears.map((y) => `sales:${y}`),
    ]);
    for (const k of live) modified[k] = old.modified[k] ?? stamp;
    if ((await this.kv.get(Keys.settings)) == null) delete modified["settings"];

    const next: EquityIndex = { schemaVersion: CURRENT_SCHEMA_VERSION, awardIds, offeringIds, saleYears, modified };
    await this.putJson(Keys.index, next);
    return {
      addedAwards: awardIds.filter((x) => !old.awardIds.includes(x)),
      removedAwards: old.awardIds.filter((x) => !awardIds.includes(x)),
      addedOfferings: offeringIds.filter((x) => !old.offeringIds.includes(x)),
      removedOfferings: old.offeringIds.filter((x) => !offeringIds.includes(x)),
      saleYears,
    };
  }

  // ---------------------------------------------------------- export / import
  async exportAll(): Promise<ExportBundle> {
    const index = await this.getIndex();
    const sales: Record<string, SaleEvent[]> = {};
    for (const y of index.saleYears) sales[String(y)] = await this.getSales(y);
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
   * Imports a bundle (object or JSON text). Rejects any other schema version before writing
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
    if (v !== CURRENT_SCHEMA_VERSION) throw new UnsupportedSchemaError(v);
    if (!Array.isArray(bundle.awards) || !Array.isArray(bundle.offerings) || typeof bundle.sales !== "object" || bundle.sales === null) {
      throw new EquityStorageError("invalid-import", "Bundle is missing awards, offerings or sales");
    }
    const awards = bundle.awards;
    const offerings = bundle.offerings;
    const salesByYear = bundle.sales;
    for (const a of awards) assertId(a.id);
    for (const o of offerings) assertId(o.id);
    const salePlans = Object.entries(salesByYear).flatMap(([y, list]) => {
      if (!/^\d{4}$/.test(y) || !Array.isArray(list)) throw new EquityStorageError("invalid-import", `Bad sales year ${y}`);
      const year = Number(y);
      return list.length ? [{ year, text: this.checkedText(Keys.sales(year), { year, sales: list } satisfies SalesRecord) }] : []; // cap checked up front
    });

    const old = await this.getIndexLenient(mode === "replace");
    for (const a of awards) await this.putJson(Keys.award(a.id), a);
    for (const o of offerings) await this.putJson(Keys.espp(o.id), o);
    for (const p of salePlans) await this.kv.set(Keys.sales(p.year), p.text);
    if (bundle.settings) {
      const settings = normalizeSettings(bundle.settings);
      // A merge keeps existing records, so it keeps the plans they belong to.
      if (mode === "merge") settings.plans = [...settings.plans, ...(await this.getSettings()).plans.filter((p) => !settings.plans.some((x) => x.id === p.id))];
      await this.putJson(Keys.settings, settings);
    }

    const stamp = this.now();
    const next: EquityIndex = mode === "merge" ? { ...old, modified: { ...old.modified } } : emptyIndex();
    next.awardIds = uniq([...(mode === "merge" ? old.awardIds : []), ...awards.map((a) => a.id)]);
    next.offeringIds = uniq([...(mode === "merge" ? old.offeringIds : []), ...offerings.map((o) => o.id)]);
    next.saleYears = sortedYears([...(mode === "merge" ? old.saleYears : []), ...salePlans.map((p) => p.year)]);
    next.modified = { ...(mode === "merge" ? old.modified : bundle.index?.modified ?? {}) };
    for (const a of awards) next.modified[`award:${a.id}`] ??= stamp;
    for (const o of offerings) next.modified[`espp:${o.id}`] ??= stamp;
    if (bundle.settings) next.modified["settings"] ??= stamp;
    await this.putJson(Keys.index, next);

    if (mode === "replace") {
      for (const id of old.awardIds) if (!next.awardIds.includes(id)) await this.kv.delete(Keys.award(id));
      for (const id of old.offeringIds) if (!next.offeringIds.includes(id)) await this.kv.delete(Keys.espp(id));
      for (const y of old.saleYears) if (!next.saleYears.includes(y)) await this.kv.delete(Keys.sales(y));
      if (!bundle.settings) await this.kv.delete(Keys.settings);
    }
    const tickers = (bundle.settings as { tickers?: unknown } | undefined)?.tickers;
    if (tickers) await this.adoptTickers(tickers);
  }

  /**
   * The stored index, or an empty one when it is corrupt. With `replacingOlder`, an index of an older schema
   * is read only for the ids and sale years that a replace import deletes; its records are never read.
   */
  private async getIndexLenient(replacingOlder = false): Promise<EquityIndex> {
    try {
      return await this.getIndex();
    } catch (e) {
      if (e instanceof StorageCorruptionError) return emptyIndex();
      if (replacingOlder && e instanceof UnsupportedSchemaError && typeof e.found === "number" && e.found < CURRENT_SCHEMA_VERSION) {
        // Older schemas list sale years as the keys of `saleChunks`.
        const raw = ((await this.getJson<Record<string, unknown>>(Keys.index)) ?? {}) as { awardIds?: unknown; offeringIds?: unknown; saleChunks?: unknown };
        const ids = (x: unknown) => (Array.isArray(x) ? x.filter((id): id is string => typeof id === "string") : []);
        const years = raw.saleChunks && typeof raw.saleChunks === "object" ? Object.keys(raw.saleChunks) : [];
        return { ...emptyIndex(), awardIds: ids(raw.awardIds), offeringIds: ids(raw.offeringIds), saleYears: sortedYears(years.filter((y) => /^\d{4}$/.test(y)).map(Number)) };
      }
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
  if (out.taxRules !== "us" && out.taxRules !== "none") out.taxRules = DEFAULT_SETTINGS.taxRules;
  out.withholdingLabels = stringRecord(out.withholdingLabels);
  out.manualCurrencies = stringRecord(out.manualCurrencies);
  out.plans = plansFrom(o);
  return out;
}

/**
 * The stored plans, the first one always present. Settings from before plans hold the first plan's account
 * at the top level (`defaultAccountId`), and the withholding and ESPP defaults of every plan.
 */
function plansFrom(o: Record<string, unknown>): EquityPlan[] {
  const defaults = DEFAULT_SETTINGS.plans[0]!;
  const text = (x: unknown) => (typeof x === "string" && x ? x : null);
  const oneOf = <T,>(options: readonly T[], ...values: unknown[]): T | undefined => values.find((v) => (options as readonly unknown[]).includes(v)) as T | undefined;
  const plan = (p: Record<string, unknown>, id: string): EquityPlan => ({
    id,
    name: text(p.name) ?? id,
    symbol: text(p.symbol) ?? "",
    accountId: text(p.accountId),
    withholding: { ...defaults.withholding, ...((p.withholding ?? o.withholding) as Partial<WithholdingSplit> | undefined) },
    roundingRule: oneOf(["nearest", "floor", "ceil"] as const, p.roundingRule, o.roundingRule) ?? defaults.roundingRule,
    rsuTaxMethod: oneOf(["withhold", "sell-to-cover"] as const, p.rsuTaxMethod, o.rsuTaxMethod) ?? defaults.rsuTaxMethod,
    esppLookback: oneOf([true, false], p.esppLookback, o.esppLookback) ?? defaults.esppLookback,
  });
  const stored = (Array.isArray(o.plans) ? o.plans : []).flatMap((p: Record<string, unknown> | null): EquityPlan[] => {
    const id = text(p?.id);
    return p && id ? [plan(p, id)] : [];
  });
  const first = stored.find((p) => p.id === DEFAULT_PLAN_ID) ?? plan({ name: defaults.name, accountId: o.defaultAccountId }, DEFAULT_PLAN_ID);
  return [first, ...stored.filter((p) => p.id !== DEFAULT_PLAN_ID)];
}

/** The string values of a plain object, else an empty record. */
function stringRecord<T extends Record<string, string>>(v: unknown): T {
  if (!v || typeof v !== "object" || Array.isArray(v)) return {} as T;
  return Object.fromEntries(Object.entries(v).filter(([, x]) => typeof x === "string")) as T;
}
