import { describe, expect, it } from "vitest";
import {
  activityPlan,
  applySplit,
  deliveryGroups,
  heldByLot,
  lotsFromData,
  mapSales,
  normalizeActivity,
  sameSplit,
  scaleLotNote,
  splitFactor,
  toActivityBasis,
  type AccountActivity,
  type Award,
  type EsppOffering,
  type SaleEvent,
  type StockSplit,
  type VestEvent,
} from "../src/index.js";

// SYNTHETIC data (fictional issuer "ACME").
const v = (id: string, vestDate: string, status: VestEvent["status"], extra: Partial<VestEvent> = {}): VestEvent => ({
  id,
  vestDate,
  shares: 100,
  status,
  estFmv: 50,
  estSharesWithheld: 30,
  estNetShares: 70,
  activityIds: [],
  ...(status === "confirmed" ? { actualShares: 100, actualFmv: 50, actualSharesWithheld: 30 } : {}),
  ...extra,
});
const AWARDS: Award[] = [
  { id: "g", symbol: "ACME", grantDate: "2025-01-01", totalShares: 300, notes: "", vests: [v("a1", "2025-03-15", "confirmed"), v("a2", "2025-09-15", "confirmed", { estFmv: 25, actualFmv: 25, shares: 200, actualShares: 200, actualSharesWithheld: 60 }), v("a3", "2026-03-15", "forecast")] },
];
const OFFERINGS: EsppOffering[] = [
  { id: "o", symbol: "ACME", offeringDate: "2025-01-01", offeringFmv: 40, discountPct: 15, lookback: true, purchases: [{ id: "p1", purchaseDate: "2025-06-30", purchaseFmv: 44, price: 34, shares: 10, totalPaid: 340, qualifyingDate: "2027-01-02", status: "confirmed" }] },
];
const SALES: SaleEvent[] = [
  { id: "s1", sourceType: "rsu", sourceId: "a1", sellDate: "2025-05-01", shares: 20, sellPrice: 60, activityId: "sell-1" },
  { id: "s2", sourceType: "rsu", sourceId: "a1", sellDate: "2025-10-01", shares: 40, sellPrice: 31, activityId: "sell-2" },
];
const SPLIT: StockSplit = { symbol: "ACME", date: "2025-08-01", ratio: 2, future: true };
const act = (id: string, type: string, date: string, quantity: number, unitPrice: number, comment?: string): AccountActivity => ({ id, type, symbol: "ACME", date, quantity, unitPrice, comment });

describe("stock splits", () => {
  it("splitFactor multiplies the ratios of later splits of the symbol", () => {
    const splits: StockSplit[] = [SPLIT, { symbol: "ACME", date: "2026-01-01", ratio: 3 }, { symbol: "OTHER", date: "2026-01-01", ratio: 10 }];
    expect([splitFactor(splits, "ACME", "2025-01-01"), splitFactor(splits, "ACME", "2025-08-01"), splitFactor(splits, "ACME", "2026-06-01")]).toEqual([6, 3, 1]);
    expect(splitFactor([{ ...SPLIT, undone: true }], "ACME", "2025-01-01")).toBe(1);
  });

  it("applySplit restates what is before the date and unvested after it, keeps value, and undoes", () => {
    const out = applySplit({ awards: AWARDS, offerings: OFFERINGS, sales: SALES }, SPLIT);
    const [a1, a2, a3] = out.awards[0]!.vests;
    expect([a1!.actualShares, a1!.actualSharesWithheld, a1!.actualFmv]).toEqual([200, 60, 25]);
    expect(a2).toEqual(AWARDS[0]!.vests[1]); // recorded after the split: already post-split
    expect([a3!.shares, a3!.estFmv]).toEqual([200, 25]); // unvested, entered before the split
    expect(out.awards[0]!.totalShares).toBe(600);
    expect(out.offerings[0]!.purchases[0]).toMatchObject({ shares: 20, price: 17, purchaseFmv: 22, totalPaid: 340 });
    expect(out.offerings[0]!.offeringFmv).toBe(20);
    expect(out.sales).toEqual([{ ...SALES[0]!, shares: 40, sellPrice: 30 }]); // only the sale before the date
    // Held stays consistent: 140 net of a1 in today's shares, less 40 sold before and 40 after.
    const stored = [out.sales[0]!, SALES[1]!];
    expect(heldByLot(lotsFromData(out.awards, out.offerings), stored).get("rsu:a1")).toBe(60);
    const back = applySplit({ ...out, sales: stored }, { ...SPLIT, ratio: 1 / 2 });
    expect(back.awards).toEqual(AWARDS);
    expect(back.offerings).toEqual(OFFERINGS);
    expect(back.sales).toEqual([SALES[0]]);
  });

  it("without future, unvested vests after the date are left as entered", () => {
    const out = applySplit({ awards: AWARDS, offerings: OFFERINGS, sales: [] }, { ...SPLIT, future: false });
    expect(out.awards[0]!.vests[2]).toEqual(AWARDS[0]!.vests[2]);
    expect(out.awards[0]!.totalShares).toBe(300);
  });

  it("Wealthfolio activities are read in today's shares, lot notes included, and written back in their own", () => {
    const splits = [SPLIT];
    const sell = normalizeActivity(act("x", "SELL", "2025-05-01", 20, 60, "lot:RSU:2025-03-15=20"), splits);
    expect([sell.quantity, sell.unitPrice, sell.noteScale]).toEqual([40, 30, 2]);
    expect(normalizeActivity(act("y", "SELL", "2025-10-01", 5, 30), splits).quantity).toBe(5);
    const restated = applySplit({ awards: AWARDS, offerings: [], sales: [] }, SPLIT);
    const lots = lotsFromData(restated.awards, []);
    expect(mapSales(lots, [], [sell]).linked.map((s) => [s.sourceId, s.shares, s.sellPrice])).toEqual([["a1", 40, 30]]);
    const plan = activityPlan(deliveryGroups(lots.filter((l) => l.key === "rsu:a1")));
    expect(toActivityBasis(plan[0]!, splits)).toMatchObject({ quantity: 70, unitPrice: 50 });
    expect(scaleLotNote("Sold lot:RSU:2025-03-15=40", 0.5)).toBe("Sold lot:RSU:2025-03-15=20");
  });
});

describe("sameSplit", () => {
  const base = { symbol: "ACME", date: "2026-06-01", ratio: 2 };
  it("matches a Wealthfolio split by its activity, whatever the fields", () => {
    expect(sameSplit({ ...base, activityId: "x" }, { ...base, ratio: 3, activityId: "x" })).toBe(true);
    expect(sameSplit({ ...base, activityId: "x" }, { ...base, activityId: "y" })).toBe(false);
  });
  it("matches an addon split by symbol, date and ratio, never one from Wealthfolio", () => {
    expect(sameSplit(base, { ...base, undone: true })).toBe(true);
    expect(sameSplit(base, { ...base, ratio: 3 })).toBe(false);
    expect(sameSplit(base, { ...base, activityId: "x" })).toBe(false);
    expect(sameSplit({ ...base, activityId: "x" }, base)).toBe(false);
  });
});
