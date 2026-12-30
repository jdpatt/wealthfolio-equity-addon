/** View model for Wealthfolio sync: lots, what is not in Wealthfolio yet, and sales to map. Pure. */
import {
  applySplit,
  coverSales,
  beforeHistory,
  deliveryGroups,
  exactMatches,
  heldByLot,
  linkCandidates,
  linkedActivityIds,
  lotSummary,
  lotsFromData,
  mapSales,
  washSales,
  pendingGroups,
  type AccountActivity,
  type Award,
  type BeforeHistory,
  type Link,
  type DeliveryGroup,
  type EsppOffering,
  type EsppPurchase,
  type ISODate,
  type LinkCandidate,
  type Lot,
  type LotRow,
  type SaleEvent,
  type SaleMapping,
  type StockSplit,
  type TaxRules,
  type WashSaleFlag,
  type VestEvent,
  awardLabel,
  compareStrings,
  lotKey,
  isAfterLeave,
  roundQty,
  saleLotKey,
  salesByLot,
  sameSplitEvent,
  vestShares,
} from "equity-core";

export interface PendingItem {
  group: DeliveryGroup;
  /** null until the account's activities have been read. */
  candidates: LinkCandidate[] | null;
}

export interface MappedSale {
  activityId: string;
  sellDate: ISODate;
  sellPrice: number;
  shares: number;
  /** A transfer out (shares moved), not a sale. */
  moved: boolean;
  /** e.g. "RSU 2025-06-15 × 40, ESPP 2024-06-30 × 10" */
  lots: string;
}

export interface SkippedItem {
  key: string;
  date: ISODate;
  type: "RSU" | "ESPP";
  symbol: string;
  /** Award ID or offering date. */
  source: string;
  shares: number;
  award?: Award;
  vest?: VestEvent;
  offering?: EsppOffering;
  purchase?: EsppPurchase;
}

export interface LotsView {
  lots: Lot[];
  rows: LotRow[];
  /** Row per lot key, for the Awards and ESPP tables. */
  rowByKey: Map<string, LotRow>;
  /** Sale records per lot key (mapped sales and sold before tracking). */
  salesByLot: Map<string, SaleEvent[]>;
  held: Map<string, number>;
  pending: PendingItem[];
  /** Links safe to make without asking (exact, unambiguous matches). Empty until activities are read. */
  autoLinks: Link[];
  /** Lots that predate the account's history, per symbol; `settled` once the owner has said which were held. */
  beforeHistory: (BeforeHistory & { settled: boolean; accountId: string | null })[];
  /** Keys of lots acquired before the account's history. */
  preHistory: Set<string>;
  /** Keys of lots whose account has not been read yet: whether they are in Wealthfolio is unknown. */
  unread: Set<string>;
  /** null until activities are read. */
  mapping: SaleMapping | null;
  mapped: MappedSale[];
  /** Past vests and purchases marked as skipped; "Mark as received" turns them into lots. */
  skipped: SkippedItem[];
  /** Past vests and purchases the owner chose not to track in Wealthfolio (shown so they can be restored). */
  notTracked: SkippedItem[];
  /** Links to activities no longer in the equity account (deleted, or the account changed). Empty until read. */
  staleLinks: StaleLink[];
  /** Mapped sales whose SELL was deleted or changed in Wealthfolio. Empty until read. */
  staleSales: StaleSale[];
  /** Deliveries linked to deposits that add up to fewer shares than received. Empty until read. */
  partial: PartialItem[];
  /** Expected ESPP purchases whose date has passed (and not after the leave date). */
  duePurchases: DuePurchase[];
  /** Possible wash sales by sale id (a flag only; see `washSales`). */
  washSales: Map<string, WashSaleFlag>;
  /** Splits recorded in Wealthfolio for a tracked symbol that the addon has not applied (with `activityId`). */
  newSplits: StockSplit[];
  /** Splits that came from Wealthfolio whose SPLIT activity was deleted or changed there. Empty until read. */
  removedSplits: StockSplit[];
}

export interface PartialItem {
  group: DeliveryGroup;
  linkedShares: number;
}

export interface DuePurchase {
  offering: EsppOffering;
  purchase: EsppPurchase;
}

/** Days around a vest or ESPP purchase date to look for its Wealthfolio deposit. */
export interface LinkWindows {
  rsu: number;
  espp: number;
}

export interface StaleLink {
  lot: Lot;
  activityId: string;
}

export interface StaleSale {
  activityId: string;
  sellDate: ISODate;
  shares: number;
  reason: string;
}

export function lotsView(
  data: { awards: readonly Award[]; offerings: readonly EsppOffering[]; sales: readonly SaleEvent[] },
  activities: readonly AccountActivity[] | null,
  priceOf: (symbol: string) => number | null,
  today: ISODate,
  opts: { windows?: LinkWindows; leaveDate?: ISODate | null; splits?: readonly StockSplit[]; taxRules?: TaxRules; accountId?: string | null } = {},
): LotsView {
  const windows = opts.windows ?? { rsu: 3, espp: 10 };
  const lots = lotsFromData(data.awards, data.offerings);
  const linked = linkedActivityIds(lots);
  const byKey = new Map(lots.map((l) => [l.key, l]));

  const mappedBy = new Map<string, SaleEvent[]>();
  for (const s of data.sales) if (s.activityId) mappedBy.set(s.activityId, [...(mappedBy.get(s.activityId) ?? []), s]);
  const mapped: MappedSale[] = [...mappedBy.entries()].map(([activityId, ss]) => ({
    activityId,
    sellDate: ss[0]!.sellDate,
    sellPrice: ss[0]!.sellPrice,
    shares: ss.reduce((a, s) => a + s.shares, 0),
    moved: ss[0]!.kind === "moved",
    lots: ss
      .map((s) => {
        const l = byKey.get(saleLotKey(s));
        return `${s.sourceType.toUpperCase()} ${l?.acquired ?? s.sourceId} × ${s.shares}`;
      })
      .join(", "),
  }));
  mapped.sort((a, b) => compareStrings(b.sellDate, a.sellDate));

  const items: SkippedItem[] = [
    ...data.awards.flatMap((award) =>
      award.vests
        .filter((v) => (v.status === "skipped" || (v.status === "confirmed" && v.notTracked)) && v.vestDate <= today)
        .map((vest) => ({ key: lotKey("rsu", vest.id), date: vest.vestDate, type: "RSU" as const, symbol: award.symbol, source: awardLabel(award), shares: vestShares(vest), award, vest })),
    ),
    ...data.offerings.flatMap((offering) =>
      offering.purchases
        .filter((p) => (p.status === "skipped" || (p.status === "confirmed" && p.notTracked)) && p.purchaseDate <= today)
        .map((purchase) => ({ key: lotKey("espp", purchase.id), date: purchase.purchaseDate, type: "ESPP" as const, symbol: offering.symbol, source: `offering ${offering.offeringDate}`, shares: purchase.shares, offering, purchase })),
    ),
  ].sort((a, b) => compareStrings(a.date, b.date));
  const isNotTracked = (it: SkippedItem) => (it.vest?.notTracked ?? it.purchase?.notTracked) === true;
  const skipped = items.filter((it) => !isNotTracked(it));

  const early = activities ? beforeHistory(lots, activities) : [];
  const preHistory = new Set(early.flatMap((b) => b.lots.map((l) => l.key)));
  const settledKeys = new Set(data.sales.filter((s) => s.beforeTracking).map(saleLotKey));
  // An opening position belongs to the lots before the account's history, never to a later delivery.
  const taken = new Set([...linked, ...early.flatMap((b) => b.opening.map((a) => a.id))]);
  const pending = pendingGroups(lots.filter((l) => !preHistory.has(l.key))).map((group) => ({ group, candidates: activities ? linkCandidates(group, activities, taken, group.type === "espp" ? windows.espp : windows.rsu) : null }));

  const byActivity = new Map((activities ?? []).map((a) => [a.id, a]));
  const staleLinks: StaleLink[] = activities ? lots.flatMap((lot) => lot.activityIds.filter((id) => !byActivity.has(id)).map((activityId) => ({ lot, activityId }))) : [];
  const staleSales: StaleSale[] = activities
    ? mapped.flatMap((m) => {
        const a = byActivity.get(m.activityId);
        const reason = !a
          ? "The sale is no longer in Wealthfolio"
          : a.type !== (m.moved ? "TRANSFER_OUT" : "SELL")
            ? `The activity is now a ${a.type}`
            : Math.abs(a.quantity - m.shares) > 1e-6
              ? `Wealthfolio now shows ${a.quantity} shares; ${m.shares} are mapped`
              : a.date !== m.sellDate
                ? `Wealthfolio now dates it ${a.date}`
                : null;
        return reason ? [{ activityId: m.activityId, sellDate: m.sellDate, shares: m.shares, reason }] : [];
      })
    : [];

  // Linked deposits that cover only part of a delivery (e.g. two ESPP deposits, one linked so far).
  const partial: PartialItem[] = [];
  if (activities) {
    const holders = new Map<string, Set<string>>();
    for (const l of lots) for (const id of l.activityIds) holders.set(id, new Set([...(holders.get(id) ?? []), l.key]));
    for (const g of deliveryGroups(lots.filter((l) => l.activityIds.length > 0 && !preHistory.has(l.key)))) {
      const keys = new Set(g.lots.map((l) => l.key));
      const ids = [...new Set(g.lots.flatMap((l) => l.activityIds))];
      if (ids.some((id) => !byActivity.has(id) || [...holders.get(id)!].some((k) => !keys.has(k)))) continue;
      const linkedShares = ids.reduce((a, id) => a + byActivity.get(id)!.quantity, 0);
      if (linkedShares < g.shares - 1e-6) partial.push({ group: g, linkedShares });
    }
  }

  const duePurchases: DuePurchase[] = data.offerings.flatMap((offering) =>
    offering.purchases
      .filter((p) => p.status === "forecast" && p.purchaseDate < today && !isAfterLeave(p.purchaseDate, opts.leaveDate))
      .map((purchase) => ({ offering, purchase })),
  );

  const rows = lotSummary(lots, data.sales, priceOf, today, opts.taxRules);

  return {
    lots,
    rows,
    rowByKey: new Map(rows.map((r) => [r.lot.key, r])),
    salesByLot: salesByLot(data.sales),
    held: heldByLot(lots, data.sales),
    pending,
    autoLinks: activities ? exactMatches(pending) : [],
    beforeHistory: early.map((b) => ({ ...b, settled: b.lots.every((l) => settledKeys.has(l.key)), accountId: opts.accountId ?? null })),
    preHistory,
    unread: new Set(activities ? [] : lots.map((l) => l.key)),
    mapping: activities ? mapSales(lots, data.sales, activities, windows.rsu) : null,
    mapped,
    skipped,
    notTracked: items.filter(isNotTracked),
    staleLinks,
    staleSales,
    partial,
    duePurchases,
    washSales: washSales(lots, data.sales, data, opts.leaveDate, opts.taxRules),
    ...splitChanges(lots, activities, opts.splits ?? []),
  };
}

/** One thing the owner has to do, in the order the review list shows them. */
export type TodoItem =
  | { kind: "setup"; key: string; text: string }
  | { kind: "vesting"; key: string; date: ISODate; symbol: string; award: Award; vest: VestEvent }
  | { kind: "history"; key: string; date: ISODate; symbol: string; before: LotsView["beforeHistory"][number] }
  | { kind: "delivery"; key: string; date: ISODate; symbol: string; pending: PendingItem }
  | { kind: "sale"; key: string; date: ISODate; symbol: string; activity: AccountActivity; reason: string }
  | { kind: "skipped"; key: string; date: ISODate; symbol: string; item: SkippedItem }
  | { kind: "stale-link"; key: string; date: ISODate; symbol: string; stale: StaleLink }
  | { kind: "stale-sale"; key: string; date: ISODate; symbol: string; stale: StaleSale }
  | { kind: "purchase"; key: string; date: ISODate; symbol: string; due: DuePurchase }
  | { kind: "partial"; key: string; date: ISODate; symbol: string; partial: PartialItem }
  | ({ kind: "reconcile"; key: string } & HeldMismatch)
  | { kind: "split"; key: string; date: ISODate; symbol: string; split: StockSplit };

/**
 * Everything needing the owner, as one list: account setup, vests to record, lots before the account's
 * history, deliveries to link or log, sales to map, skipped items to confirm. Pure.
 */
export function todoItems(
  view: LotsView,
  awaiting: readonly { award: Award; vest: VestEvent }[],
  accountProblems: readonly string[],
  mismatches: readonly HeldMismatch[] = [],
): TodoItem[] {
  const byDate = <T extends { date: ISODate }>(xs: T[]) => xs.sort((a, b) => compareStrings(a.date, b.date));
  return [
    ...accountProblems.map((text) => ({ kind: "setup" as const, key: `setup:${text}`, text })),
    // A split comes first: until it is applied, share counts on both sides don't compare.
    ...view.newSplits.map((split) => ({ kind: "split" as const, key: `split:${split.symbol}:${split.date}`, date: split.date, symbol: split.symbol, split })),
    ...byDate([
      ...awaiting.map(({ award, vest }) => ({ kind: "vesting" as const, key: `vesting:${vest.id}`, date: vest.vestDate, symbol: award.symbol, award, vest })),
      ...view.duePurchases.map((due) => ({ kind: "purchase" as const, key: `purchase:${due.purchase.id}`, date: due.purchase.purchaseDate, symbol: due.offering.symbol, due })),
    ]),
    ...view.staleLinks.map((stale) => ({ kind: "stale-link" as const, key: `stale-link:${stale.lot.key}:${stale.activityId}`, date: stale.lot.acquired, symbol: stale.lot.symbol, stale })),
    ...view.staleSales.map((stale) => ({
      kind: "stale-sale" as const,
      key: `stale-sale:${stale.activityId}`,
      date: stale.sellDate,
      symbol: view.lots.find((l) => (view.salesByLot.get(l.key) ?? []).some((s) => s.activityId === stale.activityId))?.symbol ?? "",
      stale,
    })),
    ...view.beforeHistory.filter((b) => !b.settled).map((before) => ({ kind: "history" as const, key: `history:${before.accountId}:${before.symbol}`, date: before.start, symbol: before.symbol, before })),
    ...byDate([
      ...view.pending.map((pending) => ({ kind: "delivery" as const, key: `delivery:${pending.group.id}`, date: pending.group.date, symbol: pending.group.symbol, pending })),
      ...(view.mapping?.needsMapping ?? []).map(({ activity, reason }) => ({ kind: "sale" as const, key: `sale:${activity.id}`, date: activity.date, symbol: activity.symbol, activity, reason })),
      ...view.partial.map((partial) => ({ kind: "partial" as const, key: `partial:${partial.group.id}`, date: partial.group.date, symbol: partial.group.symbol, partial })),
      ...view.skipped.map((item) => ({ kind: "skipped" as const, key: `skipped:${item.key}`, date: item.date, symbol: item.symbol, item })),
    ]),
    ...mismatches.map((m) => ({ kind: "reconcile" as const, key: `reconcile:${m.accountId}:${m.symbol}`, ...m })),
  ];
}

/** Groups to log with one click: pending, checked, and with no possible match already in Wealthfolio. */
export const loggable = (pending: readonly PendingItem[]): DeliveryGroup[] =>
  pending.filter((p) => p.candidates != null && p.candidates.length === 0).map((p) => p.group);

export const holdingLabel: Record<LotRow["holding"], string> = { held: "Held", "partly-sold": "Partly sold", sold: "Sold", moved: "Moved out" };

export interface HeldMismatch {
  symbol: string;
  addon: number;
  wealthfolio: number;
  /** The equity account they differ in. */
  accountId?: string | null;
}

/**
 * Symbols with an open link, mapping, split or history item. A held difference is only worth raising once
 * those are settled: until then they already explain it.
 */
const unsettledSymbols = (view: LotsView): Set<string> =>
  new Set([
    ...view.pending.map((p) => p.group.symbol),
    ...view.partial.map((p) => p.group.symbol),
    ...(view.mapping?.needsMapping ?? []).map((n) => n.activity.symbol),
    ...view.beforeHistory.filter((b) => !b.settled).map((b) => b.symbol),
    ...view.newSplits.map((s) => s.symbol),
    ...view.staleLinks.map((s) => s.lot.symbol),
    ...(view.staleSales.length ? view.lots.map((l) => l.symbol) : []),
  ]);

/**
 * Per symbol, shares the addon expects in the equity account (held from lots that are in Wealthfolio or
 * part of its opening position) against Wealthfolio's holding there. Only for settled symbols, and
 * only differences not acknowledged (`ackOf`: the "<addon>|<wealthfolio>" the owner accepted for a symbol).
 */
export function heldMismatches(view: LotsView, holdings: ReadonlyMap<string, number>, ackOf: (symbol: string) => string | undefined): HeldMismatch[] {
  const unsettled = unsettledSymbols(view);
  const addon = new Map<string, number>();
  for (const r of view.rows) {
    if (r.lot.notTracked || !(r.inWealthfolio || view.preHistory.has(r.lot.key))) continue;
    addon.set(r.lot.symbol, (addon.get(r.lot.symbol) ?? 0) + r.held);
  }
  const out: HeldMismatch[] = [];
  for (const [symbol, a] of addon) {
    const w = holdings.get(symbol) ?? 0;
    if (unsettled.has(symbol)) continue;
    if (Math.abs(a - w) < 1e-6 || ackOf(symbol) === `${roundQty(a)}|${roundQty(w)}`) continue;
    out.push({ symbol, addon: roundQty(a), wealthfolio: roundQty(w) });
  }
  return out;
}

/**
 * Whether a split found in Wealthfolio still has to be applied to the addon's records. Wealthfolio's
 * holding is already split, so compare it with the held shares of the lots in the account both ways:
 * "apply" when only the restated records match it, "accounted" when only the records as they are match
 * (they were entered in post-split shares), otherwise "unknown" (the owner decides).
 */
export function splitDecision(
  data: { awards: readonly Award[]; offerings: readonly EsppOffering[]; sales: readonly SaleEvent[] },
  view: LotsView,
  split: StockSplit,
  holdings: ReadonlyMap<string, number>,
): "apply" | "accounted" | "unknown" {
  const wf = holdings.get(split.symbol);
  if (wf == null || view.newSplits.filter((s) => s.symbol === split.symbol).length > 1 || view.removedSplits.some((s) => s.symbol === split.symbol)) return "unknown";
  const keys = view.rows.filter((r) => r.lot.symbol === split.symbol && !r.lot.notTracked && (r.inWealthfolio || view.preHistory.has(r.lot.key))).map((r) => r.lot.key);
  if (keys.length === 0) return "unknown";
  const sum = (held: ReadonlyMap<string, number>) => keys.reduce((a, k) => a + (held.get(k) ?? 0), 0);
  const asIs = sum(view.held);
  const stored = data.sales.filter((s) => !s.cover);
  const out = applySplit({ awards: data.awards, offerings: data.offerings, sales: stored }, { ...split, future: false });
  const changed = new Map(out.sales.map((s) => [s.id, s]));
  const restated = sum(heldByLot(lotsFromData(out.awards, out.offerings), [...stored.map((s) => changed.get(s.id) ?? s), ...coverSales(out.awards)]));
  const near = (x: number) => Math.abs(x - wf) < 1e-6;
  if (near(restated) && !near(asIs)) return "apply";
  if (near(asIs) && !near(restated)) return "accounted";
  return "unknown";
}

// ------------------------------------------------------------------ activity timeline

export type ActivityKind = "vest" | "purchase" | "sale" | "cover" | "moved" | "before" | "split";

/** Where an activity row stands in Wealthfolio. */
export type WealthfolioRef =
  | { state: "linked"; activities: AccountActivity[]; missing: number }
  | { state: "opening" }
  | { state: "not-tracked" }
  | { state: "by-hand" }
  | { state: "before-history" }
  | { state: "split"; recordOnly: boolean }
  | { state: "none" }
  | { state: "unknown" };

export interface ActivityRow {
  key: string;
  date: ISODate;
  kind: ActivityKind;
  symbol: string;
  /** Vests and purchases: the award or offering. Sales and moves: the lot they came from. */
  source: string;
  shares: number;
  /** Cost per share for vests and purchases, sale price for sales; null for moves. */
  price: number | null;
  /** Realized gain on a sale; null otherwise. */
  gain: number | null;
  wealthfolio: WealthfolioRef;
  note?: string;
  /** Sales only: a possible wash sale. */
  washSale?: WashSaleFlag;
}

/**
 * Every vest and purchase received and every sale or move out of them, newest first, from the addon's
 * own records. Pure; `activities` (null until read) only adds which Wealthfolio activity each one is.
 */
export function activityRows(
  view: LotsView,
  data: { awards: readonly Award[]; offerings: readonly EsppOffering[] },
  activities: readonly AccountActivity[] | null,
  splits: readonly StockSplit[] = [],
): ActivityRow[] {
  const byId = new Map((activities ?? []).map((a) => [a.id, a]));
  const awardName = new Map(data.awards.map((a) => [a.id, `Award ${awardLabel(a)}`]));
  const offeringName = new Map(data.offerings.map((o) => [o.id, `Offering ${o.offeringDate}`]));
  const lotTitle = (l: Lot) => `${LOT_LABEL[l.type].short} ${l.acquired}`;
  const ref = (ids: readonly string[], read = activities != null): WealthfolioRef => {
    if (!read) return { state: "unknown" };
    const found = ids.flatMap((id) => (byId.has(id) ? [byId.get(id)!] : []));
    return { state: "linked", activities: found, missing: ids.length - found.length };
  };

  const rows: ActivityRow[] = [];
  for (const l of view.lots) {
    const read = activities != null && !view.unread.has(l.key);
    rows.push({
      key: `in:${l.key}`,
      date: l.acquired,
      kind: l.type === "espp" ? "purchase" : "vest",
      symbol: l.symbol,
      source: (l.type === "espp" ? offeringName : awardName).get(l.parentId) ?? l.parentId,
      shares: l.shares,
      price: l.cost,
      gain: null,
      wealthfolio: l.activityIds.length
        ? ref(l.activityIds, read)
        : l.notTracked
          ? { state: "not-tracked" }
          : view.preHistory.has(l.key)
            ? { state: "opening" }
            : read
              ? { state: "none" }
              : { state: "unknown" },
    });
    for (const s of view.salesByLot.get(l.key) ?? []) {
      if (s.shares <= 0) continue;
      const moved = s.kind === "moved";
      const kind: ActivityKind = s.beforeTracking ? "before" : moved ? "moved" : s.cover ? "cover" : "sale";
      rows.push({
        key: `out:${s.id}`,
        date: s.sellDate,
        kind,
        symbol: l.symbol,
        source: lotTitle(l),
        shares: s.shares,
        price: kind === "sale" || kind === "cover" ? s.sellPrice : null,
        gain: kind === "sale" || kind === "cover" ? Math.round((s.sellPrice - l.cost) * s.shares * 100) / 100 : null,
        wealthfolio: s.activityId ? ref([s.activityId], read) : s.beforeTracking ? { state: "before-history" } : s.cover ? (read ? { state: "none" } : { state: "unknown" }) : { state: "by-hand" },
        ...(s.note ? { note: s.note } : {}),
        ...(view.washSales.has(s.id) ? { washSale: view.washSales.get(s.id)! } : {}),
      });
    }
  }
  for (const sp of splits) {
    if (sp.undone) continue;
    rows.push({
      key: `split:${sp.symbol}:${sp.date}:${sp.activityId ?? sp.ratio}`,
      date: sp.date,
      kind: "split",
      symbol: sp.symbol,
      source: splitLabel(sp.ratio),
      shares: 0,
      price: null,
      gain: null,
      wealthfolio: sp.activityId ? (activities ? ref([byId.has(sp.activityId) ? sp.activityId : (activities.find((a) => a.type === "SPLIT" && sameSplitEvent(sp, a))?.id ?? sp.activityId)]) : { state: "unknown" }) : { state: "split", recordOnly: sp.recordOnly === true },
      ...(sp.recordOnly ? { note: "Records were already in post-split shares" } : sp.future ? { note: "Unvested vests and expected purchases restated too" } : {}),
    });
  }
  // Newest first; on one day, what left before what arrived (reads top-down as reverse time).
  const order = (k: ActivityKind) => (k === "vest" || k === "purchase" ? 1 : 0);
  return rows.sort((a, b) => compareStrings(b.date, a.date) || order(a.kind) - order(b.kind) || compareStrings(a.key, b.key));
}

/**
 * Splits to apply and to take back, from the SPLIT activities. Wealthfolio records a split once per account,
 * so activities of one symbol and ratio within days of each other are one split (`sameSplitEvent`). A Wealthfolio split is known by its
 * activity id or by being that same split. One that came from Wealthfolio is taken back when no activity
 * records it any more or its ratio changed (a changed one then comes back as new).
 */
export function splitChanges(lots: readonly Lot[], activities: readonly AccountActivity[] | null, known: readonly StockSplit[]): { newSplits: StockSplit[]; removedSplits: StockSplit[] } {
  if (!activities) return { newSplits: [], removedSplits: [] };
  const symbols = new Set(lots.map((l) => l.symbol));
  const found = activities.filter((a) => a.type === "SPLIT" && symbols.has(a.symbol) && a.ratio && a.ratio > 0 && a.ratio !== 1);
  // By id whatever its symbol: a split is not gone because no lot has its symbol just now.
  const byId = new Map(activities.filter((a) => a.type === "SPLIT").map((a) => [a.id, a]));
  const removedSplits = known.filter((s) => s.activityId && byId.get(s.activityId)?.ratio !== s.ratio && !found.some((a) => sameSplitEvent(s, a)));
  const kept = known.filter((s) => !removedSplits.includes(s));
  const newSplits = found
    .filter((a) => !kept.some((s) => s.activityId === a.id || sameSplitEvent(s, a)))
    .map((a) => ({ symbol: a.symbol, date: a.date, ratio: a.ratio!, activityId: a.id }))
    .sort((a, b) => compareStrings(a.date, b.date))
    .filter((s, i, all) => all.findIndex((x) => sameSplitEvent(x, s)) === i);
  return { newSplits, removedSplits };
}

/** "2-for-1", or "1-for-4" for a reverse split. */
/** How a lot's type reads in text: short "RSU", long "RSU vest", or the bare noun "vest". */
export const LOT_LABEL = {
  rsu: { short: "RSU", long: "RSU vest", noun: "vest" },
  espp: { short: "ESPP", long: "ESPP purchase", noun: "purchase" },
} as const;
/** A lot as named in a sentence: "vest" or "ESPP purchase". */
export const lotName = (lot: Pick<Lot, "type">): string => (lot.type === "espp" ? LOT_LABEL.espp.long : LOT_LABEL.rsu.noun);
/** A Wealthfolio activity that takes shares out: a sale, or a transfer out. */
export const outWord = (transferOut: boolean): string => (transferOut ? "transfer out" : "sale");

export const splitLabel = (ratio: number): string => (ratio >= 1 ? `${+ratio.toFixed(6)}-for-1` : `1-for-${+(1 / ratio).toFixed(6)}`);
