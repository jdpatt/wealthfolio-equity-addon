import { describe, expect, it } from "vitest";
import { TAX_SNAPSHOT_KIND, TAX_SNAPSHOT_VERSION, buildTaxSnapshot, closeOnOrBefore, confirmVest, skipVest, type Award } from "../src/index.js";
import { AWARDS, OFFERINGS, QUOTES, SALES, SETTINGS, TODAY } from "./fixture.js";

const CURRENT = 55;
const priceOn = (_symbol: string, date: string): number | null => (date <= TODAY ? (closeOnOrBefore(QUOTES, date)?.close ?? null) : CURRENT);

/** Fixture with v1 recorded (withholding split recorded), v3 skipped; v2 left unrecorded although past. */
function awards(): Award[] {
  const [g1, g2] = JSON.parse(JSON.stringify(AWARDS)) as [Award, Award];
  g1.vests[0] = { ...confirmVest(g1.vests[0]!, { shares: 100, fmv: 40, sharesWithheld: 30 }), withholding: { incomeTaxPct: 22, regionalTaxPct: 5, socialPct: 3 } };
  g2.withholding = { regionalTaxPct: 4 };
  g2.vests[0] = skipVest(g2.vests[0]!);
  return [g1, g2];
}

describe("buildTaxSnapshot", () => {
  const snap = buildTaxSnapshot({ offerings: OFFERINGS, sales: SALES, awards: awards(), settings: SETTINGS, year: 2026, today: TODAY, priceOn, currencyOf: () => "USD" });

  it("is versioned and dated", () => {
    expect(snap).toMatchObject({ kind: TAX_SNAPSHOT_KIND, version: 2, asOf: TODAY, year: 2026 });
    expect(TAX_SNAPSHOT_VERSION).toBe(2);
  });

  it("names the tax rules and withholding buckets, and gives each item its currency", () => {
    expect(snap).toMatchObject({ taxRules: "us", withholdingLabels: { incomeTax: "Federal", regionalTax: "State", social: "Other" } });
    const eur = buildTaxSnapshot({
      offerings: OFFERINGS,
      sales: SALES,
      awards: awards(),
      settings: { ...SETTINGS, taxRules: "none", withholdingLabels: { incomeTax: "Lohnsteuer" } },
      year: 2026,
      today: TODAY,
      priceOn,
      currencyOf: () => "EUR",
    });
    expect(eur).toMatchObject({ taxRules: "none", withholdingLabels: { incomeTax: "Lohnsteuer", regionalTax: "Regional", social: "Social" } });
    expect(new Set([...eur.vests, ...eur.esppSales].map((x) => x.currency))).toEqual(new Set(["EUR"]));
    // Rules "none": no qualifying sales or holding periods; income is the purchase discount.
    expect(eur.esppSales.length).toBeGreaterThan(0);
    for (const [i, e] of eur.esppSales.entries()) {
      expect(e).toMatchObject({ qualifying: false, holdingPeriod: "none" });
      expect(e.ordinaryIncome + e.capitalGain).toBeCloseTo(snap.esppSales[i]!.ordinaryIncome + snap.esppSales[i]!.capitalGain, 2);
    }
  });

  it("lists the year's vests by date, without skipped ones or other years", () => {
    expect(snap.vests.map((v) => [v.id, v.status])).toEqual([
      ["acme-g1:v1", "actual"],
      ["acme-g1:v2", "unconfirmed"],
      ["acme-g1:v4", "forecast"],
      ["acme-g2:v5", "forecast"],
    ]);
  });

  it("gives recorded income and withholding by bucket from the vest's recorded split", () => {
    expect(snap.vests[0]).toEqual({
      id: "acme-g1:v1",
      symbol: "ACME",
      currency: "USD",
      date: "2026-02-15",
      status: "actual",
      shares: 100,
      fmv: 40,
      income: 4000,
      withholdingPct: { incomeTaxPct: 22, regionalTaxPct: 5, socialPct: 3 },
      withheld: { incomeTax: 880, regionalTax: 200, social: 120 },
    });
  });

  it("estimates unrecorded vests: past at the close on or before, future at the current price", () => {
    expect(snap.vests[1]).toMatchObject({ fmv: 52, income: 5200, withheld: null });
    expect(snap.vests[2]).toMatchObject({ fmv: CURRENT, income: 5500, withheld: null });
  });

  it("uses the award's split in effect for vests not recorded yet", () => {
    expect(snap.vests[1]!.withholdingPct).toEqual({ incomeTaxPct: 22, regionalTaxPct: 0, socialPct: 0 });
    expect(snap.vests[3]!.withholdingPct).toEqual({ incomeTaxPct: 22, regionalTaxPct: 4, socialPct: 0 });
  });

  it("leaves out unrecorded vests after the leave date and counts them", () => {
    const next = buildTaxSnapshot({ offerings: OFFERINGS, sales: SALES, awards: awards(), settings: SETTINGS, year: 2027, today: TODAY, priceOn, currencyOf: () => "USD" });
    expect(next.vests).toEqual([]);
    expect(next.excludedAfterLeave).toBe(1);
    expect(snap.excludedAfterLeave).toBe(0);
  });

  it("keeps income null when no price is known", () => {
    const s = buildTaxSnapshot({ offerings: OFFERINGS, sales: SALES, awards: awards(), settings: SETTINGS, year: 2026, today: TODAY, priceOn: () => null, currencyOf: () => "USD" });
    expect(s.vests.find((v) => v.status === "forecast")).toMatchObject({ fmv: null, income: null });
    expect(s.vests[0]!.income).toBe(4000);
  });

  it("does not change its input", () => {
    const input = awards();
    const before = JSON.parse(JSON.stringify(input)) as Award[];
    buildTaxSnapshot({ offerings: OFFERINGS, sales: SALES, awards: input, settings: SETTINGS, year: 2026, today: TODAY, priceOn, currencyOf: () => "USD" });
    expect(input).toEqual(before);
  });

  it("lists the year's ESPP sales with the ordinary income each recognizes", () => {
    expect(snap.esppSales.map((e) => [e.id, e.date, e.qualifying, e.ordinaryIncome, e.capitalGain])).toEqual([
      ["espp:s4", "2026-03-10", false, 762.5, 150], // (45 - 29.75) x 50 ordinary; (48 - 45) x 50 gain
      ["espp:s5", "2026-04-01", false, 216, -320], // (36 - 30.6) x 40 ordinary; (28 - 36) x 40 loss
      ["espp:s3", "2026-04-10", true, 300, 3000], // qualifying: 15% x 20 x 100 ordinary; rest gain
    ]);
    expect(snap.esppSales[0]).toMatchObject({ symbol: "ACME", shares: 50, salePrice: 48, purchaseDate: "2025-12-31", holdingPeriod: "short" });
    expect(snap.esppUnmatched).toBe(0);
  });

  it("leaves out ESPP moves, pre-tracking sales and other years, and counts sales with no purchase", () => {
    const sales = [
      ...SALES,
      { id: "m1", sourceType: "espp" as const, sourceId: "p1", sellDate: "2026-05-01", shares: 1, sellPrice: 0, kind: "moved" as const },
      { id: "b1", sourceType: "espp" as const, sourceId: "p1", sellDate: "2026-05-01", shares: 1, sellPrice: 0, beforeTracking: true as const },
      { id: "y1", sourceType: "espp" as const, sourceId: "p1", sellDate: "2025-05-01", shares: 1, sellPrice: 50 },
      { id: "u1", sourceType: "espp" as const, sourceId: "nope", sellDate: "2026-05-01", shares: 1, sellPrice: 50 },
    ];
    const s = buildTaxSnapshot({ offerings: OFFERINGS, sales, awards: awards(), settings: SETTINGS, year: 2026, today: TODAY, priceOn, currencyOf: () => "USD" });
    expect(s.esppSales.map((e) => e.id)).toEqual(["espp:s4", "espp:s5", "espp:s3"]);
    expect(s.esppUnmatched).toBe(1);
  });
});
