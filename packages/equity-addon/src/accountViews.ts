/**
 * More than one equity account: each plan's shares arrive in its own account, so matching runs once per
 * account, on that account's records and activities only, and the results are joined for display. With one
 * account in use this is `lotsView` unchanged. Pure.
 */
import {
  accountIdOf,
  compareStrings,
  firstPlan,
  lotKey,
  roundQty,
  saleLotKey,
  sameSplitEvent,
  washSales,
  type AccountActivity,
  type Award,
  type EsppOffering,
  type ISODate,
  type SaleEvent,
  type Settings,
  type StockSplit,
} from "equity-core";
import { heldMismatches, lotsView, splitChanges, splitDecision, type HeldMismatch, type LotsView } from "./lotsView";

export interface EquityRecords {
  awards: Award[];
  offerings: EsppOffering[];
  sales: SaleEvent[];
}

export interface AccountRecords {
  /** null: its plan has no account chosen yet. */
  accountId: string | null;
  records: EquityRecords;
}

export interface AccountPart extends AccountRecords {
  /** null until the account's activities have been read. */
  activities: AccountActivity[] | null;
  view: LotsView;
}

/** The records of each account in use, the first plan's account first. At least one entry, also without records. */
export function recordsByAccount(data: { awards: readonly Award[]; offerings: readonly EsppOffering[]; sales: readonly SaleEvent[] }, settings: Settings): AccountRecords[] {
  const by = new Map<string | null, EquityRecords>();
  const accountOfLot = new Map<string, string | null>();
  const recordsOf = (accountId: string | null) => {
    const found = by.get(accountId);
    if (found) return found;
    const fresh: EquityRecords = { awards: [], offerings: [], sales: [] };
    by.set(accountId, fresh);
    return fresh;
  };
  for (const a of data.awards) {
    const id = accountIdOf(a, settings);
    recordsOf(id).awards.push(a);
    for (const v of a.vests) accountOfLot.set(lotKey("rsu", v.id), id);
  }
  for (const o of data.offerings) {
    const id = accountIdOf(o, settings);
    recordsOf(id).offerings.push(o);
    for (const p of o.purchases) accountOfLot.set(lotKey("espp", p.id), id);
  }
  const main = firstPlan(settings).accountId;
  if (by.size === 0) recordsOf(main);
  const first = by.has(main) ? main : [...by.keys()][0]!;
  // A sale whose vest or purchase was deleted stays with the first account.
  for (const s of data.sales) recordsOf(accountOfLot.get(saleLotKey(s)) ?? first).sales.push(s);
  return [...by].map(([accountId, records]) => ({ accountId, records })).sort((a, b) => Number(b.accountId === first) - Number(a.accountId === first));
}

const viewOptions = (settings: Settings) => ({
  windows: { rsu: settings.linkWindowRsuDays ?? 3, espp: settings.linkWindowEsppDays ?? 10 },
  leaveDate: settings.leaveDate,
  splits: settings.splits,
  taxRules: settings.taxRules,
});

export function accountParts(
  accounts: readonly AccountRecords[],
  activitiesOf: (accountId: string | null) => AccountActivity[] | null,
  settings: Settings,
  priceOf: (symbol: string) => number | null,
  today: ISODate,
): AccountPart[] {
  const all = accounts.map((a) => ({ ...a, activities: activitiesOf(a.accountId) }));
  // A sale whose vest or purchase was deleted belongs to the account that has its activity (see recordsByAccount).
  const home = new Map(all.flatMap((a) => (a.activities ?? []).map((x) => [x.id, a.accountId] as const)));
  const lotKeys = new Set(all.flatMap((a) => [...a.records.awards.flatMap((x) => x.vests.map((v) => lotKey("rsu", v.id))), ...a.records.offerings.flatMap((x) => x.purchases.map((q) => lotKey("espp", q.id)))]));
  const accountOf = (s: SaleEvent, listed: string | null) => (!lotKeys.has(saleLotKey(s)) && s.activityId ? (home.get(s.activityId) ?? listed) : listed);
  const sales = all.flatMap((a) => a.records.sales.map((s) => ({ s, accountId: accountOf(s, a.accountId) })));
  return all.map(({ activities, ...rest }) => {
    const a = { ...rest, records: { ...rest.records, sales: sales.filter((x) => x.accountId === rest.accountId).map((x) => x.s) } };
    return { ...a, activities, view: lotsView(a.records, activities, priceOf, today, { ...viewOptions(settings), accountId: a.accountId }) };
  });
}

/** Activities of every account read so far; null when none is. */
export function allActivities(parts: readonly AccountPart[]): AccountActivity[] | null {
  const read = parts.flatMap((p) => (p.activities ? [p.activities] : []));
  return read.length ? read.flat() : null;
}

/** The accounts' views as one. Wash sales and splits are worked out across all of them. */
export function joinViews(parts: readonly AccountPart[], settings: Settings): LotsView {
  if (parts.length === 1) return parts[0]!.view;
  const views = parts.map((p) => p.view);
  const mappings = views.flatMap((v) => (v.mapping ? [v.mapping] : []));
  const lots = views.flatMap((v) => v.lots).sort((a, b) => compareStrings(a.acquired, b.acquired) || compareStrings(a.key, b.key));
  const records = { awards: parts.flatMap((p) => p.records.awards), offerings: parts.flatMap((p) => p.records.offerings) };
  const splits = splitChanges(lots, allActivities(parts), settings.splits);
  return {
    lots,
    rows: views.flatMap((v) => v.rows).sort((a, b) => compareStrings(a.lot.acquired, b.lot.acquired) || compareStrings(a.lot.key, b.lot.key)),
    rowByKey: new Map(views.flatMap((v) => [...v.rowByKey])),
    salesByLot: new Map(views.flatMap((v) => [...v.salesByLot])),
    held: new Map(views.flatMap((v) => [...v.held])),
    pending: views.flatMap((v) => v.pending),
    autoLinks: views.flatMap((v) => v.autoLinks),
    beforeHistory: views.flatMap((v) => v.beforeHistory),
    preHistory: new Set(views.flatMap((v) => [...v.preHistory])),
    unread: new Set(views.flatMap((v) => [...v.unread])),
    mapping: mappings.length ? { linked: mappings.flatMap((m) => m.linked), covers: mappings.flatMap((m) => m.covers), needsMapping: mappings.flatMap((m) => m.needsMapping) } : null,
    mapped: views.flatMap((v) => v.mapped).sort((a, b) => compareStrings(b.sellDate, a.sellDate)),
    skipped: views.flatMap((v) => v.skipped),
    notTracked: views.flatMap((v) => v.notTracked).sort((a, b) => compareStrings(a.date, b.date)),
    staleLinks: views.flatMap((v) => v.staleLinks),
    staleSales: views.flatMap((v) => v.staleSales),
    partial: views.flatMap((v) => v.partial),
    duePurchases: views.flatMap((v) => v.duePurchases),
    washSales: washSales(lots, parts.flatMap((p) => p.records.sales), records, settings.leaveDate, settings.taxRules),
    newSplits: splits.newSplits,
    // A split may live only in an account that could not be read: it is not gone until every account is.
    removedSplits: parts.every((p) => p.activities) ? splits.removedSplits : [],
  };
}

type Holdings = ReadonlyMap<string, number>;

/** `Settings.reconcileAck` key of a symbol in an account; the first plan's is the bare symbol. */
export const ackKey = (accountId: string | null, symbol: string, settings: Pick<Settings, "plans">): string =>
  accountId === firstPlan(settings).accountId ? symbol : `${accountId}:${symbol}`;

/** Held differences per account, for the accounts whose activities and holdings have been read. */
export function accountMismatches(parts: readonly AccountPart[], holdingsOf: (accountId: string | null) => Holdings | null, settings: Settings): HeldMismatch[] {
  return parts.flatMap((p) => {
    const holdings = holdingsOf(p.accountId);
    if (!holdings || !p.activities) return [];
    return heldMismatches(p.view, holdings, (symbol) => settings.reconcileAck?.[ackKey(p.accountId, symbol, settings)]).map((m) => ({ ...m, accountId: p.accountId }));
  });
}

/**
 * `splitDecision` over the accounts that record the split: the others' holdings are not split yet, so they
 * say nothing about the records. "unknown" while one of those holdings has not been read.
 */
export function decideSplit(parts: readonly AccountPart[], split: StockSplit, holdingsOf: (accountId: string | null) => Holdings | null, settings: Settings): "apply" | "accounted" | "unknown" {
  // Applying it restates every account's records, so an unread account could still say otherwise.
  if (parts.some((p) => !p.activities && p.view.lots.some((l) => l.symbol === split.symbol))) return "unknown";
  const having = parts.filter((p) => p.view.lots.some((l) => l.symbol === split.symbol) && p.activities?.some((a) => a.type === "SPLIT" && sameSplitEvent(split, a)));
  const total = new Map<string, number>();
  for (const p of having) {
    const holdings = holdingsOf(p.accountId);
    if (!holdings) return "unknown";
    for (const [symbol, n] of holdings) total.set(symbol, roundQty((total.get(symbol) ?? 0) + n));
  }
  if (having.length === 0) return "unknown";
  const records = { awards: having.flatMap((p) => p.records.awards), offerings: having.flatMap((p) => p.records.offerings), sales: having.flatMap((p) => p.records.sales) };
  return splitDecision(records, joinViews(having, settings), split, total);
}
