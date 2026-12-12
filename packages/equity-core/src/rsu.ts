import type { ISODate } from "./dates.js";
import {
  roundMoney,
  roundShares,
  WITHHOLDING_BUCKETS,
  type RoundingRule,
  type SaleEvent,
  type TaxEvent,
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

// ------------------------------------------------------------- realized gain
/** (sellPrice - FMV at vest) x shares. A loss is derived, never an input. */
export function rsuRealizedGain(sale: Pick<SaleEvent, "shares" | "sellPrice">, fmvAtVest: number): number {
  return roundMoney((sale.sellPrice - fmvAtVest) * sale.shares);
}

/** Tax withheld by bucket on `value` of vest income: value x each bucket's percent, to the cent. */
export function withholdingAmounts(value: number, split: WithholdingSplit): NonNullable<TaxEvent["withheldSplit"]> {
  return Object.fromEntries(WITHHOLDING_BUCKETS.map(({ bucket, key }) => [bucket, roundMoney((value * split[key]) / 100)])) as NonNullable<TaxEvent["withheldSplit"]>;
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

