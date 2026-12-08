/**
 * SYNTHETIC fixture (fictional issuer "ACME"; all numbers invented). Matches scope section 10:
 * 2 awards, 6 vests (3 past / 3 future vs TODAY), 4 ESPP purchases (qualifying, disqualifying,
 * underwater, future), a leave-date case, and sales including an RSU loss.
 */
import {
  DEFAULT_SETTINGS,
  forecastVestEvent,
  type Award,
  type EsppOffering,
  type Quote,
  type SaleEvent,
  type Settings,
} from "../src/index.js";

export const TODAY = "2026-06-15"; // injected, never Date.now()

/** Deliberately UNSORTED. 2026-02-15 and 2026-03-01 are weekends -> closest earlier close is used. */
export const QUOTES: Quote[] = [
  { date: "2026-06-12", close: 55 },
  { date: "2026-02-13", close: 40 },
  { date: "2026-05-14", close: 52 },
  { date: "2026-02-27", close: 43 },
  { date: "2026-01-02", close: 38 },
];

export const SETTINGS: Settings = { ...DEFAULT_SETTINGS, withholding: { incomeTaxPct: 22, regionalTaxPct: 0, socialPct: 0 }, leaveDate: "2026-09-30" };

const v = (id: string, vestDate: string, shares: number, fmv: number) =>
  forecastVestEvent({ id, vestDate, shares }, fmv, 22, "nearest");

export const AWARDS: Award[] = [
  {
    id: "acme-g1",
    symbol: "ACME",
    grantDate: "2023-02-01",
    totalShares: 300,
    notes: "synthetic",
    vests: [
      v("v1", "2026-02-15", 100, 40), // past, FMV = 02-13 close
      v("v2", "2026-05-15", 100, 52), // past, FMV = 05-14 close
      v("v4", "2026-08-15", 100, 55), // future, flat price
    ],
  },
  {
    id: "acme-g2",
    symbol: "ACME",
    grantDate: "2024-03-01",
    totalShares: 240,
    notes: "synthetic",
    vests: [
      v("v3", "2026-03-01", 80, 43), // past, FMV = 02-27 close
      v("v5", "2026-09-01", 80, 55), // future, on/before leave date
      v("v6", "2027-03-01", 80, 55), // future, AFTER leave date 2026-09-30
    ],
  },
];

export const OFFERINGS: EsppOffering[] = [
  {
    id: "o1",
    symbol: "ACME",
    offeringDate: "2024-01-01",
    offeringFmv: 20,
    discountPct: 15,
    lookback: true,
    purchases: [
      // price = 0.85 x min(20,30) = 17.00 ; qualifying = later(2026-01-01, 2025-06-30)+1d = 2026-01-02
      { id: "p1", purchaseDate: "2024-06-30", purchaseFmv: 30, price: 17, shares: 100, totalPaid: 1700, qualifyingDate: "2026-01-02", status: "confirmed" },
    ],
  },
  {
    id: "o2",
    symbol: "ACME",
    offeringDate: "2025-07-01",
    offeringFmv: 35,
    discountPct: 15,
    lookback: true,
    purchases: [
      // price = 0.85 x min(35,45) = 29.75 ; qualifying = later(2027-07-01, 2026-12-31)+1d = 2027-07-02
      { id: "p2", purchaseDate: "2025-12-31", purchaseFmv: 45, price: 29.75, shares: 50, totalPaid: 1487.5, qualifyingDate: "2027-07-02", status: "confirmed" },
    ],
  },
  {
    id: "o3",
    symbol: "ACME",
    offeringDate: "2025-01-01",
    offeringFmv: 40,
    discountPct: 15,
    lookback: false,
    purchases: [
      // no lookback: price = 0.85 x 36 = 30.60 ; sold at 28 -> underwater. qualifying = later(2027-01-01, 2026-06-30)+1d = 2027-01-02
      { id: "p3", purchaseDate: "2025-06-30", purchaseFmv: 36, price: 30.6, shares: 40, totalPaid: 1224, qualifyingDate: "2027-01-02", status: "confirmed" },
      // future purchase (after the leave date 2026-09-30): price = 0.85 x 55 = 46.75
      { id: "p4", purchaseDate: "2026-12-31", purchaseFmv: 55, price: 46.75, shares: 30, totalPaid: 1402.5, qualifyingDate: "2028-01-01", status: "forecast" },
    ],
  },
];

export const SALES: SaleEvent[] = [
  { id: "s1", sourceType: "rsu", sourceId: "v1", sellDate: "2026-04-20", shares: 40, sellPrice: 52 }, // gain (52-40)*40 = 480
  { id: "s2", sourceType: "rsu", sourceId: "v2", sellDate: "2026-06-01", shares: 30, sellPrice: 47 }, // LOSS (47-52)*30 = -150
  { id: "s3", sourceType: "espp", sourceId: "p1", sellDate: "2026-04-10", shares: 100, sellPrice: 50 },
  { id: "s4", sourceType: "espp", sourceId: "p2", sellDate: "2026-03-10", shares: 50, sellPrice: 48 },
  { id: "s5", sourceType: "espp", sourceId: "p3", sellDate: "2026-04-01", shares: 40, sellPrice: 28 },
];

export const allVests = () => AWARDS.flatMap((a) => a.vests);
