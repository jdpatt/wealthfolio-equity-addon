import { addDays, addYears, isMoreThanYearsAfter, type ISODate } from "./dates.js";
import { roundMoney, roundPrice, type EsppRates, type TaxEvent, type TaxRules } from "./model.js";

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

export function esppSaleTaxEvent(lot: EsppLot, sellDate: ISODate, sellPrice: number, withheld = 0): TaxEvent {
  const s = esppIncomeSplit(lot, sellDate, sellPrice);
  return {
    type: s.qualifying ? "espp-sale-qualifying" : "espp-sale-disqualifying",
    date: sellDate,
    ordinaryIncome: s.ordinaryIncome,
    capitalGain: s.capitalGain,
    holdingPeriod: s.holdingPeriod,
    withheld,
  };
}

export interface Scenario {
  date: ISODate;
  price: number;
  qualifying: boolean;
  ordinaryIncome: number;
  capitalGain: number;
  tax: number;
  afterTaxProceeds: number; // shares x price - tax (purchase cost is sunk and excluded)
}

export interface SellNowVsWait {
  sellNow: Scenario;
  wait: Scenario;
  /** wait.afterTaxProceeds - sellNow.afterTaxProceeds. */
  delta: number;
  /** Price at the qualifying date at which waiting equals selling now; null if already qualifying. */
  breakEvenPrice: number | null;
  alreadyQualifying: boolean;
}

function scenario(lot: EsppLot, date: ISODate, price: number, rates: EsppRates): Scenario {
  const s = esppIncomeSplit(lot, date, price);
  const capRate = s.holdingPeriod === "long" ? rates.longTermCapGainPct : rates.shortTermCapGainPct;
  // Unrounded for the arithmetic; rounded only on output.
  const ordinary = s.qualifying ? rawQualifying(lot, price).ordinary : (lot.purchaseFmv - lot.price) * lot.shares;
  const capital = (price - lot.price) * lot.shares - ordinary;
  const tax = (ordinary * rates.ordinaryPct + capital * capRate) / 100;
  return {
    date,
    price,
    qualifying: s.qualifying,
    ordinaryIncome: roundMoney(ordinary),
    capitalGain: roundMoney(capital),
    tax: roundMoney(tax),
    afterTaxProceeds: roundMoney(lot.shares * price - tax),
  };
}

function rawQualifying(lot: EsppLot, price: number): { ordinary: number } {
  const gain = (price - lot.price) * lot.shares;
  return { ordinary: Math.max(0, Math.min(gain, (lot.discountPct / 100) * lot.offeringFmv * lot.shares)) };
}

function afterTaxAt(lot: EsppLot, date: ISODate, price: number, rates: EsppRates): number {
  const ordinary = date >= esppQualifyingDate(lot.offeringDate, lot.purchaseDate)
    ? rawQualifying(lot, price).ordinary
    : (lot.purchaseFmv - lot.price) * lot.shares;
  const capRate = isMoreThanYearsAfter(lot.purchaseDate, date, 1) ? rates.longTermCapGainPct : rates.shortTermCapGainPct;
  const capital = (price - lot.price) * lot.shares - ordinary;
  return lot.shares * price - (ordinary * rates.ordinaryPct + capital * capRate) / 100;
}

/**
 * Compares selling today at `currentPrice` with selling on the qualifying date at
 * `assumedPriceAtQualifying`, using flat configured rates. Pure; no withholding or AMT.
 */
export function sellNowVsWait(args: {
  lot: EsppLot;
  today: ISODate;
  currentPrice: number;
  assumedPriceAtQualifying: number;
  rates: EsppRates;
}): SellNowVsWait {
  const { lot, today, currentPrice, assumedPriceAtQualifying, rates } = args;
  const qd = esppQualifyingDate(lot.offeringDate, lot.purchaseDate);
  const sellNow = scenario(lot, today, currentPrice, rates);

  if (today >= qd) {
    return { sellNow, wait: sellNow, delta: 0, breakEvenPrice: null, alreadyQualifying: true };
  }
  const wait = scenario(lot, qd, assumedPriceAtQualifying, rates);
  const target = afterTaxAt(lot, today, currentPrice, rates);

  // afterTaxAt(qd, P) is strictly increasing in P when rates < 100%; bisect.
  let lo = 0;
  let hi = Math.max(1, currentPrice, assumedPriceAtQualifying, lot.price);
  while (afterTaxAt(lot, qd, hi, rates) < target && hi < 1e12) hi *= 2;
  let breakEven: number;
  if (afterTaxAt(lot, qd, 0, rates) >= target) breakEven = 0;
  else {
    for (let i = 0; i < 200; i++) {
      const mid = (lo + hi) / 2;
      if (afterTaxAt(lot, qd, mid, rates) < target) lo = mid;
      else hi = mid;
    }
    breakEven = (lo + hi) / 2;
  }
  return {
    sellNow,
    wait,
    delta: roundMoney(wait.afterTaxProceeds - sellNow.afterTaxProceeds),
    breakEvenPrice: roundPrice(breakEven),
    alreadyQualifying: false,
  };
}
