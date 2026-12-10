/**
 * Tax snapshot: the RSU vests and ESPP sales of one calendar year, as a versioned JSON hand-off to a tax tool.
 * Actual vests carry recorded income and withholding; vests not yet recorded carry the share count, a price
 * estimate and the withholding election, so the tax side can value them with its own quote if it prefers.
 * ESPP sales carry the ordinary income the sale recognizes (US rules: the discount, or the disqualifying
 * amount; rules "none": the purchase discount).
 * Read-only: building it changes nothing, and forecast values never reach Wealthfolio records.
 */
import type { ISODate } from "./dates.js";
import { filterByLeaveDate } from "./leaveDate.js";
import { esppIncomeSplit } from "./espp.js";
import {
  effectiveWithholding,
  roundMoney,
  withholdingLabel,
  type Award,
  type EsppOffering,
  type SaleEvent,
  type Settings,
  type TaxRules,
  type WithholdingBucket,
  type WithholdingSplit,
} from "./model.js";
import { rsuVestTaxEvent, vestFmv, vestShares } from "./rsu.js";

export const TAX_SNAPSHOT_KIND = "equity-tax-snapshot";
/**
 * Bump on a breaking change to the shape; additive fields keep the version.
 * 2 (0.8.0): withholding buckets renamed (federal, state, other -> incomeTax, regionalTax, social); added
 * taxRules, withholdingLabels and a currency on each vest and sale; holdingPeriod may be "none".
 */
export const TAX_SNAPSHOT_VERSION = 2;

/** actual: recorded (confirmed). unconfirmed: vest date passed, not recorded yet. forecast: still to come. */
export type TaxSnapshotVestStatus = "actual" | "unconfirmed" | "forecast";

export interface TaxSnapshotVest {
  /** Stable across snapshots: `<award id>:<vest id>`. */
  id: string;
  symbol: string;
  /** ISO 4217 currency of fmv, income and withheld; null when unknown. */
  currency: string | null;
  date: ISODate;
  status: TaxSnapshotVestStatus;
  /** Gross shares vesting (before withholding). */
  shares: number;
  /** Actual: FMV at vest. Otherwise the estimate used (close the trading day before a past date, else the current price); null when no price is known. */
  fmv: number | null;
  /** Ordinary income: shares x fmv; null when fmv is null. */
  income: number | null;
  /** Withholding split, in percents: recorded with the vest when it has one, else the award's split in effect. */
  withholdingPct: WithholdingSplit;
  /** Actual only: tax withheld by bucket, in money. Null for vests not recorded yet. */
  withheld: { incomeTax: number; regionalTax: number; social: number } | null;
}

/** An ESPP share sale in the year, from the sales mapped to a purchase. */
export interface TaxSnapshotEsppSale {
  /** Stable across snapshots: `espp:<sale id>`. */
  id: string;
  symbol: string;
  /** ISO 4217 currency of the prices and amounts; null when unknown. */
  currency: string | null;
  /** Sale date: the year the ordinary income is taxed. */
  date: ISODate;
  shares: number;
  salePrice: number;
  purchaseDate: ISODate;
  /** Always false under tax rules "none". */
  qualifying: boolean;
  /** Ordinary (compensation) income recognized by the sale. */
  ordinaryIncome: number;
  capitalGain: number;
  /** "none" under tax rules "none". */
  holdingPeriod: "short" | "long" | "none";
}

export interface TaxSnapshot {
  kind: typeof TAX_SNAPSHOT_KIND;
  version: typeof TAX_SNAPSHOT_VERSION;
  /** Day the snapshot was built; estimates are as of this day. */
  asOf: ISODate;
  year: number;
  /** Rules the ESPP income split and holding periods follow. */
  taxRules: TaxRules;
  /** Names of the withholding buckets, as shown in the addon. */
  withholdingLabels: Record<WithholdingBucket, string>;
  /** Sorted by date, then id. Skipped vests are left out. */
  vests: TaxSnapshotVest[];
  /** Vests not recorded yet that are dated after the leave date, left out. */
  excludedAfterLeave: number;
  /** Sorted by date, then id. Moves (transfers out) and shares sold before tracking are left out. Added in version 1; absent from older snapshots. */
  esppSales: TaxSnapshotEsppSale[];
  /** ESPP sales in the year whose purchase is not found, left out. */
  esppUnmatched: number;
}

const byDateThenId = (a: { date: string; id: string }, b: { date: string; id: string }) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

export function buildTaxSnapshot(args: {
  awards: readonly Award[];
  offerings: readonly EsppOffering[];
  sales: readonly SaleEvent[];
  settings: Settings;
  year: number;
  today: ISODate;
  /** Estimated FMV for a symbol on a date (history for past dates, current price for future ones), or null. */
  priceOn: (symbol: string, date: ISODate) => number | null;
  /** ISO 4217 currency of a symbol's prices, or null when unknown. */
  currencyOf: (symbol: string) => string | null;
}): TaxSnapshot {
  const { awards, offerings, sales, settings, year, today, priceOn, currencyOf } = args;
  const prefix = `${year}-`;
  const recorded: TaxSnapshotVest[] = [];
  const pending: TaxSnapshotVest[] = [];
  for (const award of awards) {
    const split = effectiveWithholding(settings.withholding, award.withholding);
    for (const v of award.vests) {
      if (v.status === "skipped" || !v.vestDate.startsWith(prefix)) continue;
      const id = `${award.id}:${v.id}`;
      if (v.status === "confirmed") {
        const ev = rsuVestTaxEvent(v, split);
        recorded.push({
          id,
          symbol: award.symbol,
          currency: currencyOf(award.symbol),
          date: v.vestDate,
          status: "actual",
          shares: vestShares(v),
          fmv: vestFmv(v),
          income: ev.ordinaryIncome,
          withholdingPct: v.withholding ?? split,
          withheld: ev.withheldSplit ?? null,
        });
        continue;
      }
      const fmv = priceOn(award.symbol, v.vestDate);
      pending.push({
        id,
        symbol: award.symbol,
        currency: currencyOf(award.symbol),
        date: v.vestDate,
        status: v.vestDate <= today ? "unconfirmed" : "forecast",
        shares: v.shares,
        fmv,
        income: fmv == null ? null : roundMoney(v.shares * fmv),
        withholdingPct: split,
        withheld: null,
      });
    }
  }
  const { included, excludedCount } = filterByLeaveDate(pending, (r) => r.date, settings.leaveDate);
  const vests = [...recorded, ...included].sort(byDateThenId);
  const { esppSales, unmatched } = esppSalesIn(offerings, sales, prefix, settings.taxRules, currencyOf);
  const withholdingLabels = {
    incomeTax: withholdingLabel(settings, "incomeTax"),
    regionalTax: withholdingLabel(settings, "regionalTax"),
    social: withholdingLabel(settings, "social"),
  };
  return {
    kind: TAX_SNAPSHOT_KIND,
    version: TAX_SNAPSHOT_VERSION,
    asOf: today,
    year,
    taxRules: settings.taxRules,
    withholdingLabels,
    vests,
    excludedAfterLeave: excludedCount,
    esppSales,
    esppUnmatched: unmatched,
  };
}

function esppSalesIn(
  offerings: readonly EsppOffering[],
  sales: readonly SaleEvent[],
  prefix: string,
  rules: TaxRules,
  currencyOf: (symbol: string) => string | null,
): { esppSales: TaxSnapshotEsppSale[]; unmatched: number } {
  const purchases = new Map(offerings.flatMap((o) => o.purchases.map((p) => [p.id, { o, p }] as const)));
  const esppSales: TaxSnapshotEsppSale[] = [];
  let unmatched = 0;
  for (const s of sales) {
    if (s.sourceType !== "espp" || s.kind === "moved" || s.beforeTracking || !s.sellDate.startsWith(prefix)) continue;
    const found = purchases.get(s.sourceId);
    if (!found) {
      unmatched++;
      continue;
    }
    const { o, p } = found;
    const split = esppIncomeSplit(
      { offeringDate: o.offeringDate, offeringFmv: o.offeringFmv, discountPct: o.discountPct, purchaseDate: p.purchaseDate, purchaseFmv: p.purchaseFmv, price: p.price, shares: s.shares },
      s.sellDate,
      s.sellPrice,
      rules,
    );
    esppSales.push({
      id: `espp:${s.id}`,
      symbol: o.symbol,
      currency: currencyOf(o.symbol),
      date: s.sellDate,
      shares: s.shares,
      salePrice: s.sellPrice,
      purchaseDate: p.purchaseDate,
      qualifying: split.qualifying,
      ordinaryIncome: split.ordinaryIncome,
      capitalGain: split.capitalGain,
      holdingPeriod: split.holdingPeriod,
    });
  }
  return { esppSales: esppSales.sort(byDateThenId), unmatched };
}
