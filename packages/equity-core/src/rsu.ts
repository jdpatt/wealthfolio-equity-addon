import { isMoreThanYearsAfter, type ISODate } from "./dates.js";
import {
  roundMoney,
  roundShares,
  type RoundingRule,
  type SaleEvent,
  type TaxEvent,
  type TaxRates,
  type VestEvent,
  type WithholdingSplit,
} from "./model.js";

export interface RsuForecast {
  value: number; // gross shares x fmv
  sharesWithheld: number;
  netShares: number; // shares - sharesWithheld (exact)
  netCash: number; // netShares x fmv
  withheldValue: number; // sharesWithheld x fmv
}

/** Withheld = round(shares x election%) per rule, clamped to [0, shares]. */
export function forecastVest(shares: number, fmv: number, electionPct: number, rule: RoundingRule): RsuForecast {
  const election = Math.min(100, Math.max(0, electionPct));
  const sharesWithheld = Math.min(shares, Math.max(0, roundShares((shares * election) / 100, rule)));
  const netShares = shares - sharesWithheld;
  return {
    value: roundMoney(shares * fmv),
    sharesWithheld,
    netShares,
    netCash: roundMoney(netShares * fmv),
    withheldValue: roundMoney(sharesWithheld * fmv),
  };
}

/** Builds a forecast VestEvent (status "forecast", no actuals). */
export function forecastVestEvent(
  base: { id: string; vestDate: ISODate; shares: number },
  fmv: number,
  electionPct: number,
  rule: RoundingRule,
): VestEvent {
  const f = forecastVest(base.shares, fmv, electionPct, rule);
  return {
    id: base.id,
    vestDate: base.vestDate,
    shares: base.shares,
    status: "forecast",
    estFmv: fmv,
    estSharesWithheld: f.sharesWithheld,
    estNetShares: f.netShares,
    activityIds: [],
  };
}

/** Best-known FMV at vest: actual if confirmed, else estimate. */
export const vestFmv = (v: VestEvent): number => v.actualFmv ?? v.estFmv;
/** Best-known gross shares: actual if confirmed, else scheduled. */
export const vestShares = (v: VestEvent): number => v.actualShares ?? v.shares;
/** Gross income value of a vest. */
export const vestValue = (v: VestEvent): number => roundMoney(vestShares(v) * vestFmv(v));
export const vestSharesWithheld = (v: VestEvent): number => v.actualSharesWithheld ?? v.estSharesWithheld;

// ------------------------------------------------------------- rate stack
export interface TaxStackContext {
  /** Wages already paid this calendar year before this vest (for SS base / additional Medicare). */
  ytdWages?: number;
  /** Supplemental wages already paid this year (for the federal high-rate threshold). */
  ytdSupplementalWages?: number;
}

export interface TaxStack {
  federal: number;
  socialSecurity: number;
  medicare: number;
  additionalMedicare: number;
  state: number;
  total: number;
}

/** Rough estimated tax on `income` of vest value. Not a tax engine. Pct fields are percents. */
export function estimateTaxStack(income: number, rates: TaxRates, ctx: TaxStackContext = {}): TaxStack {
  const ytdWages = ctx.ytdWages ?? 0;
  const ytdSupp = ctx.ytdSupplementalWages ?? 0;
  const inc = Math.max(0, income);

  const lowPart = Math.max(0, Math.min(inc, rates.federalHighThreshold - ytdSupp));
  const highPart = inc - lowPart;
  const federal = (lowPart * rates.federalSupplementalPct + highPart * rates.federalHighPct) / 100;

  const ssPart = Math.max(0, Math.min(inc, rates.socialSecurityWageBase - ytdWages));
  const socialSecurity = (ssPart * rates.socialSecurityPct) / 100;

  const medicare = (inc * rates.medicarePct) / 100;
  const addlPart = Math.max(0, ytdWages + inc - Math.max(ytdWages, rates.additionalMedicareThreshold));
  const additionalMedicare = (addlPart * rates.additionalMedicarePct) / 100;

  const state = (inc * rates.statePct) / 100;
  const total = federal + socialSecurity + medicare + additionalMedicare + state;
  return {
    federal: roundMoney(federal),
    socialSecurity: roundMoney(socialSecurity),
    medicare: roundMoney(medicare),
    additionalMedicare: roundMoney(additionalMedicare),
    state: roundMoney(state),
    total: roundMoney(total),
  };
}

export interface WithholdingCheck {
  estimatedTax: number;
  withheldValue: number;
  /** max(0, estimatedTax - withheldValue). */
  shortfall: number;
  underWithheld: boolean;
  /** Election percent that would just cover the estimate (0 when value is 0). */
  requiredElectionPct: number;
  stack: TaxStack;
}

export function withholdingShortfall(
  args: { value: number; withheldValue: number },
  rates: TaxRates,
  ctx: TaxStackContext = {},
): WithholdingCheck {
  const stack = estimateTaxStack(args.value, rates, ctx);
  const shortfall = roundMoney(Math.max(0, stack.total - args.withheldValue));
  return {
    estimatedTax: stack.total,
    withheldValue: args.withheldValue,
    shortfall,
    underWithheld: shortfall > 0,
    requiredElectionPct: args.value > 0 ? roundMoney((stack.total / args.value) * 100) : 0,
    stack,
  };
}

// ------------------------------------------------------------- realized gain
/** (sellPrice - FMV at vest) x shares. A loss is derived, never an input. */
export function rsuRealizedGain(sale: Pick<SaleEvent, "shares" | "sellPrice">, fmvAtVest: number): number {
  return roundMoney((sale.sellPrice - fmvAtVest) * sale.shares);
}

/** Long only when the sale is more than 1 year after the vest date (acquisition). */
export const rsuHoldingPeriod = (vestDate: ISODate, sellDate: ISODate): "short" | "long" =>
  isMoreThanYearsAfter(vestDate, sellDate, 1) ? "long" : "short";

export interface RealizedResult {
  perSale: { saleId: string; gain: number; holdingPeriod: "short" | "long" }[];
  total: number;
  /** RSU sales whose sourceId had no known FMV (skipped). */
  missing: string[];
}

export function rsuRealizedForSales(
  sales: readonly SaleEvent[],
  vestById: Readonly<Record<string, { fmv: number; vestDate: ISODate }>>,
): RealizedResult {
  const perSale: RealizedResult["perSale"] = [];
  const missing: string[] = [];
  for (const s of sales) {
    if (s.sourceType !== "rsu" || s.beforeTracking || s.kind === "moved") continue; // no sale price: not a realized gain
    const vest = vestById[s.sourceId];
    if (vest === undefined) {
      missing.push(s.id);
      continue;
    }
    perSale.push({ saleId: s.id, gain: rsuRealizedGain(s, vest.fmv), holdingPeriod: rsuHoldingPeriod(vest.vestDate, s.sellDate) });
  }
  return { perSale, total: roundMoney(perSale.reduce((a, p) => a + p.gain, 0)), missing };
}

/** Tax withheld by bucket on `value` of vest income: value x each bucket's percent, to the cent. */
export function withholdingAmounts(value: number, split: WithholdingSplit): NonNullable<TaxEvent["withheldSplit"]> {
  return {
    incomeTax: roundMoney((value * split.incomeTaxPct) / 100),
    regionalTax: roundMoney((value * split.regionalTaxPct) / 100),
    social: roundMoney((value * split.socialPct) / 100),
  };
}

// ------------------------------------------------------------- tax interface events
/**
 * RSU vest as ordinary income; `withheld` is the value of shares withheld, `withheldSplit` the tax by bucket
 * from the vest's recorded split, else `split` (the award's split in effect).
 */
export function rsuVestTaxEvent(v: VestEvent, split: WithholdingSplit): TaxEvent {
  return {
    type: "rsu-vest",
    date: v.vestDate,
    ordinaryIncome: vestValue(v),
    capitalGain: 0,
    holdingPeriod: "none",
    withheld: roundMoney(vestSharesWithheld(v) * vestFmv(v)),
    withheldSplit: withholdingAmounts(vestValue(v), v.withholding ?? split),
  };
}

/** RSU sale: pure capital gain vs vest FMV; holding period derived from the vest date. */
export function rsuSaleTaxEvent(sale: SaleEvent, fmvAtVest: number, vestDate: ISODate): TaxEvent {
  return {
    type: "rsu-sale",
    date: sale.sellDate,
    ordinaryIncome: 0,
    capitalGain: rsuRealizedGain(sale, fmvAtVest),
    holdingPeriod: rsuHoldingPeriod(vestDate, sale.sellDate),
    withheld: 0,
  };
}
