/**
 * Symbols and Wealthfolio's tickers. A record's symbol is the ticker Wealthfolio uses today. Activities from before a
 * ticker change keep the old one there, so an old ticker is recognized by what is already linked to it.
 */
import { lotsFromData, saleLotKey } from "./lots.js";
import type { Award, EsppOffering, SaleEvent, Settings, StockSplit } from "./model.js";
import { sameSplitEvent } from "./splits.js";
import type { AssetRefs } from "./storage.js";

/**
 * The symbol of each Wealthfolio ticker that isn't one itself: that of the records linked to an activity under it.
 * A ticker some record uses as its symbol is never read as another. Tickers are upper-cased.
 */
export function symbolsByTicker(
  data: { awards: readonly Award[]; offerings: readonly EsppOffering[]; sales: readonly SaleEvent[] },
  splits: readonly StockSplit[],
  activities: Iterable<{ id: string; symbol: string }>,
): Map<string, string> {
  const lots = lotsFromData(data.awards, data.offerings);
  const symbolOfLot = new Map(lots.map((l) => [l.key, l.symbol]));
  const symbolOfActivity = new Map<string, string>();
  const learn = (id: string | null | undefined, symbol: string | undefined) => {
    if (id && symbol && !symbolOfActivity.has(id)) symbolOfActivity.set(id, symbol);
  };
  for (const l of lots) for (const id of l.activityIds) learn(id, l.symbol);
  for (const a of data.awards) for (const v of a.vests) learn(v.sellToCover?.activityId, a.symbol);
  for (const s of data.sales) learn(s.activityId, symbolOfLot.get(saleLotKey(s)));
  for (const s of splits) learn(s.activityId, s.symbol);

  const own = new Set([...data.awards, ...data.offerings].map((r) => r.symbol.toUpperCase()));
  const out = new Map<string, string>();
  for (const { id, symbol } of activities) {
    const ticker = symbol.toUpperCase();
    const known = symbolOfActivity.get(id);
    if (known && ticker && !own.has(ticker) && !out.has(ticker)) out.set(ticker, known);
  }
  return out;
}

/** Moves one key of a record; a value already under the new key wins. */
function moveKey<T>(rec: Record<string, T>, from: string, to: string): Record<string, T> {
  if (!(from in rec)) return rec;
  const { [from]: value, ...rest } = rec;
  return { [to]: value as T, ...rest };
}

/** What settings keep by symbol, moved to a symbol's new name: splits, manual prices, accepted differences, plans. */
export function renameSymbolInSettings(s: Settings, from: string, to: string): Settings {
  const splits = s.splits ?? [];
  const kept = splits.filter((x) => x.symbol !== from);
  const moved = splits.filter((x) => x.symbol === from).map((x) => ({ ...x, symbol: to }));
  return {
    ...s,
    plans: s.plans.map((p) => (p.symbol === from ? { ...p, symbol: to } : p)),
    manualPrices: moveKey(s.manualPrices, from, to),
    manualCurrencies: moveKey(s.manualCurrencies, from, to),
    ...(s.splits ? { splits: [...kept, ...moved.filter((m) => !kept.some((k) => sameSplitEvent(k, m)))].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0)) } : {}),
    ...(s.reconcileAck
      ? { reconcileAck: Object.keys(s.reconcileAck).reduce((acc, k) => (k === from || k.endsWith(`:${from}`) ? moveKey(acc, k, k.slice(0, k.length - from.length) + to) : acc), s.reconcileAck) }
      : {}),
  };
}

export const renameSymbolInAssets = (refs: AssetRefs, from: string, to: string): AssetRefs => moveKey(refs, from, to);
