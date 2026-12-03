/**
 * View-model helpers. Pure functions (no host, no React). All money/share math is delegated to
 * equity-core; this file only assembles rows, schedules, forms and series from it.
 */
import {
  addDays,
  EquityStorageError,
  EXPORT_FORMAT,
  esppPurchasePrice,
  esppQualifyingDate,
  filterByLeaveDate,
  filterPurchasesByLeaveDate,
  filterVestsByLeaveDate,
  fmvForDate,
  forecastVest,
  forecastVestEvent,
  isIsoDate,
  roundMoney,
  roundTo,
  scanVests,
  ValueTooLargeError,
  vestFmv,
  vestShares,
  vestSharesWithheld,
  type Award,
  type EsppLot,
  type EsppOffering,
  type EsppPurchase,
  type FmvResult,
  type ISODate,
  type PriceAdjust,
  type Settings,
  type VestEvent,
  type VestStatus,
} from "equity-core";
import { manualFor, priceFor, type PriceMap } from "./prices";

export const ADDON_ID = "equity-comp";
export const ROUTE_PATH = `/addons/${ADDON_ID}`;
export const SNOOZE_DAYS = 7;

// ------------------------------------------------------------------ dates
const pad = (n: number) => String(n).padStart(2, "0");

/** Today in the user's local time zone as YYYY-MM-DD. */
export function localToday(d: Date = new Date()): ISODate {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** Adds whole months to an ISO date, clamping to the end of a shorter month (Jan 31 + 1 = Feb 28/29). */
export function addMonths(date: ISODate, n: number): ISODate {
  if (!isIsoDate(date)) throw new RangeError(`Invalid ISO date: ${String(date)}`);
  const y = Number(date.slice(0, 4));
  const m = Number(date.slice(5, 7)) - 1;
  const d = Number(date.slice(8, 10));
  const total = y * 12 + m + n;
  const ny = Math.floor(total / 12);
  const nm = ((total % 12) + 12) % 12;
  const last = new Date(Date.UTC(ny, nm + 1, 0)).getUTCDate();
  return `${String(ny).padStart(4, "0")}-${pad(nm + 1)}-${pad(Math.min(d, last))}`;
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

// ------------------------------------------------------------------ pricing context
export interface PricingCtx {
  today: ISODate;
  prices: PriceMap;
  settings: Settings;
}

export const adjustOf = (s: Settings): PriceAdjust => ({
  priceMode: s.priceMode,
  priceGrowthPctPerYear: s.priceGrowthPctPerYear,
  priceHaircutPct: s.priceHaircutPct,
});

export function fmvFor(symbol: string, date: ISODate, ctx: PricingCtx): FmvResult {
  const sp = priceFor(ctx.prices, symbol);
  return fmvForDate({
    date,
    today: ctx.today,
    quotes: sp?.quotes ?? [],
    manualPrice: manualFor(ctx.settings.manualPrices, symbol),
    adjust: adjustOf(ctx.settings),
  });
}

/** Current price per symbol, or null (quote, cache or manual, as resolved by the price adapter). */
export function currentPriceFor(symbol: string, ctx: PricingCtx): number | null {
  const sp = priceFor(ctx.prices, symbol);
  if (sp?.current.price != null) return sp.current.price;
  return manualFor(ctx.settings.manualPrices, symbol);
}

export const electionFor = (award: Award, s: Settings): number => award.withholdElectionPct ?? s.withholdElectionPct;

// ------------------------------------------------------------------ vest rows
export interface VestRow {
  award: Award;
  vest: VestEvent;
  fmv: number | null;
  fmvSource: FmvResult["source"] | "actual";
  shares: number;
  value: number | null;
  withheld: number;
  withheldValue: number | null;
  netShares: number;
  netCash: number | null;
  afterLeave: boolean;
}

export function vestRow(award: Award, vest: VestEvent, ctx: PricingCtx): VestRow {
  const afterLeave = ctx.settings.leaveDate != null && vest.vestDate > ctx.settings.leaveDate;
  if (vest.status === "confirmed") {
    const fmv = vestFmv(vest);
    const shares = vestShares(vest);
    const withheld = vestSharesWithheld(vest);
    return {
      award,
      vest,
      fmv,
      fmvSource: "actual",
      shares,
      value: roundMoney(shares * fmv),
      withheld,
      withheldValue: roundMoney(withheld * fmv),
      netShares: shares - withheld,
      netCash: roundMoney((shares - withheld) * fmv),
      afterLeave,
    };
  }
  const f = fmvFor(award.symbol, vest.vestDate, ctx);
  const fc = forecastVest(vest.shares, f.fmv ?? 0, electionFor(award, ctx.settings), ctx.settings.roundingRule);
  return {
    award,
    vest,
    fmv: f.fmv,
    fmvSource: f.source,
    shares: vest.shares,
    value: f.fmv == null ? null : fc.value,
    withheld: fc.sharesWithheld,
    withheldValue: f.fmv == null ? null : fc.withheldValue,
    netShares: fc.netShares,
    netCash: f.fmv == null ? null : fc.netCash,
    afterLeave,
  };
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
  return out.sort((a, b) => (a.vest.vestDate < b.vest.vestDate ? -1 : a.vest.vestDate > b.vest.vestDate ? 1 : 0));
}

export function snoozedCount(awards: readonly Award[], today: ISODate): number {
  let n = 0;
  for (const a of awards) for (const v of a.vests) if (v.status === "awaiting-confirmation" && isSnoozed(v, today)) n++;
  return n;
}

export const snoozeVest = (v: VestEvent, today: ISODate): VestEvent => ({ ...v, snoozedUntil: addDays(today, SNOOZE_DAYS) });

export const sidebarLabel = (n: number): string => (n > 0 ? `Equity (${n})` : "Equity");
export const toastMessage = (n: number): string => (n === 1 ? "1 equity vest needs your input" : `${n} equity vests need your input`);

// ------------------------------------------------------------------ overview
export interface Totals {
  count: number;
  gross: number;
  withheldShares: number;
  netShares: number;
  netCash: number;
}

export interface UpcomingView {
  rows: VestRow[];
  windowEnd: ISODate;
  totals: Totals;
  excludedCount: number;
}

export function upcoming(awards: readonly Award[], ctx: PricingCtx, months = 12): UpcomingView {
  const rows: VestRow[] = [];
  for (const award of awards) {
    for (const vest of award.vests) if (vest.status === "forecast" && vest.vestDate >= ctx.today) rows.push(vestRow(award, vest, ctx));
  }
  rows.sort((a, b) => (a.vest.vestDate < b.vest.vestDate ? -1 : a.vest.vestDate > b.vest.vestDate ? 1 : a.award.id < b.award.id ? -1 : 1));
  const windowEnd = addMonths(ctx.today, months);
  const inWindow = rows.filter((r) => r.vest.vestDate <= windowEnd);
  const { included, excludedCount } = filterByLeaveDate(inWindow, (r) => r.vest.vestDate, ctx.settings.leaveDate);
  const totals: Totals = { count: included.length, gross: 0, withheldShares: 0, netShares: 0, netCash: 0 };
  for (const r of included) {
    totals.gross += r.value ?? 0;
    totals.withheldShares += r.withheld;
    totals.netShares += r.netShares;
    totals.netCash += r.netCash ?? 0;
  }
  totals.gross = roundMoney(totals.gross);
  totals.netCash = roundMoney(totals.netCash);
  return { rows, windowEnd, totals, excludedCount };
}

// ------------------------------------------------------------------ what-if series
export interface YearRow {
  year: number;
  rsuCount: number;
  rsuGross: number;
  rsuNetShares: number;
  rsuNetCash: number;
  esppCount: number;
  esppShares: number;
  esppIncome: number; // (fmv - price) x shares at the purchase date; a rough ordinary-income proxy
  esppCost: number;
  totalIncome: number;
}

export interface SeriesView {
  years: YearRow[];
  excludedCount: number;
  totalIncome: number;
  /** RSU net cash plus ESPP income, a rough "value you keep" figure used for the goal gap. */
  totalNetValue: number;
}

export function yearlySeries(awards: readonly Award[], offerings: readonly EsppOffering[], ctx: PricingCtx): SeriesView {
  const byYear = new Map<number, YearRow>();
  const rowFor = (year: number): YearRow => {
    let r = byYear.get(year);
    if (!r) {
      r = { year, rsuCount: 0, rsuGross: 0, rsuNetShares: 0, rsuNetCash: 0, esppCount: 0, esppShares: 0, esppIncome: 0, esppCost: 0, totalIncome: 0 };
      byYear.set(year, r);
    }
    return r;
  };
  let excludedCount = 0;
  const leave = ctx.settings.leaveDate;

  for (const award of awards) {
    const future = award.vests.filter((v) => v.status === "forecast" && v.vestDate >= ctx.today);
    const f = filterVestsByLeaveDate(future, leave);
    excludedCount += f.excludedCount;
    for (const v of f.included) {
      const r = vestRow(award, v, ctx);
      const y = rowFor(Number(v.vestDate.slice(0, 4)));
      y.rsuCount++;
      y.rsuGross += r.value ?? 0;
      y.rsuNetShares += r.netShares;
      y.rsuNetCash += r.netCash ?? 0;
    }
  }
  for (const o of offerings) {
    const future = o.purchases.filter((p) => p.status === "forecast" && p.purchaseDate >= ctx.today);
    const f = filterPurchasesByLeaveDate(future, leave);
    excludedCount += f.excludedCount;
    for (const p of f.included) {
      const fmv = fmvFor(o.symbol, p.purchaseDate, ctx).fmv;
      const y = rowFor(Number(p.purchaseDate.slice(0, 4)));
      y.esppCount++;
      y.esppShares += p.shares;
      y.esppCost += p.totalPaid;
      y.esppIncome += fmv == null ? 0 : Math.max(0, (fmv - p.price) * p.shares);
    }
  }
  const years = [...byYear.values()].sort((a, b) => a.year - b.year);
  let totalIncome = 0;
  let totalNetValue = 0;
  for (const y of years) {
    y.rsuGross = roundMoney(y.rsuGross);
    y.rsuNetCash = roundMoney(y.rsuNetCash);
    y.esppIncome = roundMoney(y.esppIncome);
    y.esppCost = roundMoney(y.esppCost);
    y.totalIncome = roundMoney(y.rsuGross + y.esppIncome);
    totalIncome += y.totalIncome;
    totalNetValue += y.rsuNetCash + y.esppIncome;
  }
  return { years, excludedCount, totalIncome: roundMoney(totalIncome), totalNetValue: roundMoney(totalNetValue) };
}

export interface GoalLite {
  id: string;
  title: string;
  targetAmount: number | null;
  currentValue: number | null;
  currency: string | null;
  targetDate: string | null;
}

/** target - current, floored at zero; null when either side is unknown. */
export function goalGap(goal: Pick<GoalLite, "targetAmount" | "currentValue">): number | null {
  if (goal.targetAmount == null || goal.currentValue == null) return null;
  return roundMoney(Math.max(0, goal.targetAmount - goal.currentValue));
}

// ------------------------------------------------------------------ award form
export interface AwardFormRow {
  id: string;
  vestDate: string;
  shares: string;
}
export interface AwardForm {
  id: string | null;
  symbol: string;
  grantDate: string;
  totalShares: string;
  notes: string;
  /** Blank means "use the global election". */
  election: string;
  rows: AwardFormRow[];
}

export const emptyAwardForm = (): AwardForm => ({ id: null, symbol: "", grantDate: "", totalShares: "", notes: "", election: "", rows: [] });

export function awardToForm(a: Award): AwardForm {
  return {
    id: a.id,
    symbol: a.symbol,
    grantDate: a.grantDate,
    totalShares: String(a.totalShares),
    notes: a.notes,
    election: numText(a.withholdElectionPct),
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
  let election: number | undefined;
  if (form.election.trim() !== "") {
    const e = parseNumber(form.election);
    if (e == null || e < 0 || e > 100) errors.push("Election override must be between 0 and 100.");
    else election = e;
  }
  const seen = new Set<string>();
  const prior = new Map((existing?.vests ?? []).map((v) => [v.id, v]));
  const vests: VestEvent[] = [];
  const effectiveElection = election ?? ctx.settings.withholdElectionPct;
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
    const fresh = forecastVestEvent({ id: row.id, vestDate: row.vestDate, shares }, fmv, effectiveElection, ctx.settings.roundingRule);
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
    vests: scanVests(vests, ctx.today).sort((a, b) => (a.vestDate < b.vestDate ? -1 : a.vestDate > b.vestDate ? 1 : 0)),
  };
  if (election !== undefined) award.withholdElectionPct = election;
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
  symbol: string;
  offeringDate: string;
  offeringFmv: string;
  discountPct: string;
  lookback: boolean;
  purchases: EsppPurchaseForm[];
}

export const emptyEsppForm = (lookback = true): EsppForm => ({
  id: null,
  symbol: "",
  offeringDate: "",
  offeringFmv: "",
  discountPct: "15",
  lookback,
  purchases: [],
});

export function offeringToForm(o: EsppOffering): EsppForm {
  return {
    id: o.id,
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
  if (offeringFmv == null || offeringFmv < 0) errors.push("Offering FMV must be zero or more.");
  const discount = parseNumber(form.discountPct);
  if (discount == null || discount < 0 || discount >= 100) errors.push("Discount must be from 0 to under 100.");
  const purchases: EsppPurchase[] = [];
  const seen = new Set<string>();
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
  purchases.sort((a, b) => (a.purchaseDate < b.purchaseDate ? -1 : a.purchaseDate > b.purchaseDate ? 1 : 0));
  return {
    errors,
    value: {
      id: existing?.id ?? idGen(`espp-${symbol.toLowerCase()}`),
      symbol,
      offeringDate: form.offeringDate,
      offeringFmv: offeringFmv!,
      discountPct: discount!,
      lookback: form.lookback,
      purchases,
    },
  };
}

export function lotFor(o: EsppOffering, p: EsppPurchase): EsppLot {
  return {
    offeringDate: o.offeringDate,
    offeringFmv: o.offeringFmv,
    discountPct: o.discountPct,
    purchaseDate: p.purchaseDate,
    purchaseFmv: p.purchaseFmv,
    price: p.price,
    shares: p.shares,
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
