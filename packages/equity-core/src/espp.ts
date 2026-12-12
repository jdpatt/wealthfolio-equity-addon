import { addDays, addYears, isMoreThanYearsAfter, type ISODate } from "./dates.js";
import { roundMoney, roundPrice, type EsppOffering, type EsppPurchase, type TaxRules } from "./model.js";

/** (1 - discount) x lower(offering, purchase) with lookback, else x purchase FMV only. */
export function esppPurchasePrice(args: {
  offeringFmv: number;
  purchaseFmv: number;
  discountPct: number;
  lookback: boolean;
}): number {
  const base = args.lookback ? Math.min(args.offeringFmv, args.purchaseFmv) : args.purchaseFmv;
  return roundPrice((1 - args.discountPct / 100) * base);
}

/**
 * First day a sale is a qualifying disposition: the sale must be MORE than 2 years after the offering
 * and MORE than 1 year after purchase, so this is max(offering+2y, purchase+1y) + 1 day. Compare with `>=`.
 */
export function esppQualifyingDate(offeringDate: ISODate, purchaseDate: ISODate): ISODate {
  const a = addYears(offeringDate, 2);
  const b = addYears(purchaseDate, 1);
  return addDays(a > b ? a : b, 1);
}

export interface EsppLot {
  offeringDate: ISODate;
  offeringFmv: number;
  discountPct: number;
  purchaseDate: ISODate;
  purchaseFmv: number;
  price: number; // paid per share
  shares: number;
}

/** The income-split inputs of `shares` (default: all) of a purchase in an offering. */
export function esppLotOf(o: EsppOffering, p: EsppPurchase, shares = p.shares): EsppLot {
  return {
    offeringDate: o.offeringDate,
    offeringFmv: o.offeringFmv,
    discountPct: o.discountPct,
    purchaseDate: p.purchaseDate,
    purchaseFmv: p.purchaseFmv,
    price: p.price,
    shares,
  };
}

export interface EsppIncomeSplit {
  qualifying: boolean;
  ordinaryIncome: number;
  capitalGain: number; // may be negative (loss)
  totalGain: number; // (sell - price) x shares == ordinary + capital
  /** "none" under tax rules "none", which have no holding periods. */
  holdingPeriod: "short" | "long" | "none";
}

/**
 * Splits the gain of selling `lot` at `sellPrice` on `sellDate`. Under tax rules "none" there are no
 * qualifying dispositions or holding periods: ordinary = the purchase discount (purchaseFmv - price) x shares.
 * Under "us":
 *  disqualifying: ordinary = (purchaseFmv - price) x shares; capital = (sell - purchaseFmv) x shares.
 *  qualifying (sellDate >= qualifying date): ordinary = max(0, min(gain, discountPct x offeringFmv x shares));
 *    capital = gain - ordinary.  `gain` = (sell - price) x shares.
 * Holding period is long when sellDate is more than 1 year after purchase.
 */
export function esppIncomeSplit(lot: EsppLot, sellDate: ISODate, sellPrice: number, rules: TaxRules = "us"): EsppIncomeSplit {
  const us = rules === "us";
  const qualifying = us && sellDate >= esppQualifyingDate(lot.offeringDate, lot.purchaseDate);
  const totalGain = (sellPrice - lot.price) * lot.shares;
  let ordinary: number;
  if (qualifying) {
    const discountCap = (lot.discountPct / 100) * lot.offeringFmv * lot.shares;
    ordinary = Math.max(0, Math.min(totalGain, discountCap));
  } else {
    ordinary = (lot.purchaseFmv - lot.price) * lot.shares;
  }
  return {
    qualifying,
    ordinaryIncome: roundMoney(ordinary),
    capitalGain: roundMoney(totalGain - ordinary),
    totalGain: roundMoney(totalGain),
    holdingPeriod: !us ? "none" : isMoreThanYearsAfter(lot.purchaseDate, sellDate, 1) ? "long" : "short",
  };
}
