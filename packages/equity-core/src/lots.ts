/**
 * Lots: shares that really arrived (confirmed RSU vests, confirmed ESPP purchases), how they map to
 * Wealthfolio activities, and how sales are allocated to them. Pure; no SDK types. The addon adapter
 * maps `ActivityPlanRow` to the host's ActivityImport and host activities to `AccountActivity`.
 */
import { addDays, addYears, compareStrings, daysBetween, type ISODate } from "./dates.js";
import { esppIncomeSplit, esppLotOf, esppQualifyingDate, type EsppLot } from "./espp.js";
import { awardLabel, roundMoney, roundQty, type Award, type EsppOffering, type SaleEvent, type TaxRules } from "./model.js";
import { rsuRealizedGain, vestFmv, vestShares, vestSharesWithheld } from "./rsu.js";

export type LotType = "rsu" | "espp";

export interface Lot {
  /** `rsu:<vestId>` or `espp:<purchaseId>`; matches `${SaleEvent.sourceType}:${SaleEvent.sourceId}`. */
  key: string;
  type: LotType;
  sourceId: string;
  /** Award id or offering id. */
  parentId: string;
  symbol: string;
  /** Vest date or purchase date. */
  acquired: ISODate;
  /** Shares delivered: net of withholding for RSU, bought for ESPP. */
  shares: number;
  /** Per share: FMV at vest for RSU, price paid for ESPP. */
  cost: number;
  activityIds: readonly string[];
  /** Owner chose not to track these shares in Wealthfolio. */
  notTracked: boolean;
  /** ESPP only: the inputs of the income split. */
  espp?: EsppLot;
  /** RSU sell to cover only: the withheld shares sold for the tax, and the price. */
  cover?: { shares: number; price: number };
}

export const lotKey = (type: LotType, sourceId: string): string => `${type}:${sourceId}`;
/** Key of the lot a sale draws from. */
export const saleLotKey = (s: Pick<SaleEvent, "sourceType" | "sourceId">): string => lotKey(s.sourceType, s.sourceId);
/** A lot key split back into its type and vest or purchase id. */
export function parseLotKey(key: string): { type: LotType; sourceId: string } {
  const i = key.indexOf(":");
  return { type: key.slice(0, i) as LotType, sourceId: key.slice(i + 1) };
}
const EPS = 1e-6;

/** Lots from confirmed vests and purchases, oldest first. Forecast, awaiting and skipped items are not lots. */
export function lotsFromData(awards: readonly Award[], offerings: readonly EsppOffering[]): Lot[] {
  const lots: Lot[] = [];
  for (const a of awards) {
    for (const v of a.vests) {
      if (v.status !== "confirmed") continue;
      // Sell to cover delivers every share; the sale for the tax comes out as a derived sale (coverSales).
      const withheld = vestSharesWithheld(v);
      const shares = vestShares(v) - (v.sellToCover ? 0 : withheld);
      if (!(shares > 0)) continue;
      lots.push({
        key: lotKey("rsu", v.id),
        type: "rsu",
        sourceId: v.id,
        parentId: a.id,
        symbol: a.symbol,
        acquired: v.vestDate,
        shares,
        cost: vestFmv(v),
        activityIds: v.activityIds,
        notTracked: v.notTracked === true,
        ...(v.sellToCover && withheld > 0 ? { cover: { shares: withheld, price: v.sellToCover.price ?? vestFmv(v) } } : {}),
      });
    }
  }
  for (const o of offerings) {
    for (const p of o.purchases) {
      if (p.status !== "confirmed" || !(p.shares > 0)) continue;
      lots.push({
        key: lotKey("espp", p.id),
        type: "espp",
        sourceId: p.id,
        parentId: o.id,
        symbol: o.symbol,
        acquired: p.purchaseDate,
        shares: p.shares,
        cost: p.price,
        activityIds: p.activityIds ?? [],
        notTracked: p.notTracked === true,
        espp: esppLotOf(o, p),
      });
    }
  }
  return lots.sort((x, y) => compareStrings(x.acquired, y.acquired) || compareStrings(x.key, y.key));
}

/** Sales per lot key, oldest first. */
export function salesByLot(sales: readonly SaleEvent[]): Map<string, SaleEvent[]> {
  const m = new Map<string, SaleEvent[]>();
  for (const s of [...sales].sort((a, b) => compareStrings(a.sellDate, b.sellDate))) m.set(saleLotKey(s), [...(m.get(saleLotKey(s)) ?? []), s]);
  return m;
}

/** Shares sold per lot key, from stored sales. */
export function soldByLot(sales: readonly SaleEvent[]): Map<string, number> {
  const m = new Map<string, number>();
  for (const s of sales) m.set(saleLotKey(s), (m.get(saleLotKey(s)) ?? 0) + s.shares);
  return m;
}

/** Shares still held per lot key (never below 0). */
export function heldByLot(lots: readonly Lot[], sales: readonly SaleEvent[]): Map<string, number> {
  const sold = soldByLot(sales);
  return new Map(lots.map((l) => [l.key, Math.max(0, l.shares - (sold.get(l.key) ?? 0))]));
}

// ------------------------------------------------------------- delivery groups and the activity plan

/** Lots delivered together: same type, symbol, date and per-share cost (same-day RSU vests from several awards). */
export interface DeliveryGroup {
  /** Stable for a given set of lots; used as the import `sourceRecordId`. */
  id: string;
  type: LotType;
  symbol: string;
  date: ISODate;
  unitPrice: number;
  shares: number;
  lots: Lot[];
}

/** FNV-1a 32-bit, hex. Short, stable ids; not for security. */
export function shortHash(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, "0");
}

/**
 * Groups lots into deliveries. ESPP lots are one group each (`espp:<purchaseId>`). RSU lots group by
 * symbol, date and FMV; the id hashes the sorted vest ids, so a different set of vests on the same date
 * (one logged earlier, one confirmed later) never reuses an id the host would de-duplicate.
 */
export function deliveryGroups(lots: readonly Lot[]): DeliveryGroup[] {
  const groups = new Map<string, DeliveryGroup>();
  for (const l of lots) {
    const k = l.type === "espp" ? l.key : `rsu|${l.symbol}|${l.acquired}|${l.cost}`;
    const g = groups.get(k);
    if (g) {
      g.lots.push(l);
      g.shares += l.shares;
    } else groups.set(k, { id: "", type: l.type, symbol: l.symbol, date: l.acquired, unitPrice: l.cost, shares: l.shares, lots: [l] });
  }
  const out = [...groups.values()];
  for (const g of out) {
    g.id =
      g.type === "espp"
        ? `espp:${g.lots[0]!.sourceId}`
        : `vest:${g.symbol}:${g.date}:${shortHash(g.lots.map((l) => l.sourceId).sort().join(","))}`;
  }
  return out.sort((a, b) => compareStrings(a.date, b.date) || compareStrings(a.id, b.id));
}

/** Lots not yet in Wealthfolio (no activity id, not marked not tracked), grouped into deliveries. */
export function pendingGroups(lots: readonly Lot[]): DeliveryGroup[] {
  return deliveryGroups(lots.filter((l) => l.activityIds.length === 0 && !l.notTracked));
}

/**
 * Sets or clears `notTracked` on the vests and purchases behind `keys` (`rsu:<vestId>` / `espp:<purchaseId>`,
 * the lot key scheme). Returns new arrays; inputs are untouched.
 */
export function setNotTracked(
  awards: readonly Award[],
  offerings: readonly EsppOffering[],
  keys: readonly string[],
  on: boolean,
): { awards: Award[]; offerings: EsppOffering[] } {
  return updateLotSources(awards, offerings, keys, (x) => {
    const { notTracked: _drop, ...rest } = x;
    return (on ? { ...rest, notTracked: true } : rest) as typeof x;
  });
}

/** The fields vests and purchases share, which lot changes touch. */
interface LotSource {
  activityIds?: readonly string[];
  notTracked?: true;
}

/** Applies `fn` to the vests and purchases behind `keys` (lot keys). Returns new arrays; inputs are untouched. */
function updateLotSources(
  awards: readonly Award[],
  offerings: readonly EsppOffering[],
  keys: readonly string[],
  fn: <T extends LotSource>(x: T) => T,
): { awards: Award[]; offerings: EsppOffering[] } {
  const ks = new Set(keys);
  return {
    awards: awards.map((a) => ({ ...a, vests: a.vests.map((v) => (ks.has(lotKey("rsu", v.id)) ? fn(v) : v)) })),
    offerings: offerings.map((o) => ({ ...o, purchases: o.purchases.map((p) => (ks.has(lotKey("espp", p.id)) ? fn(p) : p)) })),
  };
}

/** One activity to write: an external TRANSFER_IN of delivered shares, or a SELL from one lot. */
export interface ActivityPlanRow {
  sourceRecordId: string;
  activityType: "TRANSFER_IN" | "SELL";
  symbol: string;
  date: ISODate;
  quantity: number;
  unitPrice: number;
  isExternal: boolean;
  /** SELL only: charges, and proceeds after them. */
  fee?: number;
  amount?: number;
  lotKeys: string[];
  comment: string;
  /** A sell-to-cover SELL: the vest id it records (linked to the vest, not mapped as a sale). */
  coverOf?: string;
}

export function activityPlan(groups: readonly DeliveryGroup[]): ActivityPlanRow[] {
  return groups.flatMap((g): ActivityPlanRow[] => [
    {
      sourceRecordId: g.id,
      activityType: "TRANSFER_IN",
      symbol: g.symbol,
      date: g.date,
      quantity: g.shares,
      unitPrice: g.unitPrice,
      isExternal: true,
      lotKeys: g.lots.map((l) => l.key),
      comment: g.type === "espp" ? `ESPP purchase ${g.date}` : `RSU vest ${g.date}`,
    },
    // Sell to cover: the shares sold for the tax, right after the delivery.
    ...g.lots.flatMap((l): ActivityPlanRow[] =>
      l.cover
        ? [
            {
              sourceRecordId: `cover-${shortHash(l.key)}`,
              activityType: "SELL",
              symbol: l.symbol,
              date: l.acquired,
              quantity: l.cover.shares,
              unitPrice: l.cover.price,
              isExternal: false,
              fee: 0,
              amount: roundMoney(l.cover.shares * l.cover.price),
              lotKeys: [l.key],
              comment: `Sell to cover ${l.acquired} ${allocationNote([{ lotKey: l.key, shares: l.cover.shares }], [l])}`,
              coverOf: l.sourceId,
            },
          ]
        : [],
    ),
  ]);
}

/**
 * A SELL of `shares` of one lot, for the owner to confirm and write to the equity account. The comment
 * carries the lot note, so the sale maps back to this lot. `nonce` keeps two identical sales apart (the
 * host skips a row whose import id it has seen). Returns an error message when the input is not valid.
 */
export function sellPlan(
  lot: Lot,
  held: number,
  r: { date: ISODate; shares: number; price: number; fee: number; nonce: string },
): ActivityPlanRow | string {
  if (!(r.shares > 0)) return "Shares must be more than zero";
  if (r.shares > held + EPS) return `Only ${roundQty(held)} shares of this lot are held`;
  if (r.date < lot.acquired) return `The date is before the lot was acquired (${lot.acquired})`;
  if (!(r.price > 0)) return "Price must be more than zero";
  if (!(r.fee >= 0)) return "Fee must be zero or more";
  const amount = Math.round((r.shares * r.price - r.fee) * 100) / 100;
  if (amount < 0) return "The fee is more than the proceeds";
  return {
    sourceRecordId: `sell-${shortHash(`${lot.key}|${r.date}|${r.shares}|${r.price}|${r.nonce}`)}`,
    activityType: "SELL",
    symbol: lot.symbol,
    date: r.date,
    quantity: r.shares,
    unitPrice: r.price,
    isExternal: false,
    fee: r.fee,
    amount,
    lotKeys: [lot.key],
    comment: allocationNote([{ lotKey: lot.key, shares: r.shares }], [lot]),
  };
}

/** Removes `activityId` from the vests and purchases behind `lotKeys` (undo a wrong link). */
export function detachActivity(
  awards: readonly Award[],
  offerings: readonly EsppOffering[],
  lotKeys: readonly string[],
  activityId: string,
): { awards: Award[]; offerings: EsppOffering[] } {
  return updateLotSources(awards, offerings, lotKeys, (x) => ({ ...x, activityIds: (x.activityIds ?? []).filter((id) => id !== activityId) }));
}

/** Records `activityId` on the vests and purchases behind `lotKeys`. Returns new arrays; inputs are untouched. */
export function attachActivity(
  awards: readonly Award[],
  offerings: readonly EsppOffering[],
  lotKeys: readonly string[],
  activityId: string,
): { awards: Award[]; offerings: EsppOffering[] } {
  return updateLotSources(awards, offerings, lotKeys, (x) => {
    const ids = x.activityIds ?? [];
    return { ...x, activityIds: ids.includes(activityId) ? [...ids] : [...ids, activityId] };
  });
}

// ------------------------------------------------------------- account activities (host rows, normalized)

export interface AccountActivity {
  id: string;
  /** Host activity type, e.g. TRANSFER_IN, BUY, SELL. */
  type: string;
  symbol: string;
  date: ISODate;
  quantity: number;
  unitPrice: number;
  comment?: string | null;
  /** SPLIT only: new shares per old share. */
  ratio?: number;
  /** Lot-note share counts are multiplied by this (set when the activity was scaled for a later split). */
  noteScale?: number;
}

export interface LinkCandidate {
  activity: AccountActivity;
  /** Days from the delivery date to the activity date (negative = earlier). */
  dayOffset: number;
  /**
   * exact: quantity equals the group's shares, or the shares of one of its lots; partial: smaller (one of
   * several deposits); other: larger.
   */
  quantityMatch: "exact" | "partial" | "other";
  /** The lots the link covers: the whole group, or the one lot whose shares the quantity equals. */
  lotKeys: string[];
}

/**
 * Activities that could already record a pending delivery: TRANSFER_IN or BUY of the symbol within
 * `windowDays`, not already linked to a lot. Best first (exact quantity, then nearest date). In a delivery
 * of several lots (same-day vests of several awards), an activity whose quantity equals one lot's shares is
 * a candidate for that lot alone, once per such lot.
 */
export function linkCandidates(
  group: DeliveryGroup,
  activities: readonly AccountActivity[],
  linkedIds: ReadonlySet<string>,
  windowDays = 3,
): LinkCandidate[] {
  const out: LinkCandidate[] = [];
  for (const a of activities) {
    if (linkedIds.has(a.id) || a.symbol !== group.symbol) continue;
    if (a.type !== "TRANSFER_IN" && a.type !== "BUY") continue;
    const dayOffset = daysBetween(group.date, a.date);
    if (Math.abs(dayOffset) > windowDays) continue;
    const all = group.lots.map((l) => l.key);
    if (Math.abs(a.quantity - group.shares) < EPS) {
      out.push({ activity: a, dayOffset, quantityMatch: "exact", lotKeys: all });
      continue;
    }
    const single = group.lots.length > 1 ? group.lots.filter((l) => Math.abs(a.quantity - l.shares) < EPS) : [];
    if (single.length) for (const l of single) out.push({ activity: a, dayOffset, quantityMatch: "exact", lotKeys: [l.key] });
    else out.push({ activity: a, dayOffset, quantityMatch: a.quantity < group.shares ? "partial" : "other", lotKeys: all });
  }
  const rank = { exact: 0, partial: 1, other: 2 } as const;
  return out.sort((x, y) => rank[x.quantityMatch] - rank[y.quantityMatch] || Math.abs(x.dayOffset) - Math.abs(y.dayOffset) || compareStrings(x.activity.id, y.activity.id));
}

/** Every activity id already recorded on a lot. */
export const linkedActivityIds = (lots: readonly Lot[]): Set<string> => new Set(lots.flatMap((l) => l.activityIds));

export interface Link {
  lotKeys: string[];
  activityId: string;
}

/**
 * Links safe to make without asking: an exact-quantity candidate whose activity is an exact candidate
 * nowhere else, and whose lots have no other exact candidate.
 */
export function exactMatches(items: readonly { group: DeliveryGroup; candidates: readonly LinkCandidate[] | null }[]): Link[] {
  const exact = items.flatMap((i) => (i.candidates ?? []).filter((c) => c.quantityMatch === "exact"));
  const byActivity = new Map<string, number>();
  const byLot = new Map<string, number>();
  for (const c of exact) {
    byActivity.set(c.activity.id, (byActivity.get(c.activity.id) ?? 0) + 1);
    for (const k of c.lotKeys) byLot.set(k, (byLot.get(k) ?? 0) + 1);
  }
  return exact
    .filter((c) => byActivity.get(c.activity.id) === 1 && c.lotKeys.every((k) => byLot.get(k) === 1))
    .map((c) => ({ lotKeys: c.lotKeys, activityId: c.activity.id }));
}

/** First date the account has any activity of `symbol`: lots acquired before it predate the account's history. */
export function historyStart(activities: readonly AccountActivity[], symbol: string): ISODate | null {
  let first: ISODate | null = null;
  for (const a of activities) if (a.symbol === symbol && (first == null || a.date < first)) first = a.date;
  return first;
}

export interface BeforeHistory {
  symbol: string;
  /** The account's first date for the symbol. */
  start: ISODate;
  /** Lots acquired before `start`, oldest first. */
  lots: Lot[];
  /**
   * Transfers in / buys on `start` that bring in shares of those lots (an opening position). Excludes
   * activities linked to later lots and same-day exact deliveries of later lots.
   */
  opening: AccountActivity[];
  openingShares: number;
}

/**
 * Per symbol: the lots that predate the account's history and the opening activities that hold them.
 * Not-tracked lots are left out: their shares are held elsewhere.
 */
export function beforeHistory(lots: readonly Lot[], activities: readonly AccountActivity[]): BeforeHistory[] {
  const out: BeforeHistory[] = [];
  const tracked = lots.filter((l) => !l.notTracked);
  for (const symbol of new Set(tracked.map((l) => l.symbol))) {
    const start = historyStart(activities, symbol);
    if (!start) continue;
    const early = tracked.filter((l) => l.symbol === symbol && l.acquired < start);
    if (early.length === 0) continue;
    const later = tracked.filter((l) => l.symbol === symbol && l.acquired >= start);
    const laterLinked = new Set(later.flatMap((l) => l.activityIds));
    const sameDay = new Map<number, number>(); // quantity -> later unlinked deliveries on `start` with that many shares
    for (const g of deliveryGroups(later.filter((l) => l.activityIds.length === 0 && l.acquired === start))) sameDay.set(g.shares, (sameDay.get(g.shares) ?? 0) + 1);
    const opening = activities.filter((a) => {
      if (a.symbol !== symbol || a.date !== start || !(a.type === "TRANSFER_IN" || a.type === "BUY") || laterLinked.has(a.id)) return false;
      const n = sameDay.get(a.quantity) ?? 0;
      if (n > 0) {
        sameDay.set(a.quantity, n - 1);
        return false;
      }
      return true;
    });
    out.push({ symbol, start, lots: early, opening, openingShares: opening.reduce((a, x) => a + x.quantity, 0) });
  }
  return out;
}

export interface SettlePlan {
  /** Lots still held at the start: linked to the opening activities. */
  link: Link[];
  /** Lots with none held at the start: any link to the opening activities is removed. */
  unlink: Link[];
  /** One "sold or moved before tracking" record per lot (0 shares when all of it was held). */
  sales: SaleEvent[];
}

/**
 * Settles the lots that predate the account's history in one step. `heldAtStart` is the owner's answer
 * to "which lots made up the opening position"; it must add up to the opening shares. The rest of each
 * lot is recorded as sold or moved before tracking. Returns a reason instead when the answer is invalid.
 */
export function settleBeforeHistory(
  b: BeforeHistory,
  heldAtStart: ReadonlyMap<string, number>,
  /** Per lot key: shares already mapped to sales after the start (they must have been held then). */
  mappedSold: ReadonlyMap<string, number> = new Map(),
): SettlePlan | string {
  let total = 0;
  for (const l of b.lots) {
    const h = heldAtStart.get(l.key) ?? 0;
    if (!(h >= 0) || h > l.shares + EPS) return `The ${l.acquired} lot has only ${l.shares} shares`;
    const m = mappedSold.get(l.key) ?? 0;
    if (h + EPS < m) return `The ${l.acquired} lot has ${m} shares mapped to later sales, so at least ${m} were held at the start`;
    total += h;
  }
  if (Math.abs(total - b.openingShares) > EPS) return `Lots add up to ${total} shares; the opening position has ${b.openingShares}`;
  const ids = b.opening.map((a) => a.id);
  const held = b.lots.filter((l) => (heldAtStart.get(l.key) ?? 0) > EPS).map((l) => l.key);
  const none = b.lots.filter((l) => !((heldAtStart.get(l.key) ?? 0) > EPS)).map((l) => l.key);
  return {
    link: held.length ? ids.map((activityId) => ({ lotKeys: held, activityId })) : [],
    unlink: none.length ? ids.map((activityId) => ({ lotKeys: none, activityId })) : [],
    sales: b.lots.map((l) => beforeTrackingSale(l, Math.max(0, l.shares - (heldAtStart.get(l.key) ?? 0)))),
  };
}

// ------------------------------------------------------------- lot notes and sale allocation

export interface LotNoteToken {
  type: LotType;
  date: ISODate;
  shares?: number;
  /** Text after "=" that is not a positive share count (the note is then not used). */
  badValue?: string;
}

const NOTE_RE = /\blot:(rsu|espp):(\d{4}-\d{2}-\d{2})(?:=([^\s,;]*))?/gi;
const SHARES_RE = /^(?:\d+(?:\.\d*)?|\.\d+)$/;

/** Tokens like `lot:RSU:2026-09-16=229` in a SELL comment. Case-insensitive; other text is ignored. */
export function parseLotNote(comment: string | null | undefined): LotNoteToken[] {
  if (!comment) return [];
  const out: LotNoteToken[] = [];
  for (const m of comment.matchAll(NOTE_RE)) {
    const t: LotNoteToken = { type: m[1]!.toLowerCase() as LotType, date: m[2]! };
    if (m[3] !== undefined) {
      if (SHARES_RE.test(m[3]) && Number(m[3]) > 0) t.shares = Number(m[3]);
      else t.badValue = m[3];
    }
    out.push(t);
  }
  return out;
}

/** Puts `note` into a comment in place of any lot tokens already there; other text is kept. */
export function withLotNote(comment: string | null | undefined, note: string): string {
  const kept = (comment ?? "").replace(NOTE_RE, "").replace(/\s+/g, " ").trim();
  return kept ? `${kept} ${note}` : note;
}

/** Writes tokens back as note text, e.g. for appending to a SELL comment after picking by hand. */
export function formatLotNote(tokens: readonly LotNoteToken[]): string {
  return tokens.map((t) => `lot:${t.type.toUpperCase()}:${t.date}${t.shares !== undefined ? `=${t.shares}` : ""}`).join(" ");
}

export interface Allocation {
  lotKey: string;
  shares: number;
}

export type AllocationResult = { ok: true; allocations: Allocation[] } | { ok: false; reason: string };

/**
 * Turns a SELL's lot note into allocations against `held`. A token's shares are spread over the lots
 * acquired that day, largest held first; those lots must share one per-share cost, or the split would
 * change the gain and the owner has to pick. Any problem returns a reason instead (needs mapping).
 */
export function allocateFromNote(sale: AccountActivity, lots: readonly Lot[], held: ReadonlyMap<string, number>): AllocationResult {
  const tokens = parseLotNote(sale.comment);
  if (tokens.length === 0) return { ok: false, reason: "No lot note" };
  const bad = tokens.find((t) => t.badValue !== undefined);
  if (bad) return { ok: false, reason: `Lot note "=${bad.badValue}" is not a share count` };
  if (tokens.length > 1 && tokens.some((t) => t.shares === undefined))
    return { ok: false, reason: "With more than one lot, each lot needs =shares" };
  const k = sale.noteScale ?? 1;
  const wanted = tokens.map((t) => ({ ...t, shares: t.shares !== undefined ? roundQty(t.shares * k) : sale.quantity }));
  const total = wanted.reduce((a, t) => a + t.shares, 0);
  if (Math.abs(total - sale.quantity) > EPS) return { ok: false, reason: `Lot note covers ${total} shares; the sale has ${sale.quantity}` };

  const left = new Map(held);
  const allocations: Allocation[] = [];
  for (const t of wanted) {
    const label = `${t.type.toUpperCase()} ${t.date}`;
    const cands = lots.filter((l) => l.type === t.type && l.acquired === t.date && l.symbol === sale.symbol);
    if (cands.length === 0) return { ok: false, reason: `No ${label} lot` };
    if (t.date > sale.date) return { ok: false, reason: `${label} lot is after the sale` };
    if (cands.some((l) => Math.abs(l.cost - cands[0]!.cost) > EPS)) return { ok: false, reason: `${label} lots have different costs; pick by hand` };
    // ESPP purchases from different offerings differ in qualifying date and ordinary income even at one price.
    if (t.type === "espp" && new Set(cands.map((l) => l.parentId)).size > 1) return { ok: false, reason: `${label} matches purchases from more than one offering; pick by hand` };
    let need = t.shares;
    for (const l of [...cands].sort((x, y) => (left.get(y.key) ?? 0) - (left.get(x.key) ?? 0) || compareStrings(x.key, y.key))) {
      const take = Math.min(need, left.get(l.key) ?? 0);
      if (take <= EPS) continue;
      allocations.push({ lotKey: l.key, shares: take });
      left.set(l.key, (left.get(l.key) ?? 0) - take);
      need -= take;
      if (need <= EPS) break;
    }
    if (need > EPS) return { ok: false, reason: `${label}: only ${t.shares - need} of ${t.shares} shares held` };
  }
  return { ok: true, allocations };
}

/** A prefill for picking by hand: the one lot whose held shares equal the sale exactly, if there is exactly one. */
export function suggestAllocation(sale: AccountActivity, lots: readonly Lot[], held: ReadonlyMap<string, number>): Allocation[] {
  const exact = lots.filter((l) => l.symbol === sale.symbol && l.acquired <= sale.date && Math.abs((held.get(l.key) ?? 0) - sale.quantity) < EPS);
  return exact.length === 1 ? [{ lotKey: exact[0]!.key, shares: sale.quantity }] : [];
}

/**
 * Checks a hand-picked allocation: lots exist, are of the sale's symbol and not after it, don't exceed
 * held, and add up to the sale. Returns a reason, or null when valid.
 */
export function checkAllocation(sale: AccountActivity, allocations: readonly Allocation[], lots: readonly Lot[], held: ReadonlyMap<string, number>): string | null {
  const byKey = new Map(lots.map((l) => [l.key, l]));
  let total = 0;
  for (const a of allocations) {
    const l = byKey.get(a.lotKey);
    if (!l || l.symbol !== sale.symbol) return `Unknown lot ${a.lotKey}`;
    if (!(a.shares > 0)) return "Shares must be positive";
    if (l.acquired > sale.date) return `Lot ${l.acquired} is after the sale`;
    if (a.shares > (held.get(l.key) ?? 0) + EPS) return `Lot ${l.acquired} holds only ${held.get(l.key) ?? 0} shares`;
    total += a.shares;
  }
  return Math.abs(total - sale.quantity) > EPS ? `Allocated ${total} of ${sale.quantity} shares` : null;
}

/** Stored sale records for an allocation. Ids are stable per (activity, lot), so saving twice replaces. */
export function applyAllocation(sale: AccountActivity, allocations: readonly Allocation[]): SaleEvent[] {
  return allocations.map((a) => {
    const { type, sourceId } = parseLotKey(a.lotKey);
    const moved = sale.type === "TRANSFER_OUT";
    return {
      id: `s-${shortHash(sale.id)}-${shortHash(a.lotKey)}`,
      sourceType: type,
      sourceId,
      sellDate: sale.date,
      shares: a.shares,
      sellPrice: moved ? 0 : sale.unitPrice,
      activityId: sale.id,
      ...(moved ? { kind: "moved" as const } : {}),
    };
  });
}

/** Lot tokens describing an allocation (by acquisition date), for writing back to the SELL comment. */
export function allocationNote(allocations: readonly Allocation[], lots: readonly Lot[]): string {
  const byKey = new Map(lots.map((l) => [l.key, l]));
  const merged = new Map<string, LotNoteToken>();
  for (const a of allocations) {
    const l = byKey.get(a.lotKey);
    if (!l) continue;
    const k = `${l.type}|${l.acquired}`;
    const t = merged.get(k);
    if (t) t.shares = (t.shares ?? 0) + a.shares;
    else merged.set(k, { type: l.type, date: l.acquired, shares: a.shares });
  }
  return formatLotNote([...merged.values()]);
}

export interface SaleMapping {
  /** New sale records for SELLs whose note mapped cleanly. */
  linked: SaleEvent[];
  /** SELLs that recorded a sell-to-cover sale: link them to the vest (no new sale record). */
  covers: CoverLink[];
  /** SELLs the owner has to map by hand, with the reason. */
  needsMapping: { activity: AccountActivity; reason: string }[];
}

/**
 * Maps the account's SELL and TRANSFER_OUT activities that aren't linked yet, oldest first, so each sees
 * what the earlier ones left. Existing records (any with an `activityId`) are kept and count against held.
 * A transfer out is recorded as moved: it leaves held without a sale price.
 */
export function mapSales(lots: readonly Lot[], existing: readonly SaleEvent[], activities: readonly AccountActivity[], coverWindowDays = 3): SaleMapping {
  const symbols = new Set(lots.map((l) => l.symbol));
  const done = new Set(existing.map((s) => s.activityId).filter((x): x is string => !!x));
  const held = heldByLot(lots, existing);
  const linked: SaleEvent[] = [];
  const covers: CoverLink[] = [];
  const needsMapping: SaleMapping["needsMapping"] = [];
  const sells = activities.filter((a) => (a.type === "SELL" || a.type === "TRANSFER_OUT") && symbols.has(a.symbol) && !done.has(a.id)).sort((a, b) => compareStrings(a.date, b.date) || compareStrings(a.id, b.id));
  // A sell-to-cover sale already counts against held; its SELL is linked to the vest, not mapped again.
  // Match: a SELL of exactly the withheld shares within the window of the vest date, one to one.
  const bySymbol = new Map(lots.map((l) => [l.key, l.symbol]));
  const openCovers = existing.filter((s) => s.cover && !s.activityId);
  const coverOf = (a: AccountActivity) => {
    if (a.type !== "SELL") return [];
    return openCovers.filter((c) => bySymbol.get(saleLotKey(c)) === a.symbol && Math.abs(c.shares - a.quantity) < EPS && Math.abs(daysBetween(c.sellDate, a.date)) <= coverWindowDays);
  };
  const usedCover = new Set<string>();
  const coverCount = new Map<string, number>();
  for (const a of sells) for (const c of coverOf(a)) coverCount.set(c.id, (coverCount.get(c.id) ?? 0) + 1);
  for (const a of sells) {
    const cs = coverOf(a);
    if (cs.length === 1 && coverCount.get(cs[0]!.id) === 1 && !usedCover.has(cs[0]!.id)) {
      usedCover.add(cs[0]!.id);
      covers.push({ vestId: cs[0]!.sourceId, activityId: a.id });
      continue;
    }
    const r = allocateFromNote(a, lots, held);
    if (!r.ok) {
      needsMapping.push({ activity: a, reason: r.reason });
      continue;
    }
    for (const al of r.allocations) held.set(al.lotKey, (held.get(al.lotKey) ?? 0) - al.shares);
    linked.push(...applyAllocation(a, r.allocations));
  }
  return { linked, covers, needsMapping };
}

// ------------------------------------------------------------- sell to cover

export interface CoverLink {
  vestId: string;
  activityId: string;
}

/**
 * The sales of sell-to-cover vests: per confirmed vest with `sellToCover` and withheld shares, the
 * withheld shares sold on the vest date at the cover price (default FMV). Derived, never stored; join
 * them to the stored sales wherever held or gains are computed.
 */
export function coverSales(awards: readonly Award[]): SaleEvent[] {
  const out: SaleEvent[] = [];
  for (const a of awards)
    for (const v of a.vests) {
      if (v.status !== "confirmed" || !v.sellToCover) continue;
      const shares = vestSharesWithheld(v);
      if (!(shares > 0)) continue;
      out.push({
        id: `s-c-${v.id}`,
        sourceType: "rsu",
        sourceId: v.id,
        sellDate: v.vestDate,
        shares,
        sellPrice: v.sellToCover.price ?? vestFmv(v),
        ...(v.sellToCover.activityId ? { activityId: v.sellToCover.activityId } : {}),
        cover: true,
      });
    }
  return out;
}

/** Sets (or with `activityId` null, clears) the Wealthfolio SELL of sell-to-cover vests. */
export function setCoverActivity(awards: readonly Award[], links: readonly { vestId: string; activityId: string | null }[]): Award[] {
  const by = new Map(links.map((l) => [l.vestId, l.activityId]));
  return awards.map((a) => ({
    ...a,
    vests: a.vests.map((v) => {
      if (!by.has(v.id) || !v.sellToCover) return v;
      const { activityId: _old, ...rest } = v.sellToCover;
      const id = by.get(v.id);
      return { ...v, sellToCover: id ? { ...rest, activityId: id } : rest };
    }),
  }));
}

// ------------------------------------------------------------- lot summary

/**
 * Records `shares` of a lot as sold or moved before Wealthfolio tracked the account. One record per lot
 * (stable id), so marking again replaces it.
 */
export function beforeTrackingSale(lot: Lot, shares: number): SaleEvent {
  return {
    id: `s-bt-${shortHash(lot.key)}`,
    sourceType: lot.type,
    sourceId: lot.sourceId,
    sellDate: lot.acquired,
    shares,
    sellPrice: 0,
    beforeTracking: true,
  };
}

export type LotHolding = "held" | "partly-sold" | "sold" | "moved";

export interface LotRow {
  lot: Lot;
  inWealthfolio: boolean;
  /** All shares out, including `soldBeforeTracking`. */
  sold: number;
  soldBeforeTracking: number;
  held: number;
  /** Shares that left the account without a sale (transfers out). Included in `sold`. */
  moved: number;
  /** Shares recorded out beyond what the lot received (0 when consistent). */
  oversold: number;
  /** Cost of the held shares. */
  heldCost: number;
  heldValue: number | null;
  unrealizedGain: number | null;
  /** Sell − cost over linked sales. */
  realizedGain: number;
  /** ESPP sales only: the ordinary-income part of realizedGain. */
  realizedOrdinary: number;
  holding: LotHolding;
  /** First day a sale is long-term; absent under tax rules "none". */
  longTermDate?: ISODate;
  /** ESPP only, under tax rules "us": first day a sale is a qualifying disposition. */
  qualifyingDate?: ISODate;
  /** Days from today to the next of those dates still ahead, else null. */
  daysToNextMilestone: number | null;
}

/** A lot with no shares left here: all sold or moved out. */
export const isGone = (r: Pick<LotRow, "holding">): boolean => r.holding === "sold" || r.holding === "moved";

/** First day a sale is long-term (more than one year after acquisition). */
export const longTermFrom = (acquired: ISODate): ISODate => addDays(addYears(acquired, 1), 1);

export function lotSummary(
  lots: readonly Lot[],
  sales: readonly SaleEvent[],
  priceOf: (symbol: string) => number | null,
  today: ISODate,
  rules: TaxRules = "us",
): LotRow[] {
  const us = rules === "us";
  const byLot = salesByLot(sales);
  return lots.map((lot) => {
    const ls = byLot.get(lot.key) ?? [];
    const sold = ls.reduce((a, s) => a + s.shares, 0);
    const held = Math.max(0, lot.shares - sold);
    const moved = ls.reduce((a, s) => a + (s.kind === "moved" ? s.shares : 0), 0);
    let realizedGain = 0;
    let realizedOrdinary = 0;
    for (const s of ls) {
      if (s.beforeTracking || s.kind === "moved") continue;
      if (lot.espp) {
        const split = esppIncomeSplit({ ...lot.espp, shares: s.shares }, s.sellDate, s.sellPrice, rules);
        realizedGain += split.totalGain;
        realizedOrdinary += split.ordinaryIncome;
      } else realizedGain += rsuRealizedGain(s, lot.cost);
    }
    const price = priceOf(lot.symbol);
    const heldCost = roundMoney(held * lot.cost);
    const heldValue = price == null ? null : roundMoney(held * price);
    const longTermDate = us ? longTermFrom(lot.acquired) : undefined;
    const qualifyingDate = us && lot.espp ? esppQualifyingDate(lot.espp.offeringDate, lot.acquired) : undefined;
    const ahead = [longTermDate, qualifyingDate].filter((d): d is ISODate => !!d && d > today).sort();
    return {
      lot,
      inWealthfolio: lot.activityIds.length > 0,
      sold,
      soldBeforeTracking: ls.reduce((a, s) => a + (s.beforeTracking ? s.shares : 0), 0),
      moved,
      held,
      oversold: sold - lot.shares > EPS ? roundQty(sold - lot.shares) : 0,
      heldCost,
      heldValue,
      unrealizedGain: heldValue == null ? null : roundMoney(heldValue - heldCost),
      realizedGain: roundMoney(realizedGain),
      realizedOrdinary: roundMoney(realizedOrdinary),
      holding: held <= EPS ? (moved > EPS && sold - moved <= EPS ? "moved" : "sold") : sold > EPS ? "partly-sold" : "held",
      ...(longTermDate ? { longTermDate } : {}),
      ...(qualifyingDate ? { qualifyingDate } : {}),
      daysToNextMilestone: held > EPS && ahead.length > 0 ? daysBetween(today, ahead[0]!) : null,
    };
  });
}

/**
 * A sale or move the owner enters by hand because Wealthfolio has no activity for it (sold in another
 * account, gifted, moved to an account Wealthfolio does not track). One record per lot, date and kind.
 */
export function handSale(lot: Lot, r: { date: ISODate; shares: number; price: number | null; note?: string }): SaleEvent | string {
  if (!(r.shares > 0)) return "Shares must be more than zero";
  if (r.date < lot.acquired) return `The date is before the lot was acquired (${lot.acquired})`;
  if (r.price != null && !(r.price >= 0)) return "Price must be zero or more";
  const moved = r.price == null;
  return {
    id: `s-h-${shortHash(`${lot.key}|${r.date}|${moved ? "m" : "s"}`)}`,
    sourceType: lot.type,
    sourceId: lot.sourceId,
    sellDate: r.date,
    shares: r.shares,
    sellPrice: r.price ?? 0,
    ...(moved ? { kind: "moved" as const } : {}),
    ...(r.note?.trim() ? { note: r.note.trim() } : {}),
  };
}

/** A sale at a loss with shares of the same symbol acquired within 30 days before or after it. */
export interface WashSaleFlag {
  saleId: string;
  /** The vest or purchase that makes it one; the nearest to the sale. */
  acquired: ISODate;
  by: "vest" | "purchase";
  /** The award (by its number) or offering (by its date) the vest or purchase belongs to. */
  source: string;
  /** The vest or purchase is still expected (not yet received). */
  expected: boolean;
}

export const WASH_SALE_DAYS = 30;

interface Acquisition {
  symbol: string;
  key: string;
  date: ISODate;
  by: "vest" | "purchase";
  source: string;
  expected: boolean;
}

/** Vests and purchases that bring shares in: received or expected, not skipped, not after the leave date. */
function acquisitions(data: { awards: readonly Award[]; offerings: readonly EsppOffering[] }, leaveDate?: ISODate | null): Acquisition[] {
  const buys: Acquisition[] = [];
  for (const a of data.awards) {
    const source = `award ${awardLabel(a)}`;
    for (const v of a.vests)
      if (v.status !== "skipped") buys.push({ symbol: a.symbol, key: lotKey("rsu", v.id), date: v.vestDate, by: "vest", source, expected: v.status !== "confirmed" });
  }
  for (const o of data.offerings)
    for (const p of o.purchases)
      if (p.status !== "skipped")
        buys.push({ symbol: o.symbol, key: lotKey("espp", p.id), date: p.purchaseDate, by: "purchase", source: `offering ${o.offeringDate}`, expected: p.status !== "confirmed" });
  return leaveDate ? buys.filter((b) => b.date <= leaveDate) : buys;
}

export interface WashWindow {
  symbol: string;
  /** First and last day (inclusive) on which a loss sale would be a possible wash sale. */
  from: ISODate;
  to: ISODate;
}

/**
 * Per symbol, the days within WASH_SALE_DAYS of a vest or purchase (as `washSales` counts them, leave date
 * applied), overlapping or touching ranges merged, sorted by symbol then date. Selling at a loss on such a
 * day would be flagged. None under tax rules "none". Pure.
 */
export function washWindows(data: { awards: readonly Award[]; offerings: readonly EsppOffering[] }, leaveDate?: ISODate | null, rules: TaxRules = "us"): WashWindow[] {
  if (rules !== "us") return [];
  const ranges = acquisitions(data, leaveDate)
    .map((b) => ({ symbol: b.symbol, from: addDays(b.date, -WASH_SALE_DAYS), to: addDays(b.date, WASH_SALE_DAYS) }))
    .sort((a, b) => compareStrings(a.symbol, b.symbol) || compareStrings(a.from, b.from));
  const out: WashWindow[] = [];
  for (const r of ranges) {
    const last = out[out.length - 1];
    if (last && last.symbol === r.symbol && r.from <= addDays(last.to, 1)) {
      if (r.to > last.to) last.to = r.to;
    } else out.push({ ...r });
  }
  return out;
}

/**
 * Possible wash sales (US rules only; none under tax rules "none"), by sale id. A flag only: the loss is not
 * disallowed and no basis is adjusted.
 * A sale counts when its price is below the lot's cost; any other vest or purchase of the symbol (received
 * or expected, not skipped, not after the leave date) within 30 days of the sale date makes it one, unless
 * all of its shares went in the same sale (shares sold in the loss sale are not replacement shares).
 * Moves and sales before tracking have no price, so they are never flagged. Pure.
 */
export function washSales(
  lots: readonly Lot[],
  sales: readonly SaleEvent[],
  data: { awards: readonly Award[]; offerings: readonly EsppOffering[] },
  leaveDate?: ISODate | null,
  rules: TaxRules = "us",
): Map<string, WashSaleFlag> {
  if (rules !== "us") return new Map();
  const buys = acquisitions(data, leaveDate);
  const byKey = new Map(lots.map((l) => [l.key, l]));
  const out = new Map<string, WashSaleFlag>();
  for (const s of sales) {
    if (s.kind === "moved" || s.beforeTracking) continue;
    const lot = byKey.get(saleLotKey(s));
    if (!lot || !((s.sellPrice - lot.cost) * s.shares < -0.005)) continue;
    // The same sale: one Wealthfolio activity, or for records without one, the same day.
    const sameSale = (o: SaleEvent) => (s.activityId ? o.activityId === s.activityId : !o.activityId && o.sellDate === s.sellDate && o.kind !== "moved");
    const allSoldHere = (key: string) => {
      const l = byKey.get(key);
      if (!l) return false;
      const here = sales.filter((o) => saleLotKey(o) === key && sameSale(o)).reduce((a, o) => a + o.shares, 0);
      return l.shares - (l.cover?.shares ?? 0) - here <= EPS; // shares sold to cover were never held
    };
    let best: Acquisition | null = null;
    for (const b of buys) {
      if (b.symbol !== lot.symbol || b.key === lot.key) continue;
      if (!b.expected && allSoldHere(b.key)) continue;
      const d = Math.abs(daysBetween(s.sellDate, b.date));
      if (d <= WASH_SALE_DAYS && (!best || d < Math.abs(daysBetween(s.sellDate, best.date)))) best = b;
    }
    if (best) out.set(s.id, { saleId: s.id, acquired: best.date, by: best.by, source: best.source, expected: best.expected });
  }
  return out;
}
