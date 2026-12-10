import { addDays, compareDates, isIsoDate, type ISODate } from "./dates.js";
import { roundMoney } from "./model.js";

export interface Quote {
  date: ISODate;
  close: number;
}

/**
 * Defensive normalisation: drops malformed rows, sorts ascending by date, and keeps the LAST
 * occurrence of a duplicated date. Input is not mutated.
 */
export function sortQuotes(quotes: readonly Quote[]): Quote[] {
  const byDate = new Map<string, Quote>();
  for (const q of quotes) {
    if (q && isIsoDate(q.date) && Number.isFinite(q.close) && q.close >= 0) byDate.set(q.date, { date: q.date, close: q.close });
  }
  return [...byDate.values()].sort((a, b) => compareDates(a.date, b.date));
}

export function latestQuote(quotes: readonly Quote[]): Quote | null {
  const s = sortQuotes(quotes);
  return s.length ? s[s.length - 1]! : null;
}

/** Closest close on or before `date`; null if history starts later. */
export function closeOnOrBefore(quotes: readonly Quote[], date: ISODate): Quote | null {
  let best: Quote | null = null;
  for (const q of sortQuotes(quotes)) {
    if (q.date <= date) best = q;
    else break;
  }
  return best;
}

export interface PriceResolution {
  price: number | null;
  source: "quote" | "manual" | "none";
  asOf: ISODate | null;
}

/** Current price: latest quote, else the manual per-symbol price, else none (caller shows the notice). */
export function resolveCurrentPrice(quotes: readonly Quote[], manualPrice?: number | null): PriceResolution {
  const l = latestQuote(quotes);
  if (l) return { price: l.close, source: "quote", asOf: l.date };
  if (manualPrice != null && Number.isFinite(manualPrice) && manualPrice >= 0) return { price: manualPrice, source: "manual", asOf: null };
  return { price: null, source: "none", asOf: null };
}

export interface FmvResult {
  fmv: number | null;
  source: "history" | "current" | "manual" | "none";
}

/**
 * FMV for a vest: past/today -> the last close before the vest date (the prior trading day's close);
 * future -> the current price. Rounded to cents, as a currency amount.
 */
export function fmvForDate(args: {
  date: ISODate;
  today: ISODate;
  quotes: readonly Quote[];
  manualPrice?: number | null;
}): FmvResult {
  const { date, today, quotes, manualPrice } = args;
  if (date <= today) {
    const q = closeOnOrBefore(quotes, addDays(date, -1));
    if (q) return { fmv: roundMoney(q.close), source: "history" };
    return manualPrice != null && Number.isFinite(manualPrice) ? { fmv: roundMoney(manualPrice), source: "manual" } : { fmv: null, source: "none" };
  }
  const cur = resolveCurrentPrice(quotes, manualPrice);
  if (cur.price === null) return { fmv: null, source: "none" };
  // A future date is valued at the current price; there is no price projection.
  return { fmv: roundMoney(cur.price), source: cur.source === "manual" ? "manual" : "current" };
}
