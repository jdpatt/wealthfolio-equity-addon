/**
 * View-model helpers. Pure functions (no host, no React). All money/share math is delegated to
 * equity-core; this file only assembles rows, schedules, forms and series from it.
 */
import {
  addDays,
  DEFAULT_PLAN_ID,
  daysBetween,
  EquityStorageError,
  EXPORT_FORMAT,
  esppPurchasePrice,
  esppQualifyingDate,
  filterByLeaveDate,
  fmvForDate,
  forecastVest,
  forecastVestEvent,
  heldByLot,
  planOf,
  lotKey,
  lotsFromData,
  isIsoDate,
  roundMoney,
  vestValue,
  yearOf,
  roundTo,
  scanVests,
  ValueTooLargeError,
  vestFmv,
  vestShares,
  vestSharesWithheld,
  type Award,
  type EquityPlan,
  type EsppOffering,
  type EsppPurchase,
  type FmvResult,
  type ISODate,
  type SaleEvent,
  type Settings,
  type TaxRules,
  type RoundingRule,
  type WithholdingBucket,
  type WithholdingSplit,
  effectiveWithholding,
  withholdingLabel,
  withholdingTotalPct,
  type VestEvent,
  type VestStatus,
  washWindows,
  WASH_SALE_DAYS,
  type WashWindow,
  compareStrings,
  confirmVest,
  addMonths,
  awardLabel,
  isAfterLeave,
  WITHHOLDING_BUCKETS,
} from "equity-core";
import { validCurrency } from "./format";
import { manualFor, normSymbol, priceFor, type PriceMap } from "./prices";

export const ADDON_ID = "equity-comp";
export const ROUTE_PATH = `/addons/${ADDON_ID}`;
export const SNOOZE_DAYS = 7;

// ------------------------------------------------------------------ dates
const pad = (n: number) => String(n).padStart(2, "0");

/** Today in the user's local time zone as YYYY-MM-DD. */
export function localToday(d: Date = new Date()): ISODate {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

// ------------------------------------------------------------------ numbers
/** Parses a user-entered number; blank or non-finite gives null. */
export function parseNumber(s: string | number | null | undefined): number | null {
  if (typeof s === "number") return Number.isFinite(s) ? s : null;
  if (s == null) return null;
  const t = s.trim().replace(/,/g, "");
  if (t === "") return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
}

export const numText = (n: number | null | undefined): string => (n == null || !Number.isFinite(n) ? "" : String(n));

let idCounter = 0;
/** Short unique id that satisfies equity-core's id rule ([A-Za-z0-9_.-], up to 64 chars). */
export function newId(prefix: string): string {
  idCounter = (idCounter + 1) % 1_000_000;
  const rnd = Math.floor(Math.random() * 0x7fffffff).toString(36);
  return `${prefix.replace(/[^A-Za-z0-9_.-]/g, "").slice(0, 20)}-${Date.now().toString(36)}${rnd}${idCounter.toString(36)}`;
}

// ------------------------------------------------------------------ schedule helper
export interface ScheduleRow {
  id: string;
  vestDate: ISODate;
  shares: number;
}

/** Equal whole-share vests every `monthsBetween` months; the remainder goes on the last vest. */
export function generateSchedule(args: {
  totalShares: number;
  firstVestDate: ISODate;
  count: number;
  monthsBetween: number;
  idPrefix: string;
}): ScheduleRow[] {
  const { totalShares, firstVestDate, count, monthsBetween, idPrefix } = args;
  if (!Number.isInteger(count) || count < 1 || count > 240) throw new RangeError("Number of vests must be a whole number from 1 to 240");
  if (!Number.isInteger(monthsBetween) || monthsBetween < 1) throw new RangeError("Months between vests must be a whole number of at least 1");
  if (!(totalShares > 0)) throw new RangeError("Total shares must be positive");
  const base = Math.floor(totalShares / count);
  const rows: ScheduleRow[] = [];
  let assigned = 0;
  for (let i = 0; i < count; i++) {
    const shares = i === count - 1 ? roundTo(totalShares - assigned, 4) : base;
    assigned += shares;
    rows.push({ id: `${idPrefix}-v${i + 1}`, vestDate: addMonths(firstVestDate, i * monthsBetween), shares });
  }
  return rows;
}

/** Vest frequencies offered by the schedule helper, in months between vests. */
export const VEST_FREQUENCIES: readonly { months: number; label: string; adjective: string }[] = [
  { months: 1, label: "Monthly", adjective: "monthly" },
  { months: 3, label: "Quarterly", adjective: "quarterly" },
  { months: 6, label: "Every 6 months", adjective: "semiannual" },
  { months: 12, label: "Yearly", adjective: "annual" },
];

/** Percent of the award per vest for an even schedule of `count` vests (4 dp), or "" when count is not usable. */
export function percentPerVest(count: string): string {
  const n = parseNumber(count);
  return n != null && Number.isInteger(n) && n >= 1 ? String(roundTo(100 / n, 4)) : "";
}

/** Number of vests for an even `pct` per vest (6.25 -> 16), or "" unless 100 / pct is a whole number. */
export function vestsForPercent(pct: string): string {
  const p = parseNumber(pct);
  if (p == null || !(p > 0) || p > 100) return "";
  const n = 100 / p;
  return Math.abs(n - Math.round(n)) < 1e-6 ? String(Math.round(n)) : "";
}

/** "16 quarterly vests over 4 years": the span is first to last vest plus one period. */
export function describeSchedule(count: string, months: number): string {
  const n = parseNumber(count);
  if (n == null || !Number.isInteger(n) || n < 1) return "";
  const freq = VEST_FREQUENCIES.find((f) => f.months === months)?.adjective ?? `every-${months}-month`;
  const span = n * months;
  const spanText = span % 12 === 0 ? `${span / 12} year${span === 12 ? "" : "s"}` : `${span} months`;
  return `${n} ${freq} vest${n === 1 ? "" : "s"} over ${spanText}`;
}

// ------------------------------------------------------------------ pricing context
export interface PricingCtx {
  today: ISODate;
  prices: PriceMap;
  settings: Settings;
}

export function fmvFor(symbol: string, date: ISODate, ctx: PricingCtx): FmvResult {
  const sp = priceFor(ctx.prices, symbol);
  return fmvForDate({
    date,
    today: ctx.today,
    quotes: sp?.quotes ?? [],
    manualPrice: manualFor(ctx.settings.manualPrices, symbol),
  });
}

/** Current price per symbol, or null (quote, cache or manual, as resolved by the price adapter). */
export function currentPriceFor(symbol: string, ctx: PricingCtx): number | null {
  const sp = priceFor(ctx.prices, symbol);
  if (sp?.current.price != null) return sp.current.price;
  return manualFor(ctx.settings.manualPrices, symbol);
}

/**
 * Currency of a symbol's prices: the Wealthfolio holding's when its quotes are used, else the manual price's
 * currency from Settings, else null.
 */
export function currencyFor(symbol: string, ctx: Pick<PricingCtx, "prices" | "settings">): string | null {
  const sp = priceFor(ctx.prices, symbol);
  if (sp?.currency && sp.source !== "manual" && sp.source !== "none") return sp.currency;
  const s = normSymbol(symbol);
  const manual = Object.entries(ctx.settings.manualCurrencies).find(([k]) => normSymbol(k) === s)?.[1];
  return manual?.trim() ? manual.trim().toUpperCase() : null;
}

/** The symbols of the awards and offerings, sorted. */
export const trackedSymbols = (data: { awards: readonly Award[]; offerings: readonly EsppOffering[] }): string[] =>
  [...new Set([...data.awards.map((a) => a.symbol), ...data.offerings.map((o) => o.symbol)])].sort();

/** The symbols of each plan's awards and offerings, by plan id; plans without any are missing. */
export function symbolsByPlan(data: { awards: readonly Award[]; offerings: readonly EsppOffering[]; settings: Settings }): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const r of [...data.awards, ...data.offerings]) {
    const list = (out[planOf(r, data.settings).id] ??= []);
    if (!list.includes(r.symbol)) list.push(r.symbol);
  }
  return out;
}

/**
 * The currencies of the tracked symbols, most used first (ties by code). Amounts are shown in the first; more
 * than one means totals add amounts in different currencies, which the Overview points out.
 */
export function trackedCurrencies(
  data: { awards: readonly Award[]; offerings: readonly EsppOffering[] },
  ctx: Pick<PricingCtx, "prices" | "settings">,
): string[] {
  const count = new Map<string, number>();
  for (const sym of [...data.awards.map((a) => a.symbol), ...data.offerings.map((o) => o.symbol)]) {
    const c = currencyFor(sym, ctx);
    if (c) count.set(c, (count.get(c) ?? 0) + 1);
  }
  return [...count.entries()].sort((a, b) => b[1] - a[1] || compareStrings(a[0], b[0])).map(([c]) => c);
}

/** The award's withholding split in effect: its overrides, else its plan's buckets. */
export const withholdingFor = (award: Award, s: Settings): WithholdingSplit => effectiveWithholding(planOf(award, s).withholding, award.withholding);
/** The award's withholding election: the sum of its split. */
export const electionFor = (award: Award, s: Settings): number => withholdingTotalPct(withholdingFor(award, s));

export type WithholdingKey = keyof WithholdingSplit;
const BUCKET_HINTS: Record<TaxRules, Record<WithholdingKey, string>> = {
  us: { incomeTaxPct: "Federal income tax", regionalTaxPct: "State income tax", socialPct: "Social Security, Medicare and the like" },
  none: { incomeTaxPct: "Income tax", regionalTaxPct: "Regional or local income tax", socialPct: "Social security contributions and the like" },
};
/** The withholding buckets in order, named as Settings says (or the defaults for its tax rules). */
export const withholdingBuckets = (s: Pick<Settings, "taxRules" | "withholdingLabels">): { key: WithholdingKey; name: string; hint: string }[] =>
  WITHHOLDING_BUCKETS.map(({ key, bucket }) => ({ key, name: withholdingLabel(s, bucket), hint: BUCKET_HINTS[s.taxRules][key] }));
export type WithholdingText = Record<WithholdingKey, string>;
export const withholdingText = (w: Partial<WithholdingSplit> | undefined): WithholdingText => ({
  incomeTaxPct: numText(w?.incomeTaxPct),
  regionalTaxPct: numText(w?.regionalTaxPct),
  socialPct: numText(w?.socialPct),
});

/** Bucket fields moved to another plan: those at the old plan's percent take the new one's; edited ones stay. */
export const withholdingForPlan = (t: WithholdingText, from: WithholdingSplit, to: WithholdingSplit): WithholdingText => {
  const next = { ...t };
  for (const { key } of WITHHOLDING_BUCKETS) if (parseNumber(t[key]) === from[key]) next[key] = numText(to[key]);
  return next;
};

/**
 * Parses the bucket fields. `blankAllowed`: a blank bucket is left out (an award override); otherwise every
 * bucket is required. Each bucket and the total must be 0 to 100. `buckets` names them in errors.
 */
export function parseWithholding(t: WithholdingText, buckets: readonly { key: WithholdingKey; name: string }[], blankAllowed: true, base: WithholdingSplit): FormResult<Partial<WithholdingSplit>>;
export function parseWithholding(t: WithholdingText, buckets: readonly { key: WithholdingKey; name: string }[], blankAllowed: false): FormResult<WithholdingSplit>;
export function parseWithholding(t: WithholdingText, buckets: readonly { key: WithholdingKey; name: string }[], blankAllowed: boolean, base?: WithholdingSplit): FormResult<Partial<WithholdingSplit>> {
  const errors: string[] = [];
  const out: Partial<WithholdingSplit> = {};
  for (const { key, name } of buckets) {
    if (blankAllowed && t[key].trim() === "") continue;
    const n = parseNumber(t[key]);
    if (n == null || n < 0 || n > 100) errors.push(`${name} withholding must be between 0 and 100.`);
    else out[key] = n;
  }
  if (!errors.length && withholdingTotalPct(effectiveWithholding(base ?? { incomeTaxPct: 0, regionalTaxPct: 0, socialPct: 0 }, out)) > 100) {
    errors.push("Total withholding must be 100% or less.");
  }
  return errors.length ? { errors } : { value: out, errors };
}

// ------------------------------------------------------------------ vest rows
/** What the record-vest form starts from: the FMV and the shares withheld, recorded or estimated. */
export interface VestRow {
  fmv: number | null;
  fmvSource: FmvResult["source"] | "actual";
  withheld: number;
}

export function vestRow(award: Award, vest: VestEvent, ctx: PricingCtx): VestRow {
  if (vest.status === "confirmed") return { fmv: vestFmv(vest), fmvSource: "actual", withheld: vestSharesWithheld(vest) };
  const f = fmvFor(award.symbol, vest.vestDate, ctx);
  return { fmv: f.fmv, fmvSource: f.source, withheld: forecastVest(vest.shares, f.fmv ?? 0, electionFor(award, ctx.settings), planOf(award, ctx.settings).roundingRule).sharesWithheld };
}

// ------------------------------------------------------------------ prompt (snooze)
export const isSnoozed = (v: VestEvent, today: ISODate): boolean => v.snoozedUntil != null && v.snoozedUntil > today;

export interface AwaitingItem {
  award: Award;
  vest: VestEvent;
}

/** Awaiting-confirmation vests that are not snoozed, oldest first. */
export function needsInput(awards: readonly Award[], today: ISODate): AwaitingItem[] {
  const out: AwaitingItem[] = [];
  for (const award of awards) for (const vest of award.vests) if (vest.status === "awaiting-confirmation" && !isSnoozed(vest, today)) out.push({ award, vest });
  return out.sort((a, b) => compareStrings(a.vest.vestDate, b.vest.vestDate));
}

export function snoozedCount(awards: readonly Award[], today: ISODate): number {
  let n = 0;
  for (const a of awards) for (const v of a.vests) if (v.status === "awaiting-confirmation" && isSnoozed(v, today)) n++;
  return n;
}

export const snoozeVest = (v: VestEvent, today: ISODate): VestEvent => ({ ...v, snoozedUntil: addDays(today, SNOOZE_DAYS) });

export const sidebarLabel = (n: number): string => (n > 0 ? `Equity (${n})` : "Equity");
export const toastMessage = (n: number): string => (n === 1 ? "1 equity vest needs your input" : `${n} equity vests need your input`);

// ------------------------------------------------------------------ equity position (Overview)
/**
 * Gross shares by vest date, as a broker counts them: vested = every vest whose date has come (confirmed,
 * skipped or awaiting input, using the actual share count when recorded); unvested = forecast vests.
 * Ignores the leave date, so the two add up to the award's schedule.
 */
export function awardShareSplit(a: Pick<Award, "vests">): { vested: number; unvested: number } {
  let vested = 0;
  let unvested = 0;
  for (const v of a.vests) {
    if (v.status === "forecast") unvested += v.shares;
    else vested += vestShares(v);
  }
  return { vested: roundTo(vested, 4), unvested: roundTo(unvested, 4) };
}

export interface UnvestedRow {
  key: string;
  award: Award;
  vest: VestEvent;
  vestDate: ISODate;
  /** Gross forecast shares (before tax withholding). */
  shares: number;
  /** shares x current price; null when no price exists. */
  value: number | null;
  symbol: string;
  grantDate: ISODate;
  awardId: string;
}

export interface UnvestedView {
  rows: UnvestedRow[];
  /** Forecast vests dated after the leave date (hidden everywhere). */
  excludedCount: number;
  /** The hidden vests; the chart still draws them, shaded. */
  excludedRows: UnvestedRow[];
}

/** Forecast vests, minus those after the leave date, sorted by date. Valued at the CURRENT price. */
export function unvestedRows(awards: readonly Award[], ctx: PricingCtx): UnvestedView {
  const all: UnvestedRow[] = [];
  for (const award of awards) {
    const price = currentPriceFor(award.symbol, ctx);
    for (const vest of award.vests) {
      if (vest.status !== "forecast") continue;
      all.push({
        key: `${award.id}:${vest.id}`,
        award,
        vest,
        vestDate: vest.vestDate,
        shares: vest.shares,
        value: price == null ? null : roundMoney(vest.shares * price),
        symbol: award.symbol,
        grantDate: award.grantDate,
        awardId: awardLabel(award),
      });
    }
  }
  all.sort((a, b) => compareStrings(a.vestDate, b.vestDate) || compareStrings(a.key, b.key));
  const { included, excluded, excludedCount } = filterByLeaveDate(all, (r) => r.vestDate, ctx.settings.leaveDate);
  return { rows: included, excludedCount, excludedRows: excluded };
}

export interface VestIncomeYear {
  year: number;
  /** Income of recorded vests: shares x FMV at vest. */
  recorded: number;
  /** Estimated income of vests not recorded yet, valued like the vest table (past close, else the current price). */
  estimated: number;
  /** Estimated income of vests not recorded yet that are after the leave date; not in `estimated`. */
  afterLeave: number;
  /** Vests counted in the year. */
  vests: number;
  /** Vests not recorded yet with no price, left out of `estimated`. */
  unpriced: number;
}

/** Vest income by year starts this many years before the current one; later years are not capped. */
export const VEST_INCOME_PAST_YEARS = 2;

/**
 * RSU vest income per calendar year, as the tax snapshot counts it: recorded vests at their actual value, the
 * rest at an estimate. Skipped vests are left out. Vests not recorded yet that are after the leave date are
 * kept apart in `afterLeave` (the tax snapshot leaves them out). Oldest year first; years with no vests between
 * the first and last are kept, at zero.
 */
export function vestIncomeByYear(awards: readonly Award[], ctx: PricingCtx): VestIncomeYear[] {
  const byYear = new Map<number, VestIncomeYear>();
  const firstYear = yearOf(ctx.today) - VEST_INCOME_PAST_YEARS;
  for (const award of awards) {
    for (const v of award.vests) {
      if (v.status === "skipped" || yearOf(v.vestDate) < firstYear) continue;
      const recorded = v.status === "confirmed";
      const afterLeave = !recorded && isAfterLeave(v.vestDate, ctx.settings.leaveDate);
      const year = yearOf(v.vestDate);
      const y = byYear.get(year) ?? { year, recorded: 0, estimated: 0, afterLeave: 0, vests: 0, unpriced: 0 };
      y.vests++;
      if (recorded) y.recorded += vestValue(v);
      else {
        const fmv = fmvFor(award.symbol, v.vestDate, ctx).fmv;
        if (fmv == null) y.unpriced++;
        else if (afterLeave) y.afterLeave += v.shares * fmv;
        else y.estimated += v.shares * fmv;
      }
      byYear.set(year, y);
    }
  }
  if (!byYear.size) return [];
  const years = [...byYear.keys()];
  const out: VestIncomeYear[] = [];
  for (let year = Math.min(...years); year <= Math.max(...years); year++) {
    const y = byYear.get(year) ?? { year, recorded: 0, estimated: 0, afterLeave: 0, vests: 0, unpriced: 0 };
    out.push({ ...y, recorded: roundMoney(y.recorded), estimated: roundMoney(y.estimated), afterLeave: roundMoney(y.afterLeave) });
  }
  return out;
}

export interface PositionLine {
  shares: number;
  /** null when at least one symbol has no price (a sum would understate). */
  value: number | null;
}

export interface SymbolQuote {
  symbol: string;
  /** Instrument name from Wealthfolio, when known. */
  name: string | null;
  price: number | null;
  currency: string | null;
  /** Newest close minus the one before it; null for a manual price or fewer than two quotes. */
  change: number | null;
  /** `change` as a fraction of the earlier close (0.0095 = 0.95%); null when `change` is. */
  changePct: number | null;
}

/** A symbol's current price, and its change since the previous quote when the price comes from Wealthfolio quotes. */
export function symbolQuote(symbol: string, ctx: PricingCtx): SymbolQuote {
  const sp = priceFor(ctx.prices, symbol);
  const price = currentPriceFor(symbol, ctx);
  const q = sp?.source === "quote" ? sp.quotes : [];
  const last = q[q.length - 1];
  const prev = q[q.length - 2];
  const change = last && prev && price === last.close ? roundTo(last.close - prev.close, 4) : null;
  return {
    symbol,
    name: sp?.name ?? null,
    price,
    currency: currencyFor(symbol, ctx),
    change,
    changePct: change != null && prev!.close > 0 ? change / prev!.close : null,
  };
}

export interface EquityPosition {
  esppOwned: PositionLine;
  rsuOwned: PositionLine;
  owned: PositionLine;
  unvested: PositionLine;
  total: PositionLine;
  /** Current price per symbol that appears in the position (null = unknown), with its day change. */
  prices: SymbolQuote[];
  excludedAfterLeave: number;
  /** Vests whose date has passed but are not recorded yet (counted nowhere). */
  awaitingCount: number;
}

const sumLine = (parts: PositionLine[]): PositionLine => ({
  shares: roundTo(
    parts.reduce((a, p) => a + p.shares, 0),
    4,
  ),
  value: parts.some((p) => p.value == null)
    ? null
    : roundMoney(parts.reduce((a, p) => a + (p.value ?? 0), 0)),
});

/**
 * Owned = shares still held: confirmed-vest net shares (delivered, after withholding) + confirmed ESPP
 * purchase shares, minus shares of linked sales.
 * Unvested = forecast vests on or before the leave date (gross shares). Both are valued at the current price.
 */
export function equityPosition(
  awards: readonly Award[],
  offerings: readonly EsppOffering[],
  ctx: PricingCtx,
  sales: readonly SaleEvent[] = [],
  uv: UnvestedView = unvestedRows(awards, ctx),
): EquityPosition {
  type Slot = { espp: number; rsu: number; unvested: number };
  const bySymbol = new Map<string, Slot>();
  const slot = (sym: string): Slot => {
    let x = bySymbol.get(sym);
    if (!x) {
      x = { espp: 0, rsu: 0, unvested: 0 };
      bySymbol.set(sym, x);
    }
    return x;
  };
  let awaitingCount = 0;
  for (const a of awards) for (const v of a.vests) if (v.status === "awaiting-confirmation") awaitingCount++;
  const lots = lotsFromData(awards, offerings);
  const held = heldByLot(lots, sales);
  for (const l of lots) slot(l.symbol)[l.type] += held.get(l.key) ?? 0;
  for (const r of uv.rows) slot(r.symbol).unvested += r.shares;

  const line = (pick: (x: Slot) => number): PositionLine => {
    const parts: PositionLine[] = [];
    for (const [sym, x] of bySymbol) {
      const shares = pick(x);
      const price = currentPriceFor(sym, ctx);
      parts.push({ shares, value: shares === 0 ? 0 : price == null ? null : roundMoney(shares * price) });
    }
    return sumLine(parts);
  };
  const esppOwned = line((x) => x.espp);
  const rsuOwned = line((x) => x.rsu);
  const unvested = line((x) => x.unvested);
  const owned = sumLine([esppOwned, rsuOwned]);
  return {
    esppOwned,
    rsuOwned,
    owned,
    unvested,
    total: sumLine([owned, unvested]),
    prices: [...bySymbol.keys()].sort().map((symbol) => symbolQuote(symbol, ctx)),
    excludedAfterLeave: uv.excludedCount,
    awaitingCount,
  };
}

export interface NextVest {
  date: ISODate;
  totalShares: number;
  /** null when any award on that date has no price. */
  totalValue: number | null;
  daysAway: number;
  lines: { awardId: string; symbol: string; shares: number; value: number | null }[];
}

/** The earliest upcoming forecast vest date (leave date applied), summed across the awards vesting that day. */
export function nextVest(awards: readonly Award[], ctx: PricingCtx, uv: UnvestedView = unvestedRows(awards, ctx)): NextVest | null {
  const first = uv.rows.find((r) => r.vestDate >= ctx.today);
  if (!first) return null;
  const byAward = new Map<string, NextVest["lines"][number]>();
  for (const r of uv.rows.filter((x) => x.vestDate === first.vestDate)) {
    const cur = byAward.get(r.award.id);
    byAward.set(r.award.id, { awardId: r.awardId, symbol: r.symbol, ...(cur ? sumLine([cur, r]) : { shares: r.shares, value: r.value }) });
  }
  const lines = [...byAward.values()];
  const total = sumLine(lines);
  return { date: first.vestDate, totalShares: total.shares, totalValue: total.value, daysAway: daysBetween(ctx.today, first.vestDate), lines };
}

export type UpcomingKind = "vest" | "purchase" | "qualifies";

export interface UpcomingEvent {
  key: string;
  kind: UpcomingKind;
  date: ISODate;
  daysAway: number;
  symbol: string;
  /** Award ID for vests, offering date for ESPP. */
  ref: string;
  shares: number;
  /** Current-price value; null when no price. */
  value: number | null;
}

/**
 * Dated events after the Next vest card, soonest first (leave date applied): later RSU vests, expected ESPP
 * purchases, and qualifying dates of ESPP purchases already made. Vests on the next-vest date are left out
 * because that card shows them.
 */
export function upcomingEvents(
  awards: readonly Award[],
  offerings: readonly EsppOffering[],
  ctx: PricingCtx,
  limit = 6,
  uv: UnvestedView = unvestedRows(awards, ctx),
): UpcomingEvent[] {
  const next = nextVest(awards, ctx, uv);
  const events: UpcomingEvent[] = [];
  for (const r of uv.rows) {
    if (r.vestDate < ctx.today || r.vestDate === next?.date) continue;
    events.push({ key: `v:${r.key}`, kind: "vest", date: r.vestDate, daysAway: 0, symbol: r.symbol, ref: r.awardId, shares: r.shares, value: r.value });
  }
  for (const r of esppRows(offerings, ctx)) {
    if (r.afterLeave) continue;
    const base = { symbol: r.offering.symbol, ref: r.offering.offeringDate, shares: r.purchase.shares, value: r.currentValue, daysAway: 0 };
    if (r.purchase.status === "forecast") {
      if (r.purchase.purchaseDate >= ctx.today) events.push({ ...base, key: `p:${r.key}`, kind: "purchase", date: r.purchase.purchaseDate });
    } else if (r.qualifyingDate && r.qualifyingDate >= ctx.today) events.push({ ...base, key: `q:${r.key}`, kind: "qualifies", date: r.qualifyingDate });
  }
  events.sort((a, b) => compareStrings(a.date, b.date) || compareStrings(a.key, b.key));
  return events.slice(0, limit).map((e) => ({ ...e, daysAway: daysBetween(ctx.today, e.date) }));
}

export interface TimelineMark {
  key: string;
  kind: UpcomingKind;
  date: ISODate;
  symbol: string;
  /** Shares on that date, summed for the symbol and kind. */
  shares: number;
}

export interface TimelineLane {
  symbol: string;
  marks: TimelineMark[];
  /** Wash-sale windows, clipped to the range. */
  wash: WashWindow[];
  /** The window today falls in, unclipped (so its real end shows). */
  washNow: WashWindow | null;
  /** The next window starting after today, if any. */
  washNext: WashWindow | null;
}

export interface EventTimeline {
  start: ISODate;
  end: ISODate;
  lanes: TimelineLane[];
}

/**
 * Dated events and wash-sale windows from WASH_SALE_DAYS before today to `months` ahead, one lane per symbol
 * (leave date applied). Marks: vests and purchases (received or expected, not skipped) and qualifying dates of
 * received ESPP purchases. Qualifying dates and wash-sale windows are US rules: none under tax rules "none".
 */
export function eventTimeline(awards: readonly Award[], offerings: readonly EsppOffering[], ctx: PricingCtx, months = 6): EventTimeline {
  const start = addDays(ctx.today, -WASH_SALE_DAYS);
  const end = addMonths(ctx.today, months);
  const leave = ctx.settings.leaveDate;
  const us = ctx.settings.taxRules === "us";
  const marks = new Map<string, TimelineMark>();
  const add = (kind: UpcomingKind, date: ISODate, symbol: string, shares: number) => {
    if (date < start || date > end) return;
    const key = `${symbol}:${kind}:${date}`;
    const cur = marks.get(key);
    if (cur) cur.shares = roundTo(cur.shares + shares, 4);
    else marks.set(key, { key, kind, date, symbol, shares });
  };
  for (const a of awards) for (const v of a.vests) if (v.status !== "skipped" && !isAfterLeave(v.vestDate, leave)) add("vest", v.vestDate, a.symbol, vestShares(v));
  for (const o of offerings)
    for (const p of o.purchases) {
      if (p.status === "skipped" || isAfterLeave(p.purchaseDate, leave)) continue;
      add("purchase", p.purchaseDate, o.symbol, p.shares);
      if (us && p.status !== "forecast") add("qualifies", p.qualifyingDate, o.symbol, p.shares);
    }
  const windows = washWindows({ awards, offerings }, leave, ctx.settings.taxRules);
  const symbols = trackedSymbols({ awards, offerings });
  const lanes = symbols
    .map((symbol): TimelineLane => {
      const mine = windows.filter((w) => w.symbol === symbol);
      return {
        symbol,
        marks: [...marks.values()].filter((m) => m.symbol === symbol).sort((a, b) => compareStrings(a.date, b.date) || compareStrings(a.key, b.key)),
        wash: mine.filter((w) => w.to >= start && w.from <= end).map((w) => ({ symbol, from: w.from < start ? start : w.from, to: w.to > end ? end : w.to })),
        washNow: mine.find((w) => w.from <= ctx.today && w.to >= ctx.today) ?? null,
        washNext: mine.find((w) => w.from > ctx.today) ?? null,
      };
    })
    .filter((l) => l.marks.length > 0 || l.wash.length > 0);
  return { start, end, lanes };
}

// ------------------------------------------------------------------ future vesting chart
export type ChartRange = "3M" | "6M" | "1Y" | "2Y" | "3Y" | "4Y" | "All";
export const CHART_RANGES: readonly ChartRange[] = ["3M", "6M", "1Y", "2Y", "3Y", "4Y", "All"];
const RANGE_MONTHS: Record<Exclude<ChartRange, "All">, number> = { "3M": 3, "6M": 6, "1Y": 12, "2Y": 24, "3Y": 36, "4Y": 48 };

export interface ChartPoint {
  date: ISODate;
  /** Cumulative unvested shares vesting on or before `date`. */
  shares: number;
  /** Cumulative value at the current price (unpriced vests count as 0). */
  value: number;
}

/**
 * Stepped cumulative series of unvested quantity: 0 on `today`, a step up on each vest date inside the range, and a
 * final point on the range end so the last step is drawn. "All" ends on the last vest date.
 */
export function cumulativeSeries(rows: readonly UnvestedRow[], range: ChartRange, today: ISODate): ChartPoint[] {
  const end = range === "All" ? null : addMonths(today, RANGE_MONTHS[range]);
  const inRange = rows.filter((r) => r.vestDate >= today && (end == null || r.vestDate <= end));
  const pts: ChartPoint[] = [{ date: today, shares: 0, value: 0 }];
  let shares = 0;
  let value = 0;
  for (const r of inRange) {
    shares = roundTo(shares + r.shares, 4);
    value = roundMoney(value + (r.value ?? 0));
    const last = pts[pts.length - 1]!;
    if (last.date === r.vestDate) {
      last.shares = shares;
      last.value = value;
    } else pts.push({ date: r.vestDate, shares, value });
  }
  const last = pts[pts.length - 1]!;
  const endDate = end ?? last.date;
  if (endDate > last.date) pts.push({ date: endDate, shares: last.shares, value: last.value });
  return pts;
}

/** First date a past-looking chart range shows; null for "All". */
export const rangeStart = (range: ChartRange, today: ISODate): ISODate | null => (range === "All" ? null : addMonths(today, -RANGE_MONTHS[range]));

export type ValueEventKind = "vest" | "purchase" | "sale" | "moved";

export interface ValueEvent {
  kind: ValueEventKind;
  symbol: string;
  /** Actual date; the point it sits on is the first quote date on or after it. */
  date: ISODate;
  shares: number;
}

/** One symbol's part of a `ValuePoint`. */
export interface ValueHolding {
  symbol: string;
  shares: number;
  /** Latest close on or before the point's date; null before the symbol's first quote. */
  close: number | null;
}

export interface ValuePoint {
  date: ISODate;
  /** Owned shares at the end of `date`. */
  shares: number;
  /** Their market value at each symbol's latest close on or before `date`. */
  value: number;
  /** The symbols held at the end of `date`, plus any with an event on this point (sold out that day). */
  holdings: ValueHolding[];
  /** Vests, ESPP purchases, sales and moves since the previous point (sell-to-cover and pre-tracking sales left out). */
  events: ValueEvent[];
}

/** What the newest price move did to the owned value. */
export interface OwnedDayChange {
  amount: number;
  /** Date of the close it is measured from. */
  since: ISODate;
}

/**
 * Market value of the owned shares on each quote date, like Wealthfolio's holding chart: lots acquired on or
 * before the date, less sales on or before it, times that symbol's close. Starts at the first acquisition. Symbols
 * without quote history (manual price or none) are left out and listed in `unpriced`.
 * `dayChange` is the shares of the last point times each close's change since the previous quote, so a vest or sale
 * is not a gain or loss. It is null when a held symbol has no such change or the symbols' quote dates differ.
 */
export function ownedValueHistory(
  awards: readonly Award[],
  offerings: readonly EsppOffering[],
  sales: readonly SaleEvent[],
  prices: PriceMap,
): { points: ValuePoint[]; unpriced: string[]; dayChange: OwnedDayChange | null } {
  type Delta = { date: ISODate; shares: number; event: ValueEvent | null };
  const lots = lotsFromData(awards, offerings);
  const symbolOf = new Map(lots.map((l) => [l.key, normSymbol(l.symbol)]));
  const deltas = new Map<string, Delta[]>();
  const add = (sym: string, date: ISODate, shares: number, kind: ValueEventKind | null) =>
    deltas.set(sym, [...(deltas.get(sym) ?? []), { date, shares, event: kind ? { kind, symbol: sym, date, shares: Math.abs(shares) } : null }]);
  for (const l of lots) add(normSymbol(l.symbol), l.acquired, l.shares, l.type === "rsu" ? "vest" : "purchase");
  for (const s of sales) {
    const sym = symbolOf.get(lotKey(s.sourceType, s.sourceId));
    if (sym) add(sym, s.sellDate, -s.shares, s.cover || s.beforeTracking ? null : s.kind === "moved" ? "moved" : "sale");
  }
  const unpriced: string[] = [];
  const series: { symbol: string; deltas: Delta[]; quotes: readonly { date: ISODate; close: number }[]; d: number; q: number; held: number; close: number | null }[] = [];
  for (const [sym, ds] of deltas) {
    const quotes = priceFor(prices, sym)?.quotes ?? [];
    if (!quotes.length) unpriced.push(sym);
    else series.push({ symbol: sym, deltas: ds.sort((a, b) => compareStrings(a.date, b.date)), quotes, d: 0, q: 0, held: 0, close: null });
  }
  if (!series.length) return { points: [], unpriced: unpriced.sort(), dayChange: null };
  const start = series.reduce((m, s) => (s.deltas[0]!.date < m ? s.deltas[0]!.date : m), series[0]!.deltas[0]!.date);
  const dates = [...new Set(series.flatMap((s) => s.quotes.map((q) => q.date)))].filter((d) => d >= start).sort();
  const points: ValuePoint[] = [];
  for (const date of dates) {
    let shares = 0;
    let value = 0;
    const holdings: ValueHolding[] = [];
    const events: ValueEvent[] = [];
    for (const s of series) {
      const eventsBefore = events.length;
      for (; s.d < s.deltas.length && s.deltas[s.d]!.date <= date; s.d++) {
        const delta = s.deltas[s.d]!;
        s.held += delta.shares;
        if (delta.event) events.push(delta.event);
      }
      while (s.q < s.quotes.length && s.quotes[s.q]!.date <= date) s.close = s.quotes[s.q++]!.close;
      const held = Math.max(0, s.held);
      shares += held;
      if (s.close != null) value += held * s.close;
      if (held > 0 || events.length > eventsBefore) holdings.push({ symbol: s.symbol, shares: roundTo(held, 4), close: s.close });
    }
    points.push({ date, shares: roundTo(shares, 4), value: roundMoney(value), holdings, events });
  }
  const heldUnpriced = unpriced.some((sym) => roundTo(deltas.get(sym)!.reduce((a, d) => a + d.shares, 0), 4) > 0);
  const moves = series
    .filter((s) => roundTo(s.held, 4) > 0)
    .map((s) => ({ held: s.held, last: s.quotes[s.quotes.length - 1]!, prev: s.quotes[s.quotes.length - 2] }));
  const first = moves[0];
  const comparable = !heldUnpriced && moves.every((m) => m.prev && m.prev.date === first!.prev?.date && m.last.date === first!.last.date);
  const dayChange = first?.prev && comparable ? { amount: roundMoney(moves.reduce((a, m) => a + m.held * (m.last.close - m.prev!.close), 0)), since: first.prev.date } : null;
  return { points, unpriced: unpriced.sort(), dayChange };
}

// ------------------------------------------------------------------ ESPP table
export interface EsppStatus {
  qualified: boolean;
  /** Days until the qualifying date (0 once qualified). */
  daysLeft: number;
  label: string;
}

/** A purchase qualifies on and after its qualifying date (equity-core: compare with >=). */
export function esppStatus(qualifyingDate: ISODate, today: ISODate): EsppStatus {
  if (today >= qualifyingDate) return { qualified: true, daysLeft: 0, label: "Qualified" };
  const daysLeft = daysBetween(today, qualifyingDate);
  return { qualified: false, daysLeft, label: `Not yet (${daysLeft} ${daysLeft === 1 ? "day" : "days"})` };
}

export interface EsppRow {
  key: string;
  offering: EsppOffering;
  purchase: EsppPurchase;
  currentPrice: number | null;
  currentValue: number | null;
  /** currentValue - totalPaid; null when no price. */
  gain: number | null;
  /** Null under tax rules "none", which have no qualifying dispositions. */
  qualifyingDate: ISODate | null;
  status: EsppStatus | null;
  /** An expected purchase dated after the leave date: listed, but flagged and left out of upcoming events. */
  afterLeave: boolean;
}

/** Non-skipped purchases, newest purchase first. Expected ones after the leave date are kept and flagged. */
export function esppRows(offerings: readonly EsppOffering[], ctx: PricingCtx): EsppRow[] {
  const rows: EsppRow[] = [];
  for (const o of offerings) {
    const price = currentPriceFor(o.symbol, ctx);
    for (const p of o.purchases) {
      if (p.status === "skipped") continue;
      const afterLeave = p.status === "forecast" && isAfterLeave(p.purchaseDate, ctx.settings.leaveDate);
      const qd = ctx.settings.taxRules === "us" ? esppQualifyingDate(o.offeringDate, p.purchaseDate) : null;
      const currentValue = price == null ? null : roundMoney(p.shares * price);
      rows.push({
        key: `${o.id}:${p.id}`,
        offering: o,
        purchase: p,
        currentPrice: price,
        currentValue,
        gain: currentValue == null ? null : roundMoney(currentValue - p.totalPaid),
        qualifyingDate: qd,
        status: qd ? esppStatus(qd, ctx.today) : null,
        afterLeave,
      });
    }
  }
  return rows.sort((a, b) => compareStrings(b.purchase.purchaseDate, a.purchase.purchaseDate));
}

// ------------------------------------------------------------------ award form
export interface AwardFormRow {
  id: string;
  vestDate: string;
  shares: string;
}
export interface AwardForm {
  id: string | null;
  planId: string;
  /** Optional human-facing award number ("Award ID"). */
  awardNumber: string;
  symbol: string;
  grantDate: string;
  totalShares: string;
  notes: string;
  /** Info only: what the vest FMV is based on. */
  fmvBasis: string;
  /** The split in effect. A bucket left at the plan's percent, or blank, follows the plan. */
  withholding: WithholdingText;
  rows: AwardFormRow[];
}

/** What a new award or offering of a plan starts with. */
export interface PlanDefaults {
  symbol: string;
  discountPct: string;
  lookback: boolean;
}

/**
 * Defaults for a plan: its lookback default, its symbol (when not set, that of its latest award or offering) and the
 * discount of its latest offering (else 15%).
 */
export function planDefaults(planId: string, data: { awards: readonly Award[]; offerings: readonly EsppOffering[]; settings: Settings }): PlanDefaults {
  const plan = planOf({ planId }, data.settings);
  const newest = <T,>(items: readonly T[], date: (x: T) => ISODate): T | undefined => [...items].sort((a, b) => compareStrings(date(b), date(a)))[0];
  const own = <T extends { planId?: string }>(items: readonly T[]) => items.filter((x) => planOf(x, data.settings) === plan);
  const offerings = own(data.offerings);
  const last = newest(offerings, (o) => o.offeringDate);
  const symbols = [...own(data.awards).map((a) => ({ symbol: a.symbol, date: a.grantDate })), ...offerings.map((o) => ({ symbol: o.symbol, date: o.offeringDate }))];
  return { symbol: plan.symbol || (newest(symbols, (x) => x.date)?.symbol ?? ""), discountPct: last ? String(last.discountPct) : "15", lookback: plan.esppLookback };
}

/** A new record's form moved to another plan: fields still at the old plan's defaults take the new one's; edited ones stay. */
export function switchPlan<F extends { planId: string } & Partial<PlanDefaults>>(form: F, planId: string, defaults: (planId: string) => PlanDefaults): F {
  const from = defaults(form.planId);
  const to = defaults(planId);
  const next = { ...form, planId };
  for (const k of ["symbol", "discountPct", "lookback"] as const) if (k in form && form[k] === from[k]) Object.assign(next, { [k]: to[k] });
  return next;
}

export const emptyAwardForm = (symbol = "", withholding?: WithholdingSplit): AwardForm => ({ id: null, planId: DEFAULT_PLAN_ID, awardNumber: "", symbol, grantDate: "", totalShares: "", notes: "", fmvBasis: "", withholding: withholdingText(withholding), rows: [] });

export function awardToForm(a: Award, settings: Settings): AwardForm {
  return {
    id: a.id,
    planId: a.planId ?? DEFAULT_PLAN_ID,
    awardNumber: a.awardNumber ?? "",
    symbol: a.symbol,
    grantDate: a.grantDate,
    totalShares: String(a.totalShares),
    notes: a.notes,
    fmvBasis: a.fmvBasis ?? "",
    withholding: withholdingText(withholdingFor(a, settings)),
    rows: a.vests.map((v) => ({ id: v.id, vestDate: v.vestDate, shares: String(v.shares) })),
  };
}

export interface FormResult<T> {
  value?: T;
  errors: string[];
}

export function formToAward(form: AwardForm, existing: Award | null, ctx: PricingCtx, idGen: (p: string) => string = newId): FormResult<Award> {
  const errors: string[] = [];
  const symbol = form.symbol.trim().toUpperCase();
  if (!symbol) errors.push("Symbol is required.");
  if (!isIsoDate(form.grantDate)) errors.push("Grant date must be a valid date.");
  const total = parseNumber(form.totalShares);
  if (total == null || total <= 0) errors.push("Total shares must be a positive number.");
  const plan = planOf(form, ctx.settings);
  const w = parseWithholding(form.withholding, withholdingBuckets(ctx.settings), true, plan.withholding);
  errors.push(...w.errors);
  // Only what differs from the plan is kept, so the rest follows the plan's settings.
  const changed = Object.entries(w.value ?? {}).filter(([k, n]) => n !== plan.withholding[k as WithholdingKey]);
  const override: Partial<WithholdingSplit> | undefined = changed.length ? Object.fromEntries(changed) : undefined;
  const seen = new Set<string>();
  const prior = new Map((existing?.vests ?? []).map((v) => [v.id, v]));
  const vests: VestEvent[] = [];
  const effectiveElection = withholdingTotalPct(effectiveWithholding(plan.withholding, override));
  form.rows.forEach((row, i) => {
    const n = i + 1;
    const shares = parseNumber(row.shares);
    if (!isIsoDate(row.vestDate)) errors.push(`Vest ${n}: date must be a valid date.`);
    if (shares == null || shares <= 0) errors.push(`Vest ${n}: shares must be a positive number.`);
    if (seen.has(row.id)) errors.push(`Vest ${n}: duplicate id.`);
    seen.add(row.id);
    if (!isIsoDate(row.vestDate) || shares == null || shares <= 0) return;
    const old = prior.get(row.id);
    if (old && (old.status === "confirmed" || old.status === "skipped")) {
      vests.push({ ...old, vestDate: row.vestDate, shares });
      return;
    }
    const fmv = fmvFor(symbol || "?", row.vestDate, ctx).fmv ?? 0;
    const fresh = forecastVestEvent({ id: row.id, vestDate: row.vestDate, shares }, fmv, effectiveElection, plan.roundingRule);
    if (old?.snoozedUntil && old.vestDate === row.vestDate) fresh.snoozedUntil = old.snoozedUntil;
    vests.push(fresh);
  });
  if (errors.length) return { errors };
  const award: Award = {
    id: existing?.id ?? idGen(`award-${symbol.toLowerCase()}`),
    symbol,
    grantDate: form.grantDate,
    totalShares: total!,
    notes: form.notes.trim(),
    vests: scanVests(vests, ctx.today).sort((a, b) => compareStrings(a.vestDate, b.vestDate)),
  };
  if (form.planId !== DEFAULT_PLAN_ID) award.planId = form.planId;
  if (override) award.withholding = override;
  const number = form.awardNumber.trim();
  if (number) award.awardNumber = number;
  const basis = form.fmvBasis.trim();
  if (basis) award.fmvBasis = basis;
  return { value: award, errors };
}

/** Shares in the vest rows minus the award total (a warning, not an error). */
export function scheduleDifference(form: AwardForm): number | null {
  const total = parseNumber(form.totalShares);
  if (total == null) return null;
  const sum = form.rows.reduce((a, r) => a + (parseNumber(r.shares) ?? 0), 0);
  return roundTo(sum - total, 4);
}

// ------------------------------------------------------------------ ESPP form
export interface EsppPurchaseForm {
  id: string;
  purchaseDate: string;
  purchaseFmv: string;
  /** Blank means "compute from offering and discount". */
  price: string;
  shares: string;
  status: VestStatus;
}
export interface EsppForm {
  id: string | null;
  planId: string;
  symbol: string;
  offeringDate: string;
  offeringFmv: string;
  discountPct: string;
  lookback: boolean;
  purchases: EsppPurchaseForm[];
}

export const emptyEsppForm = (d: PlanDefaults): EsppForm => ({
  id: null,
  planId: DEFAULT_PLAN_ID,
  symbol: d.symbol,
  offeringDate: "",
  offeringFmv: "",
  discountPct: d.discountPct,
  lookback: d.lookback,
  purchases: [],
});

export function offeringToForm(o: EsppOffering): EsppForm {
  return {
    id: o.id,
    planId: o.planId ?? DEFAULT_PLAN_ID,
    symbol: o.symbol,
    offeringDate: o.offeringDate,
    offeringFmv: String(o.offeringFmv),
    discountPct: String(o.discountPct),
    lookback: o.lookback,
    purchases: o.purchases.map((p) => ({
      id: p.id,
      purchaseDate: p.purchaseDate,
      purchaseFmv: String(p.purchaseFmv),
      price: String(p.price),
      shares: String(p.shares),
      status: p.status,
    })),
  };
}

export interface ExpectedPurchaseOpts {
  /** Offering length in months. */
  lengthMonths: number;
  /** Months between purchases. */
  everyMonths: number;
  today: ISODate;
}

/**
 * Expected purchase rows for the rest of an offering: one every `everyMonths` after the offering date, up to
 * `lengthMonths`, skipping dates already in the form or before today. Shares and purchase FMV start from the
 * latest purchase already listed (blank when there is none) so the user can correct them.
 */
export function expectedPurchases(form: EsppForm, opts: ExpectedPurchaseOpts, idGen: (p: string) => string = newId): EsppPurchaseForm[] {
  const { lengthMonths, everyMonths, today } = opts;
  if (!isIsoDate(form.offeringDate) || !(everyMonths >= 1) || !(lengthMonths >= everyMonths)) return [];
  const have = new Set(form.purchases.map((r) => r.purchaseDate));
  const latest = form.purchases.filter((r) => isIsoDate(r.purchaseDate)).sort((a, b) => (a.purchaseDate < b.purchaseDate ? 1 : -1))[0];
  const out: EsppPurchaseForm[] = [];
  for (let m = everyMonths; m <= lengthMonths; m += everyMonths) {
    const date = addMonths(form.offeringDate, m);
    if (date < today || have.has(date)) continue;
    out.push({ id: idGen("purchase"), purchaseDate: date, purchaseFmv: latest?.purchaseFmv ?? "", price: "", shares: latest?.shares ?? "", status: "forecast" });
  }
  return out;
}

/** Computed price for a purchase row, or null when inputs are incomplete. */
export function computePurchasePrice(form: EsppForm, row: EsppPurchaseForm): number | null {
  const o = parseNumber(form.offeringFmv);
  const p = parseNumber(row.purchaseFmv);
  const d = parseNumber(form.discountPct);
  if (o == null || p == null || d == null) return null;
  return esppPurchasePrice({ offeringFmv: o, purchaseFmv: p, discountPct: d, lookback: form.lookback });
}

export function formToOffering(form: EsppForm, existing: EsppOffering | null, idGen: (p: string) => string = newId): FormResult<EsppOffering> {
  const errors: string[] = [];
  const symbol = form.symbol.trim().toUpperCase();
  if (!symbol) errors.push("Symbol is required.");
  if (!isIsoDate(form.offeringDate)) errors.push("Offering date must be a valid date.");
  const offeringFmv = parseNumber(form.offeringFmv);
  if (offeringFmv == null || offeringFmv < 0) errors.push("Subscription price must be zero or more.");
  const discount = parseNumber(form.discountPct);
  if (discount == null || discount < 0 || discount >= 100) errors.push("Discount must be from 0 to under 100.");
  const purchases: EsppPurchase[] = [];
  const seen = new Set<string>();
  // Fields the form does not edit (Wealthfolio links, not-tracked flag) carry over by purchase id.
  const prior = new Map((existing?.purchases ?? []).map((p) => [p.id, p]));
  form.purchases.forEach((row, i) => {
    const n = i + 1;
    const fmv = parseNumber(row.purchaseFmv);
    const shares = parseNumber(row.shares);
    if (!isIsoDate(row.purchaseDate)) errors.push(`Purchase ${n}: date must be a valid date.`);
    if (fmv == null || fmv < 0) errors.push(`Purchase ${n}: FMV must be zero or more.`);
    if (shares == null || shares <= 0) errors.push(`Purchase ${n}: shares must be a positive number.`);
    if (seen.has(row.id)) errors.push(`Purchase ${n}: duplicate id.`);
    seen.add(row.id);
    if (errors.length || !isIsoDate(row.purchaseDate) || fmv == null || shares == null || offeringFmv == null || discount == null) return;
    let price = parseNumber(row.price);
    if (price == null) price = esppPurchasePrice({ offeringFmv, purchaseFmv: fmv, discountPct: discount, lookback: form.lookback });
    if (price < 0) {
      errors.push(`Purchase ${n}: price must be zero or more.`);
      return;
    }
    purchases.push({
      ...prior.get(row.id),
      id: row.id,
      purchaseDate: row.purchaseDate,
      purchaseFmv: fmv,
      price,
      shares,
      totalPaid: roundMoney(shares * price),
      qualifyingDate: esppQualifyingDate(form.offeringDate, row.purchaseDate),
      status: row.status,
    });
  });
  if (errors.length) return { errors };
  purchases.sort((a, b) => compareStrings(a.purchaseDate, b.purchaseDate));
  return {
    errors,
    value: {
      id: existing?.id ?? idGen(`espp-${symbol.toLowerCase()}`),
      ...(form.planId !== DEFAULT_PLAN_ID ? { planId: form.planId } : {}),
      symbol,
      offeringDate: form.offeringDate,
      offeringFmv: offeringFmv!,
      discountPct: discount!,
      lookback: form.lookback,
      purchases,
    },
  };
}

// ------------------------------------------------------------------ import preview
export interface ImportPreview {
  ok: boolean;
  error?: string;
  awards: number;
  vests: number;
  offerings: number;
  purchases: number;
  sales: number;
  hasSettings: boolean;
  schemaVersion: number | null;
}

export function previewImport(text: string): ImportPreview {
  const blank: ImportPreview = { ok: false, awards: 0, vests: 0, offerings: 0, purchases: 0, sales: 0, hasSettings: false, schemaVersion: null };
  let b: unknown;
  try {
    b = JSON.parse(text);
  } catch {
    return { ...blank, error: "That is not valid JSON." };
  }
  const o = b as Record<string, unknown> | null;
  if (!o || typeof o !== "object" || o.format !== EXPORT_FORMAT) return { ...blank, error: `Not an equity export (format must be "${EXPORT_FORMAT}").` };
  if (!Array.isArray(o.awards) || !Array.isArray(o.offerings) || typeof o.sales !== "object" || o.sales === null) {
    return { ...blank, error: "The export is missing awards, offerings or sales." };
  }
  const awards = o.awards as Award[];
  const offerings = o.offerings as EsppOffering[];
  const sales = Object.values(o.sales as Record<string, unknown[]>).reduce((a, l) => a + (Array.isArray(l) ? l.length : 0), 0);
  return {
    ok: true,
    awards: awards.length,
    vests: awards.reduce((a, x) => a + (Array.isArray(x?.vests) ? x.vests.length : 0), 0),
    offerings: offerings.length,
    purchases: offerings.reduce((a, x) => a + (Array.isArray(x?.purchases) ? x.purchases.length : 0), 0),
    sales,
    hasSettings: o.settings != null,
    schemaVersion: typeof o.schemaVersion === "number" ? o.schemaVersion : null,
  };
}

// ------------------------------------------------------------------ errors
/** User-facing text. The host only says "The operation could not be completed.", so be specific for known cases. */
export function describeError(e: unknown): string {
  if (e instanceof ValueTooLargeError) {
    return `Too large to save: ${e.key} would be ${e.bytes.toLocaleString("en-US")} bytes but the limit is ${e.maxBytes.toLocaleString("en-US")}. Remove some data or split it up.`;
  }
  if (e instanceof EquityStorageError) return `${e.message} (${e.code})`;
  if (e instanceof Error) return e.message;
  return String(e);
}

// ------------------------------------------------------------------ settings form
export interface ManualPriceRow {
  symbol: string;
  price: string;
  currency: string;
}

/** How Settings refers to a plan by position. */
export const planTag = (i: number): string => (i === 0 ? "Default plan" : `Plan ${i + 1}`);

export interface PlanRow {
  id: string;
  name: string;
  symbol: string;
  accountId: string | null;
  withholding: WithholdingText;
  rounding: RoundingRule;
  taxMethod: EquityPlan["rsuTaxMethod"];
  lookback: boolean;
}

/** A plan as the Settings dialog edits it. */
export const planToRow = (p: EquityPlan): PlanRow => ({
  id: p.id,
  name: p.name,
  symbol: p.symbol,
  accountId: p.accountId,
  withholding: withholdingText(p.withholding),
  rounding: p.roundingRule,
  taxMethod: p.rsuTaxMethod,
  lookback: p.esppLookback,
});

/** A new plan: named by its position, its withholding and ESPP defaults copied from the first plan. */
export const newPlanRow = (plans: readonly PlanRow[]): PlanRow => ({ ...plans[0]!, id: newId("plan"), name: `Plan ${plans.length + 1}`, symbol: "", accountId: null });

/** The Settings dialog's fields as typed. */
export interface SettingsForm {
  leave: string;
  taxRules: TaxRules;
  labels: Record<WithholdingBucket, string>;
  manual: readonly ManualPriceRow[];
  /** The first plan stays first. */
  plans: readonly PlanRow[];
  rsuWindow: string;
  esppWindow: string;
}

/** Validates the Settings form into the next Settings (other fields kept from `base`). */
export function formToSettings(f: SettingsForm, base: Settings): FormResult<Settings> {
  const errors: string[] = [];
  if (f.leave && !isIsoDate(f.leave)) errors.push("Exclude after must be a valid date.");
  const names = new Set<string>();
  const buckets = withholdingBuckets({ taxRules: f.taxRules, withholdingLabels: f.labels });
  const planWithholding = f.plans.map((p, i) => {
    const name = p.name.trim();
    if (!name) errors.push(`${planTag(i)} needs a name.`);
    else if (names.has(name.toLowerCase())) errors.push(`Two plans are named ${name}.`);
    names.add(name.toLowerCase());
    const wh = parseWithholding(p.withholding, buckets, false);
    errors.push(...wh.errors.map((e) => (f.plans.length > 1 ? `${name || planTag(i)}: ${e}` : e)));
    return wh.value;
  });
  const manualPrices: Record<string, number> = {};
  const manualCurrencies: Record<string, string> = {};
  for (const r of f.manual) {
    if (!r.symbol.trim() && !r.price.trim()) continue;
    const price = parseNumber(r.price);
    const currency = r.currency.trim() ? validCurrency(r.currency) : null;
    if (!r.symbol.trim() || price == null || price < 0) errors.push(`Manual price for "${r.symbol || "(blank)"}" needs a symbol and a price of zero or more.`);
    else if (r.currency.trim() && !currency) errors.push(`Manual price for ${normSymbol(r.symbol)}: currency must be a three-letter code such as USD or EUR.`);
    else {
      manualPrices[normSymbol(r.symbol)] = price;
      if (currency) manualCurrencies[normSymbol(r.symbol)] = currency;
    }
  }
  const withholdingLabels = Object.fromEntries(WITHHOLDING_BUCKETS.filter(({ bucket }) => f.labels[bucket].trim()).map(({ bucket }) => [bucket, f.labels[bucket].trim()]));
  const rw = parseNumber(f.rsuWindow);
  const ew = parseNumber(f.esppWindow);
  for (const [label, n] of [["RSU", rw], ["ESPP", ew]] as const) if (n == null || n < 0 || n > 60 || !Number.isInteger(n)) errors.push(`${label} match window must be a whole number of days from 0 to 60.`);
  if (errors.length) return { errors };
  return {
    errors,
    value: {
      ...base,
      leaveDate: f.leave || null,
      taxRules: f.taxRules,
      withholdingLabels,
      manualPrices,
      manualCurrencies,
      plans: f.plans.map((p, i) => ({
        id: p.id,
        name: p.name.trim(),
        symbol: normSymbol(p.symbol),
        accountId: p.accountId,
        withholding: planWithholding[i]!,
        roundingRule: p.rounding,
        rsuTaxMethod: p.taxMethod,
        esppLookback: p.lookback,
      })),
      linkWindowRsuDays: rw!,
      linkWindowEsppDays: ew!,
    },
  };
}

// ------------------------------------------------------------------ record a vest or purchase
/** The record-vest form's fields as typed. */
export interface RecordVestForm {
  shares: string;
  fmv: string;
  withheld: string;
  /** Sell-to-cover sale price; blank uses the FMV. Only read under the sell-to-cover tax method. */
  coverPrice: string;
  withholding: WithholdingText;
}

/**
 * The vest as recorded from the form, under its plan's tax method: a vest recorded the other way is
 * converted (its sell-to-cover sale kept or dropped). Clears any snooze.
 */
export function recordVest(vest: VestEvent, f: RecordVestForm, settings: Settings, taxMethod: EquityPlan["rsuTaxMethod"]): FormResult<VestEvent> {
  const s = parseNumber(f.shares);
  const fmv = parseNumber(f.fmv);
  const w = parseNumber(f.withheld);
  const errors: string[] = [];
  if (s == null || s < 0) errors.push("Actual shares must be zero or more.");
  if (fmv == null || fmv <= 0) errors.push("FMV must be more than zero.");
  if (w == null || w < 0) errors.push("Withheld shares must be zero or more.");
  if (s != null && w != null && w > s) errors.push("Withheld shares cannot exceed actual shares.");
  const cover = taxMethod === "sell-to-cover";
  const cp = cover && f.coverPrice.trim() ? parseNumber(f.coverPrice) : null;
  if (cover && f.coverPrice.trim() && (cp == null || cp <= 0)) errors.push("Sale price must be more than zero, or empty to use the FMV.");
  const wh = parseWithholding(f.withholding, withholdingBuckets(settings), false);
  errors.push(...wh.errors);
  if (errors.length) return { errors };
  const confirmed = confirmVest(vest, { shares: s!, fmv: fmv!, sharesWithheld: w! });
  delete confirmed.snoozedUntil;
  confirmed.withholding = wh.value!;
  if (cover) confirmed.sellToCover = { ...(cp != null ? { price: cp } : {}), ...(vest.sellToCover?.activityId ? { activityId: vest.sellToCover.activityId } : {}) };
  else delete confirmed.sellToCover;
  return { value: confirmed, errors };
}

/** The offering's price per share for a purchase at `purchaseFmv`; null without a positive FMV. */
export const paidPrice = (o: EsppOffering, purchaseFmv: number | null): number | null =>
  purchaseFmv != null && purchaseFmv > 0 ? esppPurchasePrice({ offeringFmv: o.offeringFmv, purchaseFmv, discountPct: o.discountPct, lookback: o.lookback }) : null;

/** The expected purchase as recorded from the form. A blank price uses the offering's computed price. */
export function recordPurchase(o: EsppOffering, purchase: EsppPurchase, f: { shares: string; fmv: string; price: string }): FormResult<EsppPurchase> {
  const s = parseNumber(f.shares);
  const fmv = parseNumber(f.fmv);
  const pr = f.price.trim() ? parseNumber(f.price) : paidPrice(o, fmv);
  const errors: string[] = [];
  if (s == null || s <= 0) errors.push("Shares must be more than zero.");
  if (fmv == null || fmv <= 0) errors.push("Purchase FMV must be more than zero.");
  if (pr == null || pr <= 0) errors.push("Price paid must be more than zero.");
  if (errors.length) return { errors };
  return { value: { ...purchase, shares: s!, purchaseFmv: fmv!, price: pr!, totalPaid: roundMoney(s! * pr!), status: "confirmed" }, errors };
}
