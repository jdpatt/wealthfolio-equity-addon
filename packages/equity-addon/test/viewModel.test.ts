import { describe, expect, it } from "vitest";
import { addMonths, awardLabel, DEFAULT_SETTINGS, EquityRepository, ValueTooLargeError, confirmVest, type Award, type EsppOffering, type EquityPlan, type Settings, type VestEvent } from "equity-core";
import {
  electionFor,
  formToSettings,
  paidPrice,
  recordPurchase,
  recordVest,
  withholdingText,
  newPlanRow,
  planToRow,
  type PlanRow,
  type SettingsForm,
  parseWithholding,
  withholdingFor,
  awardShareSplit,
  awardToForm,
  cumulativeSeries,
  equityPosition,
  ownedValueHistory,
  currencyFor,
  esppRows,
  trackedCurrencies,
  symbolQuote,
  vestIncomeByYear,
  withholdingBuckets,
  esppStatus,
  expectedPurchases,
  nextVest,
  upcomingEvents,
  eventTimeline,
  unvestedRows,
  vestRow,
  computePurchasePrice,
  describeError,
  emptyAwardForm,
  emptyEsppForm,
  formToAward,
  formToOffering,
  describeSchedule,
  generateSchedule,
  percentPerVest,
  vestsForPercent,
  localToday,
  needsInput,
  offeringToForm,
  parseNumber,
  previewImport,
  scheduleDifference,
  snoozeVest,
  type PricingCtx,
} from "../src/viewModel";
import type { PriceMap } from "../src/prices";
import { makeKv } from "../src/kv";
import { MemoryStorage } from "./helpers";

const TODAY = "2026-12-02";
const prices: PriceMap = {
  ACME: {
    symbol: "ACME",
    currency: "USD",
    name: "Acme Corp",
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
const PLAN = DEFAULT_SETTINGS.plans[0]!;
const onPlan = (over: Partial<EquityPlan>): Partial<Settings> => ({ plans: [{ ...PLAN, ...over }] });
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

describe("schedule helper count and percent", () => {
  it("converts between number of vests and percent per vest", () => {
    expect(vestsForPercent("6.25")).toBe("16");
    expect(vestsForPercent("12.5")).toBe("8");
    expect(vestsForPercent("7")).toBe("");
    expect(vestsForPercent("0")).toBe("");
    expect(percentPerVest("16")).toBe("6.25");
    expect(percentPerVest("3")).toBe("33.3333");
    expect(percentPerVest("2.5")).toBe("");
  });

  it("describes the schedule span", () => {
    expect(describeSchedule("16", 3)).toBe("16 quarterly vests over 4 years");
    expect(describeSchedule("8", 3)).toBe("8 quarterly vests over 2 years");
    expect(describeSchedule("1", 12)).toBe("1 annual vest over 1 year");
    expect(describeSchedule("5", 1)).toBe("5 monthly vests over 5 months");
    expect(describeSchedule("", 3)).toBe("");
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
      withholding: { incomeTaxPct: "22", regionalTaxPct: "8", socialPct: "" },
      rows: [
        { id: "v2", vestDate: "2027-03-01", shares: "50" },
        { id: "v1", vestDate: "2026-12-01", shares: "50" },
      ],
    };
    const r = formToAward(form, null, ctx(), (p) => `${p}-id`);
    expect(r.errors).toEqual([]);
    const a = r.value!;
    expect(a.symbol).toBe("ACME");
    expect(a.id).toBe("award-acme-id");
    expect(a.withholding).toEqual({ regionalTaxPct: 8 }); // 22 is the plan's, blank "other" uses it too
    expect(awardToForm(a, ctx().settings).withholding).toEqual({ incomeTaxPct: "22", regionalTaxPct: "8", socialPct: "0" });
    expect(a.vests.map((v) => v.id)).toEqual(["v1", "v2"]);
    expect(a.vests[0]).toMatchObject({ status: "awaiting-confirmation", estFmv: 44, estSharesWithheld: 15, estNetShares: 35 });
    expect(a.vests[1]!.status).toBe("forecast");
  });

  it("keeps an optional award number through the form and omits it when blank", () => {
    const withNumber = formToAward({ ...base(), awardNumber: " A-1001 ", rows: [] }, null, ctx(), (p) => `${p}-id`).value!;
    expect(withNumber.awardNumber).toBe("A-1001");
    expect(awardToForm(withNumber, ctx().settings).awardNumber).toBe("A-1001");
    expect("awardNumber" in formToAward({ ...base(), rows: [] }, null, ctx()).value!).toBe(false);
  });

  it("keeps an optional info-only FMV basis through the form and omits it when blank", () => {
    const withBasis = formToAward({ ...base(), fmvBasis: " Closing price on vest date ", rows: [] }, null, ctx()).value!;
    expect(withBasis.fmvBasis).toBe("Closing price on vest date");
    expect(awardToForm(withBasis, ctx().settings).fmvBasis).toBe("Closing price on vest date");
    expect("fmvBasis" in formToAward({ ...base(), rows: [] }, null, ctx()).value!).toBe(false);
  });

  it("validates fields", () => {
    const r = formToAward({ ...emptyAwardForm(), withholding: { incomeTaxPct: "200", regionalTaxPct: "", socialPct: "" }, rows: [{ id: "v", vestDate: "bad", shares: "-1" }] }, null, ctx());
    expect(r.value).toBeUndefined();
    expect(r.errors.join("|")).toMatch(/Symbol is required/);
    expect(r.errors.join("|")).toMatch(/Grant date/);
    expect(r.errors.join("|")).toMatch(/Total shares/);
    expect(r.errors.join("|")).toMatch(/Federal withholding must be between 0 and 100/);
    const over = formToAward({ ...base(), withholding: { incomeTaxPct: "60", regionalTaxPct: "", socialPct: "45" }, rows: [] }, null, ctx());
    expect(over.errors).toEqual(["Total withholding must be 100% or less."]);
    expect("withholding" in formToAward({ ...base(), rows: [] }, null, ctx()).value!).toBe(false);
    expect(r.errors.join("|")).toMatch(/Vest 1: date/);
    expect(r.errors.join("|")).toMatch(/Vest 1: shares/);
  });

  it("keeps confirmed vests (actuals intact) when editing, but lets date and shares change", () => {
    const first = formToAward({ ...base(), rows: [{ id: "v1", vestDate: "2026-11-30", shares: "50" }] }, null, ctx(), (p) => p).value!;
    const confirmed: Award = { ...first, vests: [confirmVest(first.vests[0]!, { shares: 48, fmv: 45, sharesWithheld: 11 })] };
    const form = { ...awardToForm(confirmed, ctx().settings), rows: [{ id: "v1", vestDate: "2026-11-29", shares: "50" }] };
    const edited = formToAward(form, confirmed, ctx()).value!;
    expect(edited.vests[0]).toMatchObject({ status: "confirmed", actualShares: 48, actualFmv: 45, actualSharesWithheld: 11, vestDate: "2026-11-29" });
  });

  it("keeps a snooze when the date is unchanged", () => {
    const first = formToAward({ ...base(), rows: [{ id: "v1", vestDate: "2026-11-30", shares: "50" }] }, null, ctx(), (p) => p).value!;
    const snoozed: Award = { ...first, vests: [snoozeVest(first.vests[0]!, TODAY)] };
    const edited = formToAward(awardToForm(snoozed, ctx().settings), snoozed, ctx()).value!;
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

// ---------------------------------------------------------------- synthetic equity data (ACME is made up)
const mkVest = (id: string, d: string, shares = 100, status: VestEvent["status"] = "forecast"): VestEvent => ({
  id,
  vestDate: d,
  shares,
  status,
  estFmv: 1,
  estSharesWithheld: 22,
  estNetShares: shares - 22,
  activityIds: [],
});
const mkAward = (over: Partial<Award> & Pick<Award, "id" | "vests">): Award => ({
  symbol: "ACME",
  grantDate: "2025-01-01",
  totalShares: 600,
  notes: "",
  ...over,
});
const confirmed = (id: string, d: string, shares: number, withheld: number): VestEvent => confirmVest(mkVest(id, d, shares, "awaiting-confirmation"), { shares, fmv: 40, sharesWithheld: withheld });

const awardA = mkAward({
  id: "acme-g1",
  awardNumber: "A-1001",
  vests: [confirmed("c1", "2026-03-01", 100, 22), mkVest("p", "2026-11-01", 100, "awaiting-confirmation"), mkVest("a", "2027-03-01"), mkVest("b", "2027-03-15", 50), mkVest("c", "2027-09-01"), mkVest("d", "2028-03-01")],
});
const awardB = mkAward({ id: "acme-g2", grantDate: "2025-06-01", totalShares: 80, vests: [mkVest("e", "2027-03-01", 30), mkVest("f", "2029-03-01", 50)] });
const offeringX: EsppOffering = {
  id: "o1",
  symbol: "ACME",
  offeringDate: "2024-11-01",
  offeringFmv: 40,
  discountPct: 15,
  lookback: true,
  purchases: [
    { id: "p1", purchaseDate: "2026-04-30", purchaseFmv: 42, price: 34, shares: 10, totalPaid: 340, qualifyingDate: "2027-05-01", status: "confirmed" },
    { id: "p2", purchaseDate: "2027-04-30", purchaseFmv: 44, price: 34, shares: 12, totalPaid: 408, qualifyingDate: "2028-05-01", status: "forecast" },
    { id: "p3", purchaseDate: "2025-04-30", purchaseFmv: 30, price: 25.5, shares: 5, totalPaid: 127.5, qualifyingDate: "2026-11-02", status: "confirmed" },
  ],
};

describe("awardShareSplit", () => {
  it("counts shares, not vest events: vested = date has come (confirmed, awaiting, skipped), unvested = forecast", () => {
    expect(awardShareSplit(awardA)).toEqual({ vested: 200, unvested: 350 });
    expect(awardShareSplit(awardB)).toEqual({ vested: 0, unvested: 80 });
    const skipped = { vests: [{ ...mkVest("s", "2026-01-01", 40, "skipped"), actualShares: 38 }, mkVest("f", "2027-01-01", 60)] };
    expect(awardShareSplit(skipped)).toEqual({ vested: 38, unvested: 60 });
  });
});

describe("awardLabel", () => {
  it("shows the award number and falls back to the internal id", () => {
    expect(awardLabel(awardA)).toBe("A-1001");
    expect(awardLabel(awardB)).toBe("acme-g2");
    expect(awardLabel({ id: "x", awardNumber: "  " })).toBe("x");
  });
});

describe("withholding split", () => {
  const s = { ...DEFAULT_SETTINGS, ...onPlan({ withholding: { incomeTaxPct: 22, regionalTaxPct: 4.5, socialPct: 7.65 } }) };
  it("the election is the sum of the award's split, each bucket overridable", () => {
    expect(electionFor(mkAward({ id: "a", vests: [] }), s)).toBe(34.15);
    expect(withholdingFor(mkAward({ id: "a", vests: [], withholding: { incomeTaxPct: 37 } }), s)).toEqual({ incomeTaxPct: 37, regionalTaxPct: 4.5, socialPct: 7.65 });
  });
  it("parses every bucket when blanks are not allowed", () => {
    expect(parseWithholding({ incomeTaxPct: "22", regionalTaxPct: "4.5", socialPct: "7.65" }, withholdingBuckets(DEFAULT_SETTINGS), false)).toEqual({ value: { incomeTaxPct: 22, regionalTaxPct: 4.5, socialPct: 7.65 }, errors: [] });
    expect(parseWithholding({ incomeTaxPct: "22", regionalTaxPct: "", socialPct: "x" }, withholdingBuckets(DEFAULT_SETTINGS), false).errors).toEqual(["State withholding must be between 0 and 100.", "Other withholding must be between 0 and 100."]);
  });
});

describe("vestRow", () => {
  it("uses the per-award election override and the rounding rule", () => {
    const v = mkVest("a", "2027-03-01");
    expect(vestRow(mkAward({ id: "a", vests: [v], withholding: { incomeTaxPct: 20, regionalTaxPct: 5.5 } }), v, ctx(onPlan({ roundingRule: "floor" }))).withheld).toBe(25);
    expect(vestRow(mkAward({ id: "a", vests: [v], withholding: { socialPct: 3.5 } }), v, ctx(onPlan({ roundingRule: "ceil" }))).withheld).toBe(26);
  });
  it("gives null values when no price exists", () => {
    const v = mkVest("a", "2027-03-01");
    const r = vestRow(mkAward({ id: "a", symbol: "NOPE", vests: [v] }), v, ctx());
    expect(r.fmv).toBeNull();
  });
});

describe("unvestedRows", () => {
  it("lists forecast vests only, sorted, valued at the current price", () => {
    const v = unvestedRows([awardA, awardB], ctx());
    expect(v.rows.map((r) => r.vest.id)).toEqual(["a", "e", "b", "c", "d", "f"]);
    expect(v.rows[0]).toMatchObject({ shares: 100, value: 4400, awardId: "A-1001", symbol: "ACME", grantDate: "2025-01-01" });
    expect(v.rows[1]).toMatchObject({ awardId: "acme-g2" });
    expect(v.excludedCount).toBe(0);
  });
  it("applies the leave date (inclusive) and counts what it hides", () => {
    const v = unvestedRows([awardA, awardB], ctx({ leaveDate: "2027-03-15" }));
    expect(v.rows.map((r) => r.vest.id)).toEqual(["a", "e", "b"]);
    expect(v.excludedCount).toBe(3);
    expect(v.excludedRows.map((r) => r.vest.id)).toEqual(["c", "d", "f"]);
  });
  it("leaves value null without a price", () => {
    expect(unvestedRows([{ ...awardB, symbol: "NOPE" }], ctx()).rows[0]!.value).toBeNull();
  });
});

describe("equityPosition (owned vs unvested)", () => {
  it("owned = confirmed net vest shares + confirmed ESPP shares; unvested = forecast vests; all at the current price", () => {
    const p = equityPosition([awardA, awardB], [offeringX], ctx());
    expect(p.rsuOwned).toEqual({ shares: 78, value: 3432 }); // 100 - 22 withheld
    expect(p.esppOwned).toEqual({ shares: 15, value: 660 }); // p1 + p3; forecast p2 not counted
    expect(p.owned).toEqual({ shares: 93, value: 4092 });
    expect(p.unvested).toEqual({ shares: 100 + 50 + 100 + 100 + 30 + 50, value: 430 * 44 });
    expect(p.total.shares).toBe(93 + 430);
    expect(p.total.value).toBe(4092 + 18920);
    expect(p.prices.map(({ symbol, price }) => ({ symbol, price }))).toEqual([{ symbol: "ACME", price: 44 }]);
    expect(p.awaitingCount).toBe(1);
    expect(p.excludedAfterLeave).toBe(0);
  });
  it("drops vests after the leave date from unvested and reports the count", () => {
    const p = equityPosition([awardA, awardB], [], ctx({ leaveDate: "2027-12-31" }));
    expect(p.unvested.shares).toBe(100 + 50 + 100 + 30);
    expect(p.excludedAfterLeave).toBe(2);
  });
  it("gives a null value (not a wrong sum) when a symbol has no price", () => {
    const p = equityPosition([awardA, { ...awardB, symbol: "NOPE" }], [], ctx());
    expect(p.unvested.value).toBeNull();
    expect(p.owned.value).toBe(3432);
    expect(p.total.value).toBeNull();
    expect(p.prices.map(({ symbol, price }) => ({ symbol, price }))).toContainEqual({ symbol: "NOPE", price: null });
  });
  it("owned subtracts shares of mapped sales", () => {
    const rsuLot = awardA.vests.find((v) => v.status === "confirmed")!;
    const p = equityPosition([awardA, awardB], [offeringX], ctx(), [
      { id: "s1", sourceType: "rsu", sourceId: rsuLot.id, sellDate: "2026-12-01", shares: 28, sellPrice: 50, activityId: "x" },
    ]);
    expect(p.rsuOwned).toEqual({ shares: 50, value: 2200 });
    expect(p.owned.shares).toBe(65);
  });
  it("is all zero for no data", () => {
    expect(equityPosition([], [], ctx()).total).toEqual({ shares: 0, value: 0 });
  });
});

describe("ownedValueHistory", () => {
  it("values the shares held on each quote date at that close, less sales up to that date", () => {
    const rsuLot = awardA.vests.find((v) => v.status === "confirmed")!;
    const h = ownedValueHistory([awardA, awardB], [offeringX], [{ id: "s1", sourceType: "rsu", sourceId: rsuLot.id, sellDate: "2026-11-15", shares: 28, sellPrice: 50, activityId: "x" }], prices);
    expect(h.points).toEqual([
      {
        date: "2026-10-30", // 78 vested + 10 + 5 ESPP, at 40
        shares: 93,
        value: 3720,
        holdings: [{ symbol: "ACME", shares: 93, close: 40 }],
        events: [
          { kind: "purchase", symbol: "ACME", date: "2025-04-30", shares: 5 },
          { kind: "vest", symbol: "ACME", date: "2026-03-01", shares: 78 },
          { kind: "purchase", symbol: "ACME", date: "2026-04-30", shares: 10 },
        ],
      },
      { date: "2026-11-30", shares: 65, value: 2860, holdings: [{ symbol: "ACME", shares: 65, close: 44 }], events: [{ kind: "sale", symbol: "ACME", date: "2026-11-15", shares: 28 }] }, // at 44
    ]);
    expect(h.unpriced).toEqual([]);
  });
  it("starts at the first acquisition and leaves out symbols without quote history", () => {
    const late = mkAward({ id: "late", vests: [confirmed("z", "2026-11-01", 10, 0)] });
    const h = ownedValueHistory([late, { ...awardA, symbol: "NOPE" }], [], [], prices);
    expect(h.points).toEqual([{ date: "2026-11-30", shares: 10, value: 440, holdings: [{ symbol: "ACME", shares: 10, close: 44 }], events: [{ kind: "vest", symbol: "ACME", date: "2026-11-01", shares: 10 }] }]);
    expect(h.unpriced).toEqual(["NOPE"]);
  });
  it("dayChange is the last shares times the price move, not the vests or sales in between", () => {
    const early = confirmed("e", "2026-10-01", 10, 0);
    const award = mkAward({ id: "d", vests: [early, confirmed("n", "2026-11-15", 5, 0)] });
    expect(ownedValueHistory([award], [], [], prices).dayChange).toEqual({ amount: 60, since: "2026-10-30" }); // 15 x (44 - 40)
    const sold = { id: "s", sourceType: "rsu" as const, sourceId: early.id, sellDate: "2026-11-20", shares: 4, sellPrice: 44 };
    expect(ownedValueHistory([award], [], [sold], prices).dayChange?.amount).toBe(44); // 11 x 4
  });
  it("dayChange is null when a held symbol has no comparable move, but ignores one sold out", () => {
    const v = confirmed("o", "2026-10-01", 4, 0);
    const acme = mkAward({ id: "acme", vests: [confirmed("a", "2026-10-01", 10, 0)] });
    const other = mkAward({ id: "other", symbol: "OTHR", vests: [v] });
    const change = (quotes: { date: string; close: number }[], sales: Parameters<typeof ownedValueHistory>[2] = []) =>
      ownedValueHistory([acme, other], [], sales, { ...prices, OTHR: { ...prices.ACME!, quotes } }).dayChange;
    expect(change([{ date: "2026-10-30", close: 7 }, { date: "2026-11-30", close: 6 }])).toEqual({ amount: 36, since: "2026-10-30" }); // 40 - 4
    expect(change([{ date: "2026-11-30", close: 6 }])).toBeNull();
    expect(change([{ date: "2026-11-29", close: 7 }, { date: "2026-11-30", close: 6 }])).toBeNull();
    expect(change([])).toBeNull();
    expect(change([], [{ id: "s", sourceType: "rsu", sourceId: v.id, sellDate: "2026-11-15", shares: 4, sellPrice: 7 }])).toEqual({ amount: 40, since: "2026-10-30" });
  });
  it("marks no sell-to-cover or pre-tracking sales, but still subtracts them", () => {
    const v = confirmed("z", "2026-10-01", 10, 0);
    const late = mkAward({ id: "late", vests: [v] });
    const h = ownedValueHistory([late], [], [
      { id: "c", sourceType: "rsu", sourceId: v.id, sellDate: "2026-10-01", shares: 3, sellPrice: 40, cover: true },
      { id: "b", sourceType: "rsu", sourceId: v.id, sellDate: "2026-10-01", shares: 2, sellPrice: 0, beforeTracking: true },
    ], prices);
    expect(h.points[0]).toMatchObject({ shares: 5, events: [{ kind: "vest", shares: 10 }] });
  });
  it("lists each symbol's close, keeping one sold out only on the point of its sale", () => {
    const a = confirmed("a", "2026-10-01", 10, 0);
    const other = mkAward({ id: "other", symbol: "OTHR", vests: [confirmed("o", "2026-10-01", 4, 0)] });
    const quotes = [{ date: "2026-10-30", close: 7 }, { date: "2026-11-30", close: 8 }, { date: "2026-12-01", close: 9 }];
    const h = ownedValueHistory([mkAward({ id: "acme", vests: [a] }), other], [], [{ id: "s", sourceType: "rsu", sourceId: a.id, sellDate: "2026-11-15", shares: 10, sellPrice: 50 }], {
      ...prices,
      OTHR: { ...prices.ACME!, quotes },
    });
    expect(h.points.map((p) => p.holdings)).toEqual([
      [{ symbol: "ACME", shares: 10, close: 40 }, { symbol: "OTHR", shares: 4, close: 7 }],
      [{ symbol: "ACME", shares: 0, close: 44 }, { symbol: "OTHR", shares: 4, close: 8 }],
      [{ symbol: "OTHR", shares: 4, close: 9 }],
    ]);
  });
  it("is empty with nothing owned", () => {
    expect(ownedValueHistory([awardB], [], [], prices)).toEqual({ points: [], unpriced: [], dayChange: null });
  });
});

describe("nextVest", () => {
  it("adds up the awards vesting on the earliest date, with a per-award line", () => {
    const n = nextVest([awardA, awardB], ctx())!;
    expect(n.date).toBe("2027-03-01");
    expect(n.totalShares).toBe(130);
    expect(n.totalValue).toBe(5720);
    expect(n.daysAway).toBe(89);
    expect(n.lines).toEqual([
      { awardId: "A-1001", symbol: "ACME", shares: 100, value: 4400 },
      { awardId: "acme-g2", symbol: "ACME", shares: 30, value: 1320 },
    ]);
  });
  it("respects the leave date and returns null when nothing is left", () => {
    expect(nextVest([awardA], ctx({ leaveDate: "2026-12-31" }))).toBeNull();
    expect(nextVest([], ctx())).toBeNull();
  });
  it("has a null total value when a price is missing", () => {
    expect(nextVest([{ ...awardB, symbol: "NOPE" }], ctx())!.totalValue).toBeNull();
  });
});

describe("upcomingEvents", () => {
  it("lists later vests, expected ESPP purchases and qualifying dates, soonest first, skipping the next-vest date", () => {
    const ev = upcomingEvents([awardA, awardB], [offeringX], ctx());
    expect(ev.map((e) => [e.date, e.kind])).toEqual([
      ["2027-03-15", "vest"],
      ["2027-04-30", "purchase"],
      ["2027-05-01", "qualifies"],
      ["2027-09-01", "vest"],
      ["2028-03-01", "vest"],
      ["2029-03-01", "vest"],
    ]);
    expect(ev[0]).toMatchObject({ symbol: "ACME", ref: "A-1001", shares: 50, daysAway: 103 });
    expect(ev[2]).toMatchObject({ ref: "2024-11-01", shares: 10 });
  });
  it("applies the limit and the leave date", () => {
    expect(upcomingEvents([awardA, awardB], [offeringX], ctx(), 2)).toHaveLength(2);
    expect(upcomingEvents([awardA, awardB], [offeringX], ctx({ leaveDate: "2027-04-01" })).map((e) => e.kind)).toEqual(["vest", "qualifies"]);
  });
});

describe("eventTimeline", () => {
  it("lays out marks and wash windows from 30 days back to six months ahead", () => {
    const t = eventTimeline([awardA, awardB], [offeringX], ctx());
    expect([t.start, t.end]).toEqual(["2026-11-02", "2027-06-02"]);
    const [lane] = t.lanes;
    expect(t.lanes).toHaveLength(1);
    // Same-day vests of two awards merge; the 2026-11-01 vest is before the range.
    expect(lane!.marks.map((m) => [m.date, m.kind, m.shares])).toEqual([
      ["2026-11-02", "qualifies", 5],
      ["2027-03-01", "vest", 130],
      ["2027-03-15", "vest", 50],
      ["2027-04-30", "purchase", 12],
      ["2027-05-01", "qualifies", 10],
    ]);
    // 2026-11-01 vest window ends yesterday; the spring vests and purchase join into one.
    expect(lane!.wash.map((w) => [w.from, w.to])).toEqual([
      ["2026-11-02", "2026-12-01"],
      ["2027-01-30", "2027-05-30"],
    ]);
    expect(lane!.washNow).toBeNull();
    expect(lane!.washNext).toMatchObject({ from: "2027-01-30" });
  });
  it("reports the window today is in and applies the leave date", () => {
    const t = eventTimeline([awardA, awardB], [offeringX], { ...ctx({ leaveDate: "2027-03-10" }), today: "2026-11-20" });
    expect(t.lanes[0]!.washNow).toMatchObject({ from: "2026-10-02", to: "2026-12-01" });
    expect(t.lanes[0]!.marks.map((m) => m.kind)).toEqual(["vest", "qualifies", "vest", "qualifies"]);
    expect(t.lanes[0]!.wash.at(-1)).toMatchObject({ from: "2027-01-30", to: "2027-03-31" });
  });
});

describe("cumulativeSeries", () => {
  const rows = unvestedRows([awardA, awardB], ctx()).rows;
  it("All: steps up on each vest date from 0 on today, merging same-day vests", () => {
    const s = cumulativeSeries(rows, "All", TODAY);
    expect(s.map((p) => [p.date, p.shares])).toEqual([
      [TODAY, 0],
      ["2027-03-01", 130],
      ["2027-03-15", 180],
      ["2027-09-01", 280],
      ["2028-03-01", 380],
      ["2029-03-01", 430],
    ]);
    expect(s[1]!.value).toBe(5720);
    expect(s.at(-1)!.value).toBe(430 * 44);
  });
  it("3M cuts at today + 3 months (inclusive) and a range with no vest is a flat zero line", () => {
    expect(cumulativeSeries(rows, "3M", TODAY).map((p) => [p.date, p.shares])).toEqual([
      [TODAY, 0],
      ["2027-03-01", 130],
      ["2027-03-02", 130],
    ]);
    expect(cumulativeSeries(rows.slice(3), "3M", TODAY)).toEqual([
      { date: TODAY, shares: 0, value: 0 },
      { date: "2027-03-02", shares: 0, value: 0 },
    ]);
  });
  it("6M, 1Y, 2Y, 3Y and 4Y cut off at today + N months and extend the last step to the range end", () => {
    expect(cumulativeSeries(rows, "6M", TODAY).map((p) => [p.date, p.shares])).toEqual([
      [TODAY, 0],
      ["2027-03-01", 130],
      ["2027-03-15", 180],
      ["2027-06-02", 180],
    ]);
    expect(cumulativeSeries(rows, "6M", TODAY).length).toBe(4);
    expect(cumulativeSeries(rows, "1Y", TODAY).at(-1)).toMatchObject({ date: "2027-12-02", shares: 280 });
    expect(cumulativeSeries(rows, "2Y", TODAY).at(-1)).toMatchObject({ date: "2028-12-02", shares: 380 });
    expect(cumulativeSeries(rows, "3Y", TODAY).at(-1)).toMatchObject({ date: "2029-12-02", shares: 430 });
    expect(cumulativeSeries(rows, "4Y", TODAY).at(-1)).toMatchObject({ date: "2030-12-02", shares: 430 });
  });
  it("is just the start point when there is nothing to vest", () => {
    expect(cumulativeSeries([], "All", TODAY)).toEqual([{ date: TODAY, shares: 0, value: 0 }]);
  });
});

describe("esppStatus and esppRows", () => {
  it("qualifies on the qualifying date and counts the days before it", () => {
    expect(esppStatus("2026-12-02", TODAY)).toEqual({ qualified: true, daysLeft: 0, label: "Qualified" });
    expect(esppStatus("2026-12-01", TODAY).qualified).toBe(true);
    expect(esppStatus("2026-12-03", TODAY)).toEqual({ qualified: false, daysLeft: 1, label: "Not yet (1 day)" });
    expect(esppStatus("2027-12-02", TODAY).label).toBe("Not yet (365 days)");
  });
  it("builds a row per non-skipped purchase with current value, gain, qualifying date and status", () => {
    const rows = esppRows([offeringX], ctx());
    expect(rows.map((r) => r.purchase.id)).toEqual(["p2", "p1", "p3"]); // newest purchase first
    const p1 = rows.find((r) => r.purchase.id === "p1")!;
    expect(p1).toMatchObject({ currentValue: 440, gain: 100, qualifyingDate: "2027-05-01" });
    expect(p1.status!.label).toBe("Not yet (150 days)");
    const p3 = rows.find((r) => r.purchase.id === "p3")!;
    expect(p3.qualifyingDate).toBe("2026-11-02");
    expect(p3.status!.qualified).toBe(true);
  });
  it("has no qualifying date or status under tax rules none", () => {
    const rows = esppRows([offeringX], ctx({ taxRules: "none" }));
    expect(rows.every((r) => r.qualifyingDate === null && r.status === null)).toBe(true);
  });
  it("keeps expected purchases after the leave date but flags them; drops skipped; null value without price", () => {
    const withSkip: EsppOffering = { ...offeringX, purchases: [...offeringX.purchases, { ...offeringX.purchases[0]!, id: "p4", status: "skipped" }] };
    const r = esppRows([withSkip], ctx({ leaveDate: "2027-01-01" }));
    expect(r.map((x) => [x.purchase.id, x.afterLeave])).toEqual([["p2", true], ["p1", false], ["p3", false]]);
    expect(esppRows([{ ...offeringX, symbol: "NOPE" }], ctx())[0]!.gain).toBeNull();
  });
  it("leaves flagged purchases out of upcoming events", () => {
    expect(upcomingEvents([], [offeringX], ctx({ leaveDate: "2027-01-01" })).map((e) => e.key)).not.toContain("p:o1:p2");
  });
});

describe("expectedPurchases", () => {
  const f = { ...emptyEsppForm({ symbol: "", discountPct: "15", lookback: true }), offeringDate: "2026-02-01", purchases: [{ id: "a", purchaseDate: "2026-08-01", purchaseFmv: "50", price: "", shares: "10", status: "confirmed" as const }] };
  it("adds one per period, skipping existing and past dates, seeded from the latest purchase", () => {
    const rows = expectedPurchases(f, { lengthMonths: 24, everyMonths: 6, today: "2026-12-04" }, () => "n");
    expect(rows.map((r) => r.purchaseDate)).toEqual(["2027-02-01", "2027-08-01", "2028-02-01"]);
    expect(rows[0]).toMatchObject({ purchaseFmv: "50", shares: "10", status: "forecast" });
  });
  it("returns nothing for bad input", () => {
    expect(expectedPurchases({ ...f, offeringDate: "" }, { lengthMonths: 24, everyMonths: 6, today: "2026-12-04" })).toEqual([]);
    expect(expectedPurchases(f, { lengthMonths: 3, everyMonths: 6, today: "2026-12-04" })).toEqual([]);
  });
});

describe("ESPP form", () => {
  const form = () => ({
    ...emptyEsppForm({ symbol: "", discountPct: "15", lookback: true }),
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
  it("keeps Wealthfolio links and the not-tracked flag when an offering is edited", () => {
    const base = formToOffering(form(), null).value!;
    const o: EsppOffering = { ...base, purchases: [{ ...base.purchases[0]!, status: "confirmed", activityIds: ["A1"], notTracked: true }] };
    const edited = formToOffering({ ...offeringToForm(o), offeringFmv: "41" }, o).value!;
    expect(edited.purchases[0]).toMatchObject({ activityIds: ["A1"], notTracked: true, price: 34 });
  });
  it("validates", () => {
    const r = formToOffering({ ...form(), discountPct: "100", purchases: [{ id: "p", purchaseDate: "x", purchaseFmv: "", price: "", shares: "0", status: "forecast" }] }, null);
    expect(r.value).toBeUndefined();
    expect(r.errors.length).toBeGreaterThanOrEqual(3);
  });
});

describe("vestIncomeByYear", () => {
  const award = mkAward({
    id: "inc",
    vests: [
      confirmed("old", "2023-06-15", 100, 30), // more than two years back: left out
      confirmed("r", "2024-06-15", 100, 30), // recorded: 100 x 40
      { ...mkVest("s", "2025-03-01", 50, "skipped") },
      mkVest("p", "2026-12-01", 5, "awaiting-confirmation"), // past, not recorded: prior-day close 44
      mkVest("f", "2027-03-01", 10, "forecast"), // future: current price 44
      mkVest("l", "2028-03-01", 10, "forecast"), // after the leave date: kept apart
    ],
  });
  it("sums recorded, estimated and after-leave income per year from two years back, keeping empty years between", () => {
    expect(vestIncomeByYear([award], ctx({ leaveDate: "2027-12-31" }))).toEqual([
      { year: 2024, recorded: 4000, estimated: 0, afterLeave: 0, vests: 1, unpriced: 0 },
      { year: 2025, recorded: 0, estimated: 0, afterLeave: 0, vests: 0, unpriced: 0 },
      { year: 2026, recorded: 0, estimated: 220, afterLeave: 0, vests: 1, unpriced: 0 },
      { year: 2027, recorded: 0, estimated: 440, afterLeave: 0, vests: 1, unpriced: 0 },
      { year: 2028, recorded: 0, estimated: 0, afterLeave: 440, vests: 1, unpriced: 0 },
    ]);
  });
  it("counts vests with no price, and is empty without vests", () => {
    const noPrice = { ...ctx(), prices: {} };
    expect(vestIncomeByYear([award], noPrice).find((y) => y.year === 2027)).toMatchObject({ estimated: 0, vests: 1, unpriced: 1 });
    expect(vestIncomeByYear([], ctx())).toEqual([]);
  });
});

describe("symbolQuote", () => {
  it("gives name, price, currency and the change since the previous quote", () => {
    const q = symbolQuote("ACME", ctx());
    expect(q).toMatchObject({ symbol: "ACME", name: "Acme Corp", price: 44, currency: "USD", change: 4 });
    expect(q.changePct).toBeCloseTo(0.1, 10);
  });
  it("has no change for a manual price", () => {
    expect(symbolQuote("BETA", ctx({ manualPrices: { BETA: 10 } }))).toMatchObject({ price: 10, change: null, changePct: null, name: null });
  });
});

describe("withholdingBuckets", () => {
  it("names the buckets by the tax rules, unless Settings names them", () => {
    expect(withholdingBuckets(DEFAULT_SETTINGS).map((b) => b.name)).toEqual(["Federal", "State", "Other"]);
    expect(withholdingBuckets({ taxRules: "none", withholdingLabels: { incomeTax: "PAYE", social: " " } }).map((b) => b.name)).toEqual(["PAYE", "Regional", "Social"]);
    expect(parseWithholding({ incomeTaxPct: "x", regionalTaxPct: "0", socialPct: "0" }, withholdingBuckets({ taxRules: "none", withholdingLabels: { incomeTax: "PAYE" } }), false).errors).toEqual([
      "PAYE withholding must be between 0 and 100.",
    ]);
  });
});

describe("currencies", () => {
  it("uses the holding's currency for quoted symbols and Settings for manual prices", () => {
    const c = ctx({ manualCurrencies: { beta: "eur" } });
    expect([currencyFor("acme", c), currencyFor("BETA", c), currencyFor("NONE", c)]).toEqual(["USD", "EUR", null]);
    const priced = { ...c, prices: { ...prices, ACME: { ...prices.ACME!, currency: "CAD" } } };
    const data = { awards: [{ id: "a", symbol: "ACME" }, { id: "b", symbol: "BETA" }, { id: "c", symbol: "ACME" }] as Award[], offerings: [] };
    expect(trackedCurrencies(data, priced)).toEqual(["CAD", "EUR"]);
  });
});

describe("previewImport", () => {
  it("counts a valid export", async () => {
    const repo = new EquityRepository(makeKv(new MemoryStorage()), { addonId: "equity-comp" });
    await repo.saveAward({ id: "a", symbol: "X", grantDate: "2026-01-01", totalShares: 2, notes: "", vests: [{ id: "v", vestDate: "2027-01-01", shares: 2, status: "forecast", estFmv: 1, estSharesWithheld: 0, estNetShares: 2, activityIds: [] }] });
    const p = previewImport(await repo.exportJson());
    expect(p).toMatchObject({ ok: true, awards: 1, vests: 1, offerings: 0, purchases: 0, sales: 0, hasSettings: false, schemaVersion: 3 });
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

describe("formToSettings", () => {
  const plan = (over: Partial<PlanRow> = {}): PlanRow => ({ ...planToRow(PLAN), ...over });
  const form = (over: Partial<SettingsForm> = {}): SettingsForm => ({
    leave: "",
    taxRules: "us",
    labels: { incomeTax: "", regionalTax: "", social: "" },
    manual: [],
    plans: [plan()],
    rsuWindow: "5",
    esppWindow: "5",
    ...over,
  });
  it("builds settings from the fields", () => {
    const r = formToSettings(
      form({ leave: "2027-06-30", manual: [{ symbol: " acme ", price: "12.5", currency: "eur" }, { symbol: "", price: "", currency: "" }], labels: { incomeTax: " Fed ", regionalTax: "", social: "" } }),
      DEFAULT_SETTINGS,
    );
    expect(r.errors).toEqual([]);
    expect(r.value).toMatchObject({ leaveDate: "2027-06-30", manualPrices: { ACME: 12.5 }, manualCurrencies: { ACME: "EUR" }, withholdingLabels: { incomeTax: "Fed" } });
  });
  it("reports every bad field", () => {
    const r = formToSettings(form({ leave: "nope", rsuWindow: "61", manual: [{ symbol: "X", price: "-1", currency: "" }] }), DEFAULT_SETTINGS);
    expect(r.value).toBeUndefined();
    expect(r.errors).toEqual([
      "Exclude after must be a valid date.",
      'Manual price for "X" needs a symbol and a price of zero or more.',
      "RSU match window must be a whole number of days from 0 to 60.",
    ]);
  });
  it("keeps each plan's withholding and ESPP defaults; a new plan starts from the first's", () => {
    const first = plan({ withholding: { incomeTaxPct: "30", regionalTaxPct: "5", socialPct: "0" }, rounding: "floor", taxMethod: "sell-to-cover", lookback: false });
    const added = newPlanRow([first]);
    expect(added).toMatchObject({ name: "Plan 2", accountId: null, withholding: first.withholding });
    const plans = formToSettings(form({ plans: [first, { ...added, rounding: "ceil" }] }), DEFAULT_SETTINGS).value!.plans;
    expect(plans[0]).toEqual({ ...PLAN, withholding: { incomeTaxPct: 30, regionalTaxPct: 5, socialPct: 0 }, roundingRule: "floor", rsuTaxMethod: "sell-to-cover", esppLookback: false });
    expect(plans[1]).toEqual({ ...plans[0], id: added.id, name: "Plan 2", roundingRule: "ceil" });
    const bad = { incomeTaxPct: "101", regionalTaxPct: "0", socialPct: "0" };
    expect(formToSettings(form({ plans: [plan(), plan({ id: "b", name: "Sam", withholding: bad })] }), DEFAULT_SETTINGS).errors).toEqual(["Sam: Federal withholding must be between 0 and 100."]);
  });
  it("stores a plan's symbol", () => {
    expect(formToSettings(form({ plans: [plan(), plan({ id: "b", name: "Sam", symbol: " init " })] }), DEFAULT_SETTINGS).value!.plans.map((p) => p.symbol)).toEqual(["", "INIT"]);
  });
  it("needs a different name for each plan", () => {
    expect(formToSettings(form({ plans: [plan(), plan({ id: "b", name: " default plan " }), plan({ id: "c", name: " " })] }), DEFAULT_SETTINGS).errors.length).toBe(2);
  });
});

describe("recordVest", () => {
  const form = { shares: "100", fmv: "50", withheld: "30", coverPrice: "", withholding: withholdingText(PLAN.withholding) };
  it("confirms the vest, clearing the snooze", () => {
    const v = { ...mkVest("a", "2026-11-01"), status: "awaiting-confirmation" as const, snoozedUntil: "2026-12-20" };
    const r = recordVest(v, form, DEFAULT_SETTINGS, "withhold").value!;
    expect(r).toMatchObject({ status: "confirmed", withholding: PLAN.withholding });
    expect(r.snoozedUntil).toBeUndefined();
    expect(r.sellToCover).toBeUndefined();
  });
  it("keeps a sell-to-cover sale under that method, with an optional price", () => {
    const v = mkVest("a", "2026-11-01");
    expect(recordVest(v, form, DEFAULT_SETTINGS, "sell-to-cover").value!.sellToCover).toEqual({});
    expect(recordVest(v, { ...form, coverPrice: "51" }, DEFAULT_SETTINGS, "sell-to-cover").value!.sellToCover).toEqual({ price: 51 });
    expect(recordVest(v, { ...form, coverPrice: "0" }, DEFAULT_SETTINGS, "sell-to-cover").errors).toEqual(["Sale price must be more than zero, or empty to use the FMV."]);
  });
  it("rejects more withheld than actual shares", () => {
    expect(recordVest(mkVest("a", "2026-11-01"), { ...form, withheld: "101" }, DEFAULT_SETTINGS, "withhold").errors).toEqual(["Withheld shares cannot exceed actual shares."]);
  });
});

describe("recordPurchase", () => {
  const purchase = offeringX.purchases.find((p) => p.status === "forecast")!;
  it("uses the computed price when blank, else the typed one", () => {
    const computed = recordPurchase(offeringX, purchase, { shares: "10", fmv: "40", price: "" }).value!;
    expect(computed.price).toBe(paidPrice(offeringX, 40));
    expect(recordPurchase(offeringX, purchase, { shares: "3", fmv: "40", price: "33.333" }).value).toMatchObject({ price: 33.333, totalPaid: 100, status: "confirmed" });
  });
  it("needs shares, FMV and a price", () => {
    expect(recordPurchase(offeringX, purchase, { shares: "0", fmv: "", price: "" }).errors).toEqual(["Shares must be more than zero.", "Purchase FMV must be more than zero.", "Price paid must be more than zero."]);
  });
});
