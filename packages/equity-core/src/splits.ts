/**
 * Stock splits. The addon keeps its records in today's shares: applying a split rewrites the vests,
 * purchases and sale records dated before it (shares x ratio, per-share prices / ratio). Wealthfolio's
 * activities stay as entered, so they are scaled when read (`normalizeActivity`) and scaled back when
 * the addon writes one (`toActivityBasis`).
 */
import { daysBetween, type ISODate } from "./dates.js";
import { formatLotNote, lotKey, parseLotNote, saleLotKey, withLotNote, type AccountActivity, type ActivityPlanRow } from "./lots.js";
import { roundQty, type Award, type EsppOffering, type SaleEvent, type StockSplit } from "./model.js";


/** Shares on `date` times this is the same holding in today's shares (product of later splits). */
export function splitFactor(splits: readonly StockSplit[], symbol: string, date: ISODate): number {
  let f = 1;
  for (const s of splits) if (!s.undone && s.symbol === symbol && s.date > date) f *= s.ratio;
  return f;
}

/**
 * The same split: the same Wealthfolio SPLIT activity, or for splits recorded in the addon (no activity), the
 * same symbol, date and ratio.
 */
export function sameSplit(a: StockSplit, b: StockSplit): boolean {
  if (a.activityId || b.activityId) return a.activityId === b.activityId;
  return a.symbol === b.symbol && a.date === b.date && a.ratio === b.ratio;
}

/** Brokers can date one split a few days apart; a company never repeats a split this soon. */
const SPLIT_DATE_SLACK_DAYS = 7;
/** Whether two records are one split of the stock. Wealthfolio has one per account that held it. */
export const sameSplitEvent = (a: Pick<StockSplit, "symbol" | "date" | "ratio">, b: { symbol: string; date: ISODate; ratio?: number }): boolean =>
  a.symbol === b.symbol && a.ratio === b.ratio && Math.abs(daysBetween(a.date, b.date)) <= SPLIT_DATE_SLACK_DAYS;

/** Scales the lot-note share counts in a comment by `k`; other text is kept. */
export function scaleLotNote(comment: string, k: number): string {
  const tokens = parseLotNote(comment);
  if (k === 1 || tokens.length === 0) return comment;
  return withLotNote(comment, formatLotNote(tokens.map((t) => (t.shares !== undefined ? { ...t, shares: roundQty(t.shares * k) } : t))));
}

/** A Wealthfolio activity in today's shares. `noteScale` scales its lot-note counts the same way. */
export function normalizeActivity(a: AccountActivity, splits: readonly StockSplit[]): AccountActivity {
  const f = splitFactor(splits, a.symbol, a.date);
  if (f === 1 || a.type === "SPLIT") return a;
  return { ...a, quantity: roundQty(a.quantity * f), unitPrice: a.unitPrice / f, noteScale: f };
}

/** A planned activity (in today's shares) in the shares of its own date, for writing to Wealthfolio. */
export function toActivityBasis(row: ActivityPlanRow, splits: readonly StockSplit[]): ActivityPlanRow {
  const f = splitFactor(splits, row.symbol, row.date);
  if (f === 1) return row;
  return { ...row, quantity: roundQty(row.quantity / f), unitPrice: row.unitPrice * f, comment: scaleLotNote(row.comment, 1 / f) };
}

export interface SplitRecords {
  awards: Award[];
  offerings: EsppOffering[];
  sales: SaleEvent[];
}

/**
 * Applies `split` to the records: everything dated before it is scaled (shares x ratio, prices /
 * ratio). With `future`, unvested vests and expected purchases on or after the date are scaled too
 * (they were entered before the split), and so are award totals. Recorded vests and purchases on or
 * after the date are left alone: they are already in post-split shares. Only changed sales are returned.
 * Undo is the same call with the inverse ratio.
 */
export function applySplit(rec: { awards: readonly Award[]; offerings: readonly EsppOffering[]; sales: readonly SaleEvent[] }, split: Pick<StockSplit, "symbol" | "date" | "ratio" | "future">): SplitRecords {
  const r = split.ratio;
  const n = (x: number) => roundQty(x * r);
  const p = (x: number) => x / r;
  const pOpt = (x: number | undefined) => (x === undefined ? undefined : p(x));
  const nOpt = (x: number | undefined) => (x === undefined ? undefined : n(x));
  const scaled = (date: ISODate, recorded: boolean) => date < split.date || (split.future === true && !recorded);

  const awards = rec.awards.map((a) => {
    if (a.symbol !== split.symbol) return a;
    return {
      ...a,
      totalShares: split.future ? n(a.totalShares) : a.totalShares,
      vests: a.vests.map((v) => {
        if (!scaled(v.vestDate, v.status === "confirmed" || v.status === "skipped")) return v;
        const out = { ...v, shares: n(v.shares), estSharesWithheld: n(v.estSharesWithheld), estNetShares: n(v.estNetShares), estFmv: p(v.estFmv) };
        if (v.actualShares !== undefined) out.actualShares = nOpt(v.actualShares)!;
        if (v.actualSharesWithheld !== undefined) out.actualSharesWithheld = nOpt(v.actualSharesWithheld)!;
        if (v.actualFmv !== undefined) out.actualFmv = pOpt(v.actualFmv)!;
        if (v.sellToCover?.price !== undefined) out.sellToCover = { ...v.sellToCover, price: p(v.sellToCover.price) };
        return out;
      }),
    };
  });
  const offerings = rec.offerings.map((o) => {
    if (o.symbol !== split.symbol) return o;
    return {
      ...o,
      offeringFmv: o.offeringDate < split.date ? p(o.offeringFmv) : o.offeringFmv,
      purchases: o.purchases.map((x) =>
        scaled(x.purchaseDate, x.status === "confirmed" || x.status === "skipped") ? { ...x, shares: n(x.shares), price: p(x.price), purchaseFmv: p(x.purchaseFmv) } : x,
      ),
    };
  });
  const symbolOf = new Map<string, string>([
    ...rec.awards.flatMap((a) => a.vests.map((v) => [lotKey("rsu", v.id), a.symbol] as [string, string])),
    ...rec.offerings.flatMap((o) => o.purchases.map((x) => [lotKey("espp", x.id), o.symbol] as [string, string])),
  ]);
  const sales = rec.sales
    .filter((s) => !s.cover && symbolOf.get(saleLotKey(s)) === split.symbol && s.sellDate < split.date)
    .map((s) => ({ ...s, shares: n(s.shares), sellPrice: p(s.sellPrice) }));
  return { awards, offerings, sales };
}
