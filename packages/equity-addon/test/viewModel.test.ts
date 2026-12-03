import { describe, expect, it } from "vitest";
import { DEFAULT_SETTINGS, EquityRepository, ValueTooLargeError, confirmVest, type Award, type EsppOffering, type Settings } from "equity-core";
import {
  addMonths,
  awardToForm,
  computePurchasePrice,
  describeError,
  emptyAwardForm,
  emptyEsppForm,
  formToAward,
  formToOffering,
  generateSchedule,
  goalGap,
  localToday,
  needsInput,
  offeringToForm,
  parseNumber,
  previewImport,
  scheduleDifference,
  snoozeVest,
  upcoming,
  yearlySeries,
  type PricingCtx,
} from "../src/viewModel";
import type { PriceMap } from "../src/prices";
import { makeKv } from "../src/kv";
import { MemoryStorage } from "./helpers";

const TODAY = "2026-12-02";
const prices: PriceMap = {
  ACME: {
    symbol: "ACME",
    quotes: [
      { date: "2026-10-30", close: 40 },
      { date: "2026-11-30", close: 44 },
    ],
    source: "quote",
    current: { price: 44, source: "quote", asOf: "2026-11-30" },
    notice: null,
    assetId: "x",
  },
};
const ctx = (over: Partial<Settings> = {}): PricingCtx => ({ today: TODAY, prices, settings: { ...DEFAULT_SETTINGS, ...over } });

describe("dates and numbers", () => {
  it("builds the local date from local components", () => {
    expect(localToday(new Date(2026, 11, 2, 23, 59))).toBe("2026-12-02");
    expect(localToday(new Date(2026, 0, 5, 0, 1))).toBe("2026-01-05");
  });
  it("adds months with end-of-month clamping", () => {
    expect(addMonths("2026-01-31", 1)).toBe("2026-02-28");
    expect(addMonths("2028-01-31", 1)).toBe("2028-02-29");
    expect(addMonths("2026-11-15", 3)).toBe("2027-02-15");
    expect(addMonths("2026-12-02", 12)).toBe("2027-12-02");
    expect(addMonths("2026-03-31", -1)).toBe("2026-02-28");
  });
  it("parses numbers leniently", () => {
    expect(parseNumber(" 1,200.5 ")).toBe(1200.5);
    expect(parseNumber("")).toBeNull();
    expect(parseNumber("abc")).toBeNull();
    expect(parseNumber(3)).toBe(3);
  });
});

describe("generateSchedule", () => {
  it("splits evenly with the remainder on the last vest", () => {
    const rows = generateSchedule({ totalShares: 100, firstVestDate: "2027-01-15", count: 3, monthsBetween: 3, idPrefix: "a" });
    expect(rows.map((r) => r.shares)).toEqual([33, 33, 34]);
    expect(rows.map((r) => r.vestDate)).toEqual(["2027-01-15", "2027-04-15", "2027-07-15"]);
    expect(rows.reduce((a, r) => a + r.shares, 0)).toBe(100);
    expect(rows.map((r) => r.id)).toEqual(["a-v1", "a-v2", "a-v3"]);
  });
  it("anchors every date on the first vest day (no drift after clamping)", () => {
    const rows = generateSchedule({ totalShares: 4, firstVestDate: "2027-01-31", count: 4, monthsBetween: 1, idPrefix: "a" });
    expect(rows.map((r) => r.vestDate)).toEqual(["2027-01-31", "2027-02-28", "2027-03-31", "2027-04-30"]);
  });
  it("handles a single vest and exact division", () => {
    expect(generateSchedule({ totalShares: 7, firstVestDate: "2027-01-01", count: 1, monthsBetween: 1, idPrefix: "a" }).map((r) => r.shares)).toEqual([7]);
    expect(generateSchedule({ totalShares: 8, firstVestDate: "2027-01-01", count: 4, monthsBetween: 12, idPrefix: "a" }).map((r) => r.shares)).toEqual([2, 2, 2, 2]);
  });
  it("rejects bad input", () => {
    expect(() => generateSchedule({ totalShares: 0, firstVestDate: "2027-01-01", count: 4, monthsBetween: 3, idPrefix: "a" })).toThrow();
    expect(() => generateSchedule({ totalShares: 10, firstVestDate: "2027-01-01", count: 0, monthsBetween: 3, idPrefix: "a" })).toThrow();
    expect(() => generateSchedule({ totalShares: 10, firstVestDate: "2027-01-01", count: 4, monthsBetween: 0, idPrefix: "a" })).toThrow();
    expect(() => generateSchedule({ totalShares: 10, firstVestDate: "nope", count: 4, monthsBetween: 3, idPrefix: "a" })).toThrow();
  });
});

describe("award form", () => {
  const base = () => ({ ...emptyAwardForm(), symbol: " acme ", grantDate: "2026-01-01", totalShares: "100", notes: "n" });

  it("builds an award with forecast vests priced from quotes, sorted, scanned and election-aware", () => {
    const form = {
      ...base(),
      election: "30",
      rows: [
        { id: "v2", vestDate: "2027-03-01", shares: "50" },
        { id: "v1", vestDate: "2026-11-30", shares: "50" },
      ],
    };
    const r = formToAward(form, null, ctx(), (p) => `${p}-id`);
    expect(r.errors).toEqual([]);
    const a = r.value!;
    expect(a.symbol).toBe("ACME");
    expect(a.id).toBe("award-acme-id");
    expect(a.withholdElectionPct).toBe(30);
    expect(a.vests.map((v) => v.id)).toEqual(["v1", "v2"]);
    expect(a.vests[0]).toMatchObject({ status: "awaiting-confirmation", estFmv: 44, estSharesWithheld: 15, estNetShares: 35 });
    expect(a.vests[1]!.status).toBe("forecast");
  });

  it("validates fields", () => {
    const r = formToAward({ ...emptyAwardForm(), election: "200", rows: [{ id: "v", vestDate: "bad", shares: "-1" }] }, null, ctx());
    expect(r.value).toBeUndefined();
    expect(r.errors.join("|")).toMatch(/Symbol is required/);
    expect(r.errors.join("|")).toMatch(/Grant date/);
    expect(r.errors.join("|")).toMatch(/Total shares/);
    expect(r.errors.join("|")).toMatch(/Election override/);
    expect(r.errors.join("|")).toMatch(/Vest 1: date/);
    expect(r.errors.join("|")).toMatch(/Vest 1: shares/);
  });

  it("keeps confirmed vests (actuals intact) when editing, but lets date and shares change", () => {
    const first = formToAward({ ...base(), rows: [{ id: "v1", vestDate: "2026-11-30", shares: "50" }] }, null, ctx(), (p) => p).value!;
    const confirmed: Award = { ...first, vests: [confirmVest(first.vests[0]!, { shares: 48, fmv: 45, sharesWithheld: 11 })] };
    const form = { ...awardToForm(confirmed), rows: [{ id: "v1", vestDate: "2026-11-29", shares: "50" }] };
    const edited = formToAward(form, confirmed, ctx()).value!;
    expect(edited.vests[0]).toMatchObject({ status: "confirmed", actualShares: 48, actualFmv: 45, actualSharesWithheld: 11, vestDate: "2026-11-29" });
  });

  it("keeps a snooze when the date is unchanged", () => {
    const first = formToAward({ ...base(), rows: [{ id: "v1", vestDate: "2026-11-30", shares: "50" }] }, null, ctx(), (p) => p).value!;
    const snoozed: Award = { ...first, vests: [snoozeVest(first.vests[0]!, TODAY)] };
    const edited = formToAward(awardToForm(snoozed), snoozed, ctx()).value!;
    expect(edited.vests[0]!.snoozedUntil).toBe("2026-12-09");
  });

  it("reports the difference between vest rows and the total", () => {
    expect(scheduleDifference({ ...base(), rows: [{ id: "a", vestDate: "2027-01-01", shares: "60" }] })).toBe(-40);
  });
});

describe("snooze and needs-input", () => {
  const award: Award = {
    id: "a",
    symbol: "ACME",
    grantDate: "2025-01-01",
    totalShares: 30,
    notes: "",
    vests: [
      { id: "v1", vestDate: "2026-10-01", shares: 10, status: "awaiting-confirmation", estFmv: 40, estSharesWithheld: 2, estNetShares: 8, activityIds: [] },
      { id: "v2", vestDate: "2026-09-01", shares: 10, status: "awaiting-confirmation", estFmv: 40, estSharesWithheld: 2, estNetShares: 8, activityIds: [] },
      { id: "v3", vestDate: "2026-08-01", shares: 10, status: "confirmed", estFmv: 40, estSharesWithheld: 2, estNetShares: 8, activityIds: [] },
    ],
  };
  it("lists awaiting vests oldest first", () => {
    expect(needsInput([award], TODAY).map((x) => x.vest.id)).toEqual(["v2", "v1"]);
  });
  it("snoozes for 7 days: hidden through the snooze date, back after", () => {
    const snoozed = { ...award, vests: [snoozeVest(award.vests[0]!, TODAY), award.vests[1]!, award.vests[2]!] };
    expect(snoozed.vests[0]!.snoozedUntil).toBe("2026-12-09");
    expect(needsInput([snoozed], TODAY).map((x) => x.vest.id)).toEqual(["v2"]);
    expect(needsInput([snoozed], "2026-12-08").map((x) => x.vest.id)).toEqual(["v2"]);
    expect(needsInput([snoozed], "2026-12-09").map((x) => x.vest.id)).toEqual(["v2", "v1"]);
  });
});

describe("upcoming and leave-date totals", () => {
  const mk = (id: string, d: string, status: Award["vests"][number]["status"] = "forecast"): Award["vests"][number] => ({
    id,
    vestDate: d,
    shares: 100,
    status,
    estFmv: 1,
    estSharesWithheld: 22,
    estNetShares: 78,
    activityIds: [],
  });
  const award: Award = {
    id: "a",
    symbol: "ACME",
    grantDate: "2025-01-01",
    totalShares: 600,
    notes: "",
    vests: [mk("p", "2026-11-01", "awaiting-confirmation"), mk("a", "2027-03-01"), mk("b", "2027-09-01"), mk("c", "2028-03-01")],
  };

  it("lists only future forecast vests, computes FMV by projection and totals the next 12 months", () => {
    const v = upcoming([award], ctx());
    expect(v.rows.map((r) => r.vest.id)).toEqual(["a", "b", "c"]);
    expect(v.windowEnd).toBe("2027-12-02");
    expect(v.rows[0]).toMatchObject({ fmv: 44, shares: 100, value: 4400, withheld: 22, netShares: 78, netCash: 3432 });
    expect(v.totals).toEqual({ count: 2, gross: 8800, withheldShares: 44, netShares: 156, netCash: 6864 });
    expect(v.excludedCount).toBe(0);
  });

  it("applies the leave date and counts the excluded events inside the window", () => {
    const v = upcoming([award], ctx({ leaveDate: "2027-06-30" }));
    expect(v.totals.count).toBe(1);
    expect(v.excludedCount).toBe(1); // 2027-09-01; the 2028 vest is outside the 12-month window
    expect(v.rows.find((r) => r.vest.id === "b")!.afterLeave).toBe(true);
  });

  it("uses the per-award election override and the rounding rule", () => {
    const v = upcoming([{ ...award, withholdElectionPct: 25.5 }], ctx({ roundingRule: "floor" }));
    expect(v.rows[0]!.withheld).toBe(25);
    expect(upcoming([{ ...award, withholdElectionPct: 25.5 }], ctx({ roundingRule: "ceil" })).rows[0]!.withheld).toBe(26);
  });

  it("shows n/a values (null) when no price exists", () => {
    const v = upcoming([{ ...award, symbol: "NOPE" }], ctx());
    expect(v.rows[0]!.fmv).toBeNull();
    expect(v.rows[0]!.value).toBeNull();
    expect(v.totals.gross).toBe(0);
  });

  it("projects with growth mode", () => {
    const v = upcoming([award], ctx({ priceMode: "growth", priceGrowthPctPerYear: 10 }));
    expect(v.rows[1]!.fmv!).toBeGreaterThan(44);
  });
});

describe("yearlySeries", () => {
  const award: Award = {
    id: "a",
    symbol: "ACME",
    grantDate: "2025-01-01",
    totalShares: 300,
    notes: "",
    vests: [
      { id: "1", vestDate: "2027-03-01", shares: 100, status: "forecast", estFmv: 1, estSharesWithheld: 0, estNetShares: 100, activityIds: [] },
      { id: "2", vestDate: "2028-03-01", shares: 100, status: "forecast", estFmv: 1, estSharesWithheld: 0, estNetShares: 100, activityIds: [] },
    ],
  };
  const offering: EsppOffering = {
    id: "o",
    symbol: "ACME",
    offeringDate: "2026-11-01",
    offeringFmv: 40,
    discountPct: 15,
    lookback: true,
    purchases: [{ id: "p", purchaseDate: "2027-04-30", purchaseFmv: 40, price: 34, shares: 10, totalPaid: 340, qualifyingDate: "2028-11-02", status: "forecast" }],
  };

  it("groups by year and sums RSU and ESPP", () => {
    const s = yearlySeries([award], [offering], ctx());
    expect(s.years.map((y) => y.year)).toEqual([2027, 2028]);
    expect(s.years[0]).toMatchObject({ rsuCount: 1, rsuGross: 4400, rsuNetShares: 78, rsuNetCash: 3432, esppCount: 1, esppShares: 10, esppIncome: 100, esppCost: 340, totalIncome: 4500 });
    expect(s.years[1]).toMatchObject({ rsuGross: 4400, esppCount: 0, totalIncome: 4400 });
    expect(s.totalIncome).toBe(8900);
    expect(s.excludedCount).toBe(0);
  });

  it("drops events after the leave date and reports how many", () => {
    const s = yearlySeries([award], [offering], ctx({ leaveDate: "2027-12-31" }));
    expect(s.years.map((y) => y.year)).toEqual([2027]);
    expect(s.excludedCount).toBe(1);
    const early = yearlySeries([award], [offering], ctx({ leaveDate: "2027-03-31" }));
    expect(early.excludedCount).toBe(2); // 2028 vest and the April ESPP purchase
    expect(early.years[0]!.esppCount).toBe(0);
  });

  it("includes an event ON the leave date", () => {
    expect(yearlySeries([award], [], ctx({ leaveDate: "2027-03-01" })).years[0]!.rsuCount).toBe(1);
  });
});

describe("goalGap", () => {
  it("is target minus current, floored at zero", () => {
    expect(goalGap({ targetAmount: 1000, currentValue: 400 })).toBe(600);
    expect(goalGap({ targetAmount: 1000, currentValue: 1200 })).toBe(0);
    expect(goalGap({ targetAmount: null, currentValue: 5 })).toBeNull();
  });
});

describe("ESPP form", () => {
  const form = () => ({
    ...emptyEsppForm(),
    symbol: "acme",
    offeringDate: "2026-11-01",
    offeringFmv: "40",
    discountPct: "15",
    purchases: [{ id: "p1", purchaseDate: "2027-04-30", purchaseFmv: "50", price: "", shares: "10", status: "forecast" as const }],
  });
  it("computes price (lookback), total paid and qualifying date through equity-core", () => {
    expect(computePurchasePrice(form(), form().purchases[0]!)).toBe(34);
    const o = formToOffering(form(), null, (p) => `${p}-id`).value!;
    expect(o.id).toBe("espp-acme-id");
    expect(o.purchases[0]).toMatchObject({ price: 34, totalPaid: 340, qualifyingDate: "2028-11-02", shares: 10 });
  });
  it("round-trips an offering through the form", () => {
    const o = formToOffering(form(), null).value!;
    expect(formToOffering(offeringToForm(o), o).value).toEqual(o);
  });
  it("validates", () => {
    const r = formToOffering({ ...form(), discountPct: "100", purchases: [{ id: "p", purchaseDate: "x", purchaseFmv: "", price: "", shares: "0", status: "forecast" }] }, null);
    expect(r.value).toBeUndefined();
    expect(r.errors.length).toBeGreaterThanOrEqual(3);
  });
});

describe("previewImport", () => {
  it("counts a valid export", async () => {
    const repo = new EquityRepository(makeKv(new MemoryStorage()), { addonId: "equity-comp" });
    await repo.saveAward({ id: "a", symbol: "X", grantDate: "2026-01-01", totalShares: 2, notes: "", vests: [{ id: "v", vestDate: "2027-01-01", shares: 2, status: "forecast", estFmv: 1, estSharesWithheld: 0, estNetShares: 2, activityIds: [] }] });
    const p = previewImport(await repo.exportJson());
    expect(p).toMatchObject({ ok: true, awards: 1, vests: 1, offerings: 0, purchases: 0, sales: 0, hasSettings: false, schemaVersion: 1 });
  });
  it("rejects bad input with a reason", () => {
    expect(previewImport("{").error).toMatch(/not valid JSON/);
    expect(previewImport("{}").error).toMatch(/Not an equity export/);
    expect(previewImport(JSON.stringify({ format: "equity-core-export" })).error).toMatch(/missing/);
  });
});

describe("describeError", () => {
  it("explains oversize writes specifically", () => {
    const msg = describeError(new ValueTooLargeError("eq:award:x", 260000, 250000));
    expect(msg).toMatch(/Too large to save/);
    expect(msg).toContain("260,000");
  });
  it("falls back to the message", () => {
    expect(describeError(new Error("boom"))).toBe("boom");
    expect(describeError("s")).toBe("s");
  });
});
