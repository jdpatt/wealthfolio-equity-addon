/** View model for Wealthfolio sync: lots, what is not in Wealthfolio yet, and sales to map. Pure. */
import {
  beforeHistory,
  deliveryGroups,
  exactMatches,
  heldByLot,
  linkCandidates,
  linkedActivityIds,
  lotSummary,
  lotsFromData,
  mapSales,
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
  type VestEvent,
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
  beforeHistory: (BeforeHistory & { settled: boolean })[];
  /** Keys of lots acquired before the account's history. */
  preHistory: Set<string>;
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
  opts: { windows?: LinkWindows; leaveDate?: ISODate | null } = {},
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
        const l = byKey.get(`${s.sourceType}:${s.sourceId}`);
        return `${s.sourceType.toUpperCase()} ${l?.acquired ?? s.sourceId} × ${s.shares}`;
      })
      .join(", "),
  }));
  mapped.sort((a, b) => (a.sellDate < b.sellDate ? 1 : a.sellDate > b.sellDate ? -1 : 0));

  const items: SkippedItem[] = [
    ...data.awards.flatMap((award) =>
      award.vests
        .filter((v) => (v.status === "skipped" || (v.status === "confirmed" && v.notTracked)) && v.vestDate <= today)
        .map((vest) => ({ key: `rsu:${vest.id}`, date: vest.vestDate, type: "RSU" as const, symbol: award.symbol, source: award.awardNumber?.trim() || award.id, shares: vest.actualShares ?? vest.shares, award, vest })),
    ),
    ...data.offerings.flatMap((offering) =>
      offering.purchases
        .filter((p) => (p.status === "skipped" || (p.status === "confirmed" && p.notTracked)) && p.purchaseDate <= today)
        .map((purchase) => ({ key: `espp:${purchase.id}`, date: purchase.purchaseDate, type: "ESPP" as const, symbol: offering.symbol, source: `offering ${offering.offeringDate}`, shares: purchase.shares, offering, purchase })),
    ),
  ].sort((a, b) => (a.date < b.date ? -1 : 1));
  const isNotTracked = (it: SkippedItem) => (it.vest?.notTracked ?? it.purchase?.notTracked) === true;
  const skipped = items.filter((it) => !isNotTracked(it));

  const early = activities ? beforeHistory(lots, activities) : [];
  const preHistory = new Set(early.flatMap((b) => b.lots.map((l) => l.key)));
  const settledKeys = new Set(data.sales.filter((s) => s.beforeTracking).map((s) => `${s.sourceType}:${s.sourceId}`));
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
      .filter((p) => p.status === "forecast" && p.purchaseDate < today && !(opts.leaveDate && p.purchaseDate > opts.leaveDate))
      .map((purchase) => ({ offering, purchase })),
  );

  const rows = lotSummary(lots, data.sales, priceOf, today);
  const salesByLot = new Map<string, SaleEvent[]>();
  for (const s of data.sales) {
    const k = `${s.sourceType}:${s.sourceId}`;
    salesByLot.set(k, [...(salesByLot.get(k) ?? []), s].sort((a, b) => (a.sellDate < b.sellDate ? -1 : 1)));
  }

  return {
    lots,
    rows,
    rowByKey: new Map(rows.map((r) => [r.lot.key, r])),
    salesByLot,
    held: heldByLot(lots, data.sales),
    pending,
    autoLinks: activities ? exactMatches(pending) : [],
    beforeHistory: early.map((b) => ({ ...b, settled: b.lots.every((l) => settledKeys.has(l.key)) })),
    preHistory,
    mapping: activities ? mapSales(lots, data.sales, activities) : null,
    mapped,
    skipped,
    notTracked: items.filter(isNotTracked),
    staleLinks,
    staleSales,
    partial,
    duePurchases,
  };
}

/** One thing the owner has to do, in the order the review list shows them. */
export type TodoItem =
  | { kind: "setup"; key: string; text: string }
  | { kind: "vesting"; key: string; date: ISODate; symbol: string; award: Award; vest: VestEvent }
  | { kind: "history"; key: string; date: ISODate; symbol: string; before: BeforeHistory }
  | { kind: "delivery"; key: string; date: ISODate; symbol: string; pending: PendingItem }
  | { kind: "sale"; key: string; date: ISODate; symbol: string; activity: AccountActivity; reason: string }
  | { kind: "skipped"; key: string; date: ISODate; symbol: string; item: SkippedItem }
  | { kind: "stale-link"; key: string; date: ISODate; symbol: string; stale: StaleLink }
  | { kind: "stale-sale"; key: string; date: ISODate; symbol: string; stale: StaleSale }
  | { kind: "purchase"; key: string; date: ISODate; symbol: string; due: DuePurchase }
  | { kind: "partial"; key: string; date: ISODate; symbol: string; partial: PartialItem }
  | { kind: "reconcile"; key: string; symbol: string; addon: number; wealthfolio: number };

/**
 * Everything needing the owner, as one list: account setup, vests to record, lots before the account's
 * history, deliveries to link or log, sales to map, skipped items to confirm. Pure.
 */
export function todoItems(
  view: LotsView,
  awaiting: readonly { award: Award; vest: VestEvent }[],
  accountProblem: string | null,
  mismatches: readonly { symbol: string; addon: number; wealthfolio: number }[] = [],
): TodoItem[] {
  const byDate = <T extends { date: ISODate }>(xs: T[]) => xs.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  // A held difference is only worth raising once the symbol's links, mappings and history are settled:
  // until then those items already explain it.
  const unsettled = new Set([
    ...view.pending.map((p) => p.group.symbol),
    ...view.partial.map((p) => p.group.symbol),
    ...(view.mapping?.needsMapping ?? []).map((n) => n.activity.symbol),
    ...view.beforeHistory.filter((b) => !b.settled).map((b) => b.symbol),
    ...view.staleLinks.map((s) => s.lot.symbol),
    ...(view.staleSales.length ? view.lots.map((l) => l.symbol) : []),
  ]);
  return [
    ...(accountProblem ? [{ kind: "setup" as const, key: "setup", text: accountProblem }] : []),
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
    ...view.beforeHistory.filter((b) => !b.settled).map((before) => ({ kind: "history" as const, key: `history:${before.symbol}`, date: before.start, symbol: before.symbol, before })),
    ...byDate([
      ...view.pending.map((pending) => ({ kind: "delivery" as const, key: `delivery:${pending.group.id}`, date: pending.group.date, symbol: pending.group.symbol, pending })),
      ...(view.mapping?.needsMapping ?? []).map(({ activity, reason }) => ({ kind: "sale" as const, key: `sale:${activity.id}`, date: activity.date, symbol: activity.symbol, activity, reason })),
      ...view.partial.map((partial) => ({ kind: "partial" as const, key: `partial:${partial.group.id}`, date: partial.group.date, symbol: partial.group.symbol, partial })),
      ...view.skipped.map((item) => ({ kind: "skipped" as const, key: `skipped:${item.key}`, date: item.date, symbol: item.symbol, item })),
    ]),
    ...mismatches.filter((m) => !unsettled.has(m.symbol)).map((m) => ({ kind: "reconcile" as const, key: `reconcile:${m.symbol}`, ...m })),
  ];
}

/** Groups to log with one click: pending, checked, and with no possible match already in Wealthfolio. */
export const loggable = (pending: readonly PendingItem[]): DeliveryGroup[] =>
  pending.filter((p) => p.candidates != null && p.candidates.length === 0).map((p) => p.group);

export const holdingLabel: Record<LotRow["holding"], string> = { held: "Held", "partly-sold": "Partly sold", sold: "Sold", moved: "Moved out" };

/**
 * Per symbol, shares the addon expects in the equity account (held from lots that are in Wealthfolio or
 * part of its opening position) against Wealthfolio's holding there. Only differences not acknowledged.
 */
export function heldMismatches(view: LotsView, holdings: ReadonlyMap<string, number>, ack: Readonly<Record<string, string>>): { symbol: string; addon: number; wealthfolio: number }[] {
  const addon = new Map<string, number>();
  for (const r of view.rows) {
    if (r.lot.notTracked || !(r.inWealthfolio || view.preHistory.has(r.lot.key))) continue;
    addon.set(r.lot.symbol, (addon.get(r.lot.symbol) ?? 0) + r.held);
  }
  const out: { symbol: string; addon: number; wealthfolio: number }[] = [];
  for (const [symbol, a] of addon) {
    const w = holdings.get(symbol) ?? 0;
    const round = (n: number) => Math.round(n * 1e6) / 1e6;
    if (Math.abs(a - w) < 1e-6 || ack[symbol] === `${round(a)}|${round(w)}`) continue;
    out.push({ symbol, addon: round(a), wealthfolio: round(w) });
  }
  return out;
}
