import { describe, expect, it } from "vitest";
import fc from "fast-check";
import {
  addDays,
  addYears,
  closeOnOrBefore,
  confirmVest,
  esppIncomeSplit,
  esppLotOf,
  esppPurchasePrice,
  esppQualifyingDate,
  filterByLeaveDate,
  fmvForDate,
  forecastVest,
  latestQuote,
  resolveCurrentPrice,
  roundMoney,
  roundShares,
  isMoreThanYearsAfter,
  rsuRealizedGain,
  rsuVestTaxEvent,
  scanVests,
  sortQuotes,
  type EsppLot,
  type VestEvent,
} from "../src/index.js";
import { AWARDS, OFFERINGS, QUOTES, SETTINGS, TODAY, allVests } from "./fixture.js";

const purchase = (id: string) => {
  for (const o of OFFERINGS) for (const p of o.purchases) if (p.id === id) return { o, p, lot: esppLotOf(o, p) };
  throw new Error(id);
};

describe("rounding + dates", () => {
  it("rounds half away from zero despite float noise", () => {
    expect(roundMoney(1.005)).toBe(1.01);
    expect(roundMoney(-1.005)).toBe(-1.01);
    expect(Object.is(roundMoney(-0.001), 0)).toBe(true);
  });
  it("share rounding rules", () => {
    // 33 x 22% = 7.26 ; 37 x 50% = 18.5
    expect([roundShares(7.26, "nearest"), roundShares(7.26, "floor"), roundShares(7.26, "ceil")]).toEqual([7, 7, 8]);
    expect([roundShares(18.5, "nearest"), roundShares(18.5, "floor"), roundShares(18.5, "ceil")]).toEqual([19, 18, 19]);
  });
  it("addYears clamps Feb 29", () => {
    expect(addYears("2024-02-29", 1)).toBe("2025-02-28");
    expect(addYears("2024-02-29", 4)).toBe("2028-02-29");
  });
});

describe("pricing", () => {
  it("sorts defensively and finds latest / on-or-before", () => {
    expect(sortQuotes(QUOTES).map((q) => q.date)).toEqual(["2026-01-02", "2026-02-13", "2026-02-27", "2026-05-14", "2026-06-12"]);
    expect(latestQuote(QUOTES)).toEqual({ date: "2026-06-12", close: 55 });
    expect(closeOnOrBefore(QUOTES, "2026-02-15")?.close).toBe(40); // weekend -> Fri 02-13
    expect(closeOnOrBefore(QUOTES, "2026-02-13")?.close).toBe(40); // on the date
    expect(closeOnOrBefore(QUOTES, "2026-01-01")).toBeNull();
  });
  it("handles newest-first history (as returned by quotes.getHistory)", () => {
    const newestFirst = [...sortQuotes(QUOTES)].reverse();
    expect(newestFirst[0]!.date).toBe("2026-06-12");
    expect(sortQuotes(newestFirst)).toEqual(sortQuotes(QUOTES));
    expect(latestQuote(newestFirst)).toEqual({ date: "2026-06-12", close: 55 });
    expect(closeOnOrBefore(newestFirst, "2026-05-15")?.close).toBe(52);
    expect(resolveCurrentPrice(newestFirst).price).toBe(55);
  });
  it("does not mutate input, drops junk, last duplicate wins", () => {
    const input = [
      { date: "2026-01-02", close: 1 },
      { date: "bad", close: 2 },
      { date: "2026-01-02", close: 3 },
      { date: "2026-01-01", close: Number.NaN },
    ];
    const copy = input.map((q) => ({ ...q }));
    expect(sortQuotes(input)).toEqual([{ date: "2026-01-02", close: 3 }]);
    expect(input).toEqual(copy);
  });
  it("manual fallback when history is empty", () => {
    expect(resolveCurrentPrice([], 12)).toEqual({ price: 12, source: "manual", asOf: null });
    expect(resolveCurrentPrice([], undefined).source).toBe("none");
    expect(resolveCurrentPrice(QUOTES, 12).source).toBe("quote");
  });
  it("fmvForDate: history for past, current price for future, manual otherwise", () => {
    expect(fmvForDate({ date: "2026-05-15", today: TODAY, quotes: QUOTES })).toEqual({ fmv: 52, source: "history" });
    expect(fmvForDate({ date: "2026-08-15", today: TODAY, quotes: QUOTES })).toEqual({ fmv: 55, source: "current" });
    expect(fmvForDate({ date: "2026-08-15", today: TODAY, quotes: [], manualPrice: 10 })).toEqual({ fmv: 10, source: "manual" });
    expect(fmvForDate({ date: "2026-08-15", today: TODAY, quotes: [] }).fmv).toBeNull();
  });
  it("fmvForDate: a past vest uses the close of the trading day before, not the vest day", () => {
    expect(fmvForDate({ date: "2026-02-27", today: TODAY, quotes: QUOTES }).fmv).toBe(40); // 02-27 has a close; 02-13 is the one before
    expect(fmvForDate({ date: "2026-06-15", today: TODAY, quotes: QUOTES })).toEqual({ fmv: 55, source: "history" }); // vest today
    expect(fmvForDate({ date: "2026-01-02", today: TODAY, quotes: QUOTES, manualPrice: 9 })).toEqual({ fmv: 9, source: "manual" }); // no earlier close
  });
  it("fmvForDate rounds to cents", () => {
    const raw = [{ date: "2026-06-12", close: 364.5099945 }];
    expect(fmvForDate({ date: "2026-06-15", today: TODAY, quotes: raw }).fmv).toBe(364.51);
    expect(fmvForDate({ date: "2026-08-15", today: TODAY, quotes: raw }).fmv).toBe(364.51);
    expect(fmvForDate({ date: "2026-08-15", today: TODAY, quotes: [], manualPrice: 10.005 }).fmv).toBe(10.01);
  });
});

describe("rsu", () => {
  it("golden forecast: 100 sh x $40 @22%", () => {
    // value 4000 ; withheld round(22.0)=22 ; net 78 ; net cash 78x40 = 3120 ; withheld value 880
    expect(forecastVest(100, 40, 22, "nearest")).toEqual({ value: 4000, sharesWithheld: 22, netShares: 78, netCash: 3120, withheldValue: 880 });
  });
  it("fixture forecasts match golden numbers", () => {
    const byId = Object.fromEntries(allVests().map((v) => [v.id, v]));
    expect(byId["v1"]).toMatchObject({ estFmv: 40, estSharesWithheld: 22, estNetShares: 78 });
    // v3: 80 x 22% = 17.6 -> 18 ; net 62
    expect(byId["v3"]).toMatchObject({ estFmv: 43, estSharesWithheld: 18, estNetShares: 62 });
    // v4 future flat: value 100x55 = 5500 ; net cash 78x55 = 4290
    expect(forecastVest(100, 55, 22, "nearest").netCash).toBe(4290);
  });
  it("fixture FMVs derive from the quote history", () => {
    for (const [id, expected] of [["v1", 40], ["v2", 52], ["v3", 43]] as const) {
      const v = allVests().find((x) => x.id === id)!;
      expect(fmvForDate({ date: v.vestDate, today: TODAY, quotes: QUOTES }).fmv).toBe(expected);
    }
  });
  it("vest tax event shape", () => {
    expect(rsuVestTaxEvent(allVests()[0]!, { incomeTaxPct: 22, regionalTaxPct: 5, socialPct: 7.65 })).toEqual({ type: "rsu-vest", date: "2026-02-15", ordinaryIncome: 4000, capitalGain: 0, holdingPeriod: "none", withheld: 880, withheldSplit: { incomeTax: 880, regionalTax: 200, social: 306 } });
    // A vest recorded with its own split uses it.
    expect(rsuVestTaxEvent({ ...allVests()[0]!, withholding: { incomeTaxPct: 37, regionalTaxPct: 0, socialPct: 0 } }, { incomeTaxPct: 22, regionalTaxPct: 5, socialPct: 7.65 }).withheldSplit).toEqual({ incomeTax: 1480, regionalTax: 0, social: 0 });
  });

  it("property: net + withheld = gross, withheld within [0, gross]", () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 100_000 }), fc.double({ min: -10, max: 110, noNaN: true }), fc.constantFrom("nearest" as const, "floor" as const, "ceil" as const), (shares, pct, rule) => {
        const f = forecastVest(shares, 12.34, pct, rule);
        return f.netShares + f.sharesWithheld === shares && f.sharesWithheld >= 0 && f.sharesWithheld <= shares && Number.isInteger(f.sharesWithheld);
      }),
    );
  });
  it("property: RSU gain sign follows sellPrice vs FMV", () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 1_000_000 }), fc.integer({ min: 1, max: 1_000_000 }), fc.integer({ min: 1, max: 10_000 }), (sellC, fmvC, shares) => {
        const gain = rsuRealizedGain({ shares, sellPrice: sellC / 100 }, fmvC / 100);
        return Math.sign(gain) === Math.sign(sellC - fmvC);
      }),
    );
  });
});

describe("espp", () => {
  it("purchase price with and without lookback (golden)", () => {
    // o2 lookback: 0.85 x min(35,45) = 29.75 ; o1: 0.85 x min(20,30) = 17 ; o3 no lookback: 0.85 x 36 = 30.6
    expect(esppPurchasePrice({ offeringFmv: 35, purchaseFmv: 45, discountPct: 15, lookback: true })).toBe(29.75);
    expect(esppPurchasePrice({ offeringFmv: 20, purchaseFmv: 30, discountPct: 15, lookback: true })).toBe(17);
    expect(esppPurchasePrice({ offeringFmv: 40, purchaseFmv: 36, discountPct: 15, lookback: false })).toBe(30.6);
    // lookback picks purchase FMV when it is lower
    expect(esppPurchasePrice({ offeringFmv: 40, purchaseFmv: 20, discountPct: 10, lookback: true })).toBe(18);
  });
  it("fixture purchases are self-consistent", () => {
    for (const o of OFFERINGS)
      for (const p of o.purchases) {
        expect(esppPurchasePrice({ offeringFmv: o.offeringFmv, purchaseFmv: p.purchaseFmv, discountPct: o.discountPct, lookback: o.lookback })).toBe(p.price);
        expect(esppQualifyingDate(o.offeringDate, p.purchaseDate)).toBe(p.qualifyingDate);
        expect(roundMoney(p.price * p.shares)).toBe(p.totalPaid);
      }
  });
  it("qualifying date is the later of offering+2y and purchase+1y", () => {
    expect(esppQualifyingDate("2024-01-01", "2024-06-30")).toBe("2026-01-02"); // offering+2y wins, +1 day ("more than")
    expect(esppQualifyingDate("2024-01-01", "2025-06-30")).toBe("2026-07-01"); // purchase+1y wins, +1 day
  });
  it("anniversary boundary: exactly on it -> short / disqualifying; +1 day -> long / qualifying", () => {
    const { lot } = purchase("p1"); // qualifying anniversary 2026-01-01
    expect(esppIncomeSplit(lot, "2026-01-01", 50)).toMatchObject({ qualifying: false, holdingPeriod: "long" }); // purchase+1y long, offering+2y not met
    expect(esppIncomeSplit(lot, "2026-01-02", 50)).toMatchObject({ qualifying: true, holdingPeriod: "long" });
    const p2 = purchase("p2").lot; // purchase 2025-12-31 -> 1y anniversary 2026-12-31
    expect(esppIncomeSplit(p2, "2026-12-31", 50).holdingPeriod).toBe("short");
    expect(esppIncomeSplit(p2, "2027-01-01", 50).holdingPeriod).toBe("long");
    expect(esppIncomeSplit(p2, "2027-07-01", 50)).toMatchObject({ qualifying: false, holdingPeriod: "long" });
    expect(esppIncomeSplit(p2, "2027-07-02", 50)).toMatchObject({ qualifying: true });
    expect(isMoreThanYearsAfter("2024-02-29", "2025-02-28", 1)).toBe(false); // Feb 29 anniversary clamps to Feb 28
    expect(isMoreThanYearsAfter("2024-02-29", "2025-03-01", 1)).toBe(true);
  });
  it("qualifying sale (p1 @ 50): golden split", () => {
    // gain (50-17)x100 = 3300 ; discount cap 15% x 20 x 100 = 300 ; ordinary 300 ; capital 3000
    const { lot } = purchase("p1");
    expect(esppIncomeSplit(lot, "2026-04-10", 50)).toEqual({ qualifying: true, ordinaryIncome: 300, capitalGain: 3000, totalGain: 3300, holdingPeriod: "long" });
  });
  it("disqualifying sale (p2 @ 48): golden split", () => {
    // ordinary (45-29.75)x50 = 762.5 ; capital (48-45)x50 = 150 ; total (48-29.75)x50 = 912.5
    const { lot } = purchase("p2");
    expect(esppIncomeSplit(lot, "2026-03-10", 48)).toEqual({ qualifying: false, ordinaryIncome: 762.5, capitalGain: 150, totalGain: 912.5, holdingPeriod: "short" });
  });
  it("underwater sale (p3 @ 28 < price 30.6): ordinary income but net capital loss", () => {
    // ordinary (36-30.6)x40 = 216 ; capital (28-36)x40 = -320 ; total (28-30.6)x40 = -104
    const { lot } = purchase("p3");
    expect(esppIncomeSplit(lot, "2026-04-01", 28)).toEqual({ qualifying: false, ordinaryIncome: 216, capitalGain: -320, totalGain: -104, holdingPeriod: "short" });
  });
  it("underwater qualifying sale has no ordinary income", () => {
    const { lot } = purchase("p1");
    expect(esppIncomeSplit(lot, "2026-04-10", 10)).toMatchObject({ qualifying: true, ordinaryIncome: 0, capitalGain: -700 }); // (10-17)x100
  });
  it("property: ordinary + capital = total gain; qualifying ordinary never negative", () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 20_000 }), fc.integer({ min: 1, max: 20_000 }), fc.integer({ min: 1, max: 20_000 }), fc.integer({ min: 0, max: 1500 }), fc.integer({ min: 1, max: 500 }), (offC, purC, sellC, dayOff, shares) => {
        const price = esppPurchasePrice({ offeringFmv: offC / 100, purchaseFmv: purC / 100, discountPct: 15, lookback: true });
        const lot: EsppLot = { offeringDate: "2024-01-01", offeringFmv: offC / 100, discountPct: 15, purchaseDate: "2024-07-01", purchaseFmv: purC / 100, price, shares };
        const s = esppIncomeSplit(lot, addDays("2024-07-01", dayOff), sellC / 100);
        return Math.abs(s.ordinaryIncome + s.capitalGain - s.totalGain) <= 0.011 && (!s.qualifying || s.ordinaryIncome >= 0);
      }),
    );
  });
});

describe("leave date", () => {
  const byVestDate = (vests: readonly VestEvent[], leave: string | null) => filterByLeaveDate(vests, (v) => v.vestDate, leave);
  it("fixture case: leave 2026-09-30 excludes the 2027 vest and the 2026-12-31 purchase", () => {
    const vs = byVestDate(allVests(), SETTINGS.leaveDate);
    expect(vs.excludedCount).toBe(1);
    expect(vs.excluded.map((v) => v.id)).toEqual(["v6"]);
    expect(vs.included).toHaveLength(5);
    const ps = filterByLeaveDate(OFFERINGS.flatMap((o) => o.purchases), (p) => p.purchaseDate, SETTINGS.leaveDate);
    expect(ps.excluded.map((p) => p.id)).toEqual(["p4"]);
    expect(ps.excludedCount).toBe(1);
  });
  it("boundary is inclusive; null excludes nothing", () => {
    expect(byVestDate(allVests(), "2026-09-01").excluded.map((v) => v.id)).toEqual(["v6"]);
    expect(byVestDate(allVests(), "2026-08-31").excluded.map((v) => v.id)).toEqual(["v5", "v6"]);
    expect(byVestDate(allVests(), null).excludedCount).toBe(0);
  });
  it("property: a later leave date never reduces included income", () => {
    const vestArb = fc.record({ d: fc.integer({ min: 0, max: 2000 }), shares: fc.integer({ min: 0, max: 1000 }), fmvC: fc.integer({ min: 0, max: 100_000 }) });
    fc.assert(
      fc.property(fc.array(vestArb, { maxLength: 30 }), fc.integer({ min: 0, max: 2000 }), fc.integer({ min: 0, max: 2000 }), (rows, a, b) => {
        const vests: VestEvent[] = rows.map((r, i) => ({ id: `x${i}`, vestDate: addDays("2025-01-01", r.d), shares: r.shares, status: "forecast", estFmv: r.fmvC / 100, estSharesWithheld: 0, estNetShares: r.shares, activityIds: [] }));
        const [lo, hi] = a <= b ? [a, b] : [b, a];
        const income = (leave: number) => {
          const r = byVestDate(vests, addDays("2025-01-01", leave));
          return { sum: r.included.reduce((s, v) => s + v.shares * v.estFmv, 0), excl: r.excludedCount, incl: r.included.length };
        };
        const x = income(lo);
        const y = income(hi);
        return y.sum >= x.sum - 1e-9 && y.excl <= x.excl && y.incl >= x.incl && x.incl + x.excl === vests.length;
      }),
    );
  });
});

describe("vest scan + confirm", () => {
  it("fixture: exactly the 3 past vests become awaiting; future untouched; input not mutated", () => {
    const before = JSON.stringify(allVests());
    const scanned = scanVests(allVests(), TODAY);
    expect(JSON.stringify(allVests())).toBe(before);
    expect(scanned.filter((v) => v.status === "awaiting-confirmation").map((v) => v.id).sort()).toEqual(["v1", "v2", "v3"]);
    expect(scanned.filter((v) => v.status === "forecast")).toHaveLength(3);
    expect(scanned.filter((v) => v.status === "awaiting-confirmation")).toHaveLength(3);
    expect(scanned[0]).not.toBe(allVests()[0]);
  });
  it("vest on today is not yet awaiting (strictly past only)", () => {
    const v = { ...allVests()[0]!, vestDate: TODAY };
    expect(scanVests([v], TODAY)[0]!.status).toBe("forecast");
    expect(scanVests([v], addDays(TODAY, 1))[0]!.status).toBe("awaiting-confirmation");
  });
  it("confirm applies actuals; omitted actuals fall back to estimates", () => {
    const v = scanVests(allVests(), TODAY)[0]!;
    const c = confirmVest(v, { shares: 99, fmv: 41, sharesWithheld: 20, activityIds: ["a1"] });
    expect(c).toMatchObject({ status: "confirmed", actualShares: 99, actualFmv: 41, actualSharesWithheld: 20, activityIds: ["a1"] });
    expect(confirmVest(v)).toMatchObject({ actualShares: 100, actualFmv: 40, actualSharesWithheld: 22 });
  });
  it("confirmed vests are not re-marked by scan", () => {
    const c = confirmVest(allVests()[0]!);
    expect(scanVests([c], TODAY)[0]).toEqual(c);
  });

  const vestArb: fc.Arbitrary<VestEvent> = fc.record({
    id: fc.constant("v"),
    vestDate: fc.integer({ min: 0, max: 800 }).map((n) => addDays("2025-01-01", n)),
    shares: fc.integer({ min: 0, max: 1000 }),
    status: fc.constantFrom("forecast" as const, "awaiting-confirmation" as const, "confirmed" as const, "skipped" as const),
    estFmv: fc.integer({ min: 0, max: 10_000 }),
    estSharesWithheld: fc.integer({ min: 0, max: 100 }),
    estNetShares: fc.integer({ min: 0, max: 1000 }),
    activityIds: fc.array(fc.constantFrom("a", "b", "c"), { maxLength: 4 }),
  });
  const actualsArb = fc.record({
    shares: fc.option(fc.integer({ min: 0, max: 1000 }), { nil: undefined }),
    fmv: fc.option(fc.integer({ min: 0, max: 10_000 }), { nil: undefined }),
    sharesWithheld: fc.option(fc.integer({ min: 0, max: 100 }), { nil: undefined }),
    activityIds: fc.option(fc.array(fc.constantFrom("a", "b", "c", "d"), { maxLength: 5 }), { nil: undefined }),
  });

  it("property: confirming twice equals confirming once; no duplicate activityIds", () => {
    fc.assert(
      fc.property(vestArb, actualsArb, (v, a) => {
        const once = confirmVest(v, a);
        const twice = confirmVest(once, a);
        expect(twice).toEqual(once);
        expect(new Set(once.activityIds).size).toBe(once.activityIds.length);
        expect(confirmVest(once)).toEqual(once);
      }),
    );
  });
  it("property: scan is idempotent and only touches past forecasts", () => {
    fc.assert(
      fc.property(fc.array(vestArb, { maxLength: 8 }), fc.integer({ min: 0, max: 800 }), (vs, n) => {
        const today = addDays("2025-01-01", n);
        const once = scanVests(vs, today);
        expect(scanVests(once, today)).toEqual(once);
        once.forEach((o, i) => {
          const v = vs[i]!;
          const shouldFlip = v.status === "forecast" && v.vestDate < today;
          expect(o.status).toBe(shouldFlip ? "awaiting-confirmation" : v.status);
        });
      }),
    );
  });
});
