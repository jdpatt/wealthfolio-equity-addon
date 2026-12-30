import { describe, expect, it } from "vitest";
import { DEFAULT_SETTINGS, normalizeActivity, type AccountActivity, type Award, type SaleEvent, type Settings, type StockSplit, type VestEvent } from "equity-core";
import { accountMismatches, accountParts, ackKey, allActivities, decideSplit, joinViews, recordsByAccount } from "../src/accountViews";
import { todoItems } from "../src/lotsView";
import { emptyAwardForm, emptyEsppForm, planDefaults, switchPlan, unvestedRows, withholdingForPlan, formToAward, awardToForm } from "../src/viewModel";

// SYNTHETIC data: two people, both with fictional issuer "ACME", each with an own account.
const SETTINGS: Settings = { ...DEFAULT_SETTINGS, plans: [{ ...DEFAULT_SETTINGS.plans[0]!, accountId: "acc-1" }, { ...DEFAULT_SETTINGS.plans[0]!, id: "sam", name: "Sam", accountId: "acc-2" }] };
const award = (id: string, shares: number, over: Partial<VestEvent> = {}, planId?: string): Award => ({
  id,
  ...(planId ? { planId } : {}),
  symbol: "ACME",
  grantDate: "2024-01-01",
  totalShares: shares,
  notes: "",
  vests: [{ id: `${id}-v`, vestDate: "2025-03-15", shares, status: "confirmed", estFmv: 50, estSharesWithheld: 0, estNetShares: shares, actualShares: shares, actualFmv: 50, actualSharesWithheld: 0, activityIds: [], ...over }],
});
const act = (id: string, type: string, date: string, quantity: number, over: Partial<AccountActivity> = {}): AccountActivity => ({ id, type, symbol: "ACME", date, quantity, unitPrice: 50, ...over });
const split = (id: string, date = "2025-08-01") => act(id, "SPLIT", date, 0, { ratio: 2 });
const early = (id: string) => act(id, "BUY", "2024-01-02", 1); // history starts before every lot

const build = (awards: Award[], acts: Record<string, AccountActivity[]>, settings = SETTINGS, sales: SaleEvent[] = []) => {
  const parts = accountParts(recordsByAccount({ awards, offerings: [], sales }, settings), (id) => acts[id ?? ""]?.map((a) => normalizeActivity(a, settings.splits)) ?? null, settings, () => 100, "2026-01-01");
  return { parts, view: joinViews(parts, settings) };
};

describe("records by account", () => {
  it("puts records without a plan, or with a deleted one, in the first plan's account, first", () => {
    const r = recordsByAccount({ awards: [award("s", 1, {}, "sam"), award("m", 1), award("x", 1, {}, "gone")], offerings: [], sales: [] }, SETTINGS);
    expect(r.map((a) => [a.accountId, a.records.awards.map((x) => x.id)])).toEqual([["acc-1", ["m", "x"]], ["acc-2", ["s"]]]);
  });
  it("plans that share an account are matched together", () => {
    const joint = { ...SETTINGS, plans: [{ ...SETTINGS.plans[0]!, accountId: null }] };
    expect(recordsByAccount({ awards: [award("m", 1), award("s", 1, {}, "sam")], offerings: [], sales: [] }, joint).length).toBe(1);
  });
  it("sales go with their lot; without records the default account is still listed", () => {
    const sale = { id: "x", sourceType: "rsu", sourceId: "s-v", sellDate: "2025-05-01", shares: 1, sellPrice: 1 } as SaleEvent;
    expect(recordsByAccount({ awards: [award("m", 1), award("s", 1, {}, "sam")], offerings: [], sales: [sale] }, SETTINGS).map((a) => a.records.sales.length)).toEqual([0, 1]);
    expect(recordsByAccount({ awards: [], offerings: [], sales: [] }, SETTINGS).map((a) => a.accountId)).toEqual(["acc-1"]);
  });
});

describe("matching per account", () => {
  it("never links one person's lot to the other's deposit", () => {
    const awards = [award("m", 70, { activityIds: ["mine"] }), award("s", 50, {}, "sam")];
    const mine = [early("e1"), act("mine", "TRANSFER_IN", "2025-03-15", 70), act("buy", "BUY", "2025-03-16", 50)];
    expect(build(awards, { "acc-1": mine, "acc-2": [early("e2")] }).view.autoLinks).toEqual([]);
    expect(build(awards, { "acc-1": mine, "acc-2": [early("e2"), act("sams", "TRANSFER_IN", "2025-03-15", 50)] }).view.autoLinks).toEqual([{ lotKeys: ["rsu:s-v"], activityId: "sams" }]);
  });
  it("same-day vests of two accounts are two deliveries", () => {
    const { view } = build([award("m", 70), award("s", 30, {}, "sam")], { "acc-1": [], "acc-2": [] });
    expect(view.pending.map((p) => p.group.shares)).toEqual([70, 30]);
  });
  it("an account not read yet leaves only its own lots unknown", () => {
    const { view, parts } = build([award("m", 70), award("s", 30, {}, "sam")], { "acc-1": [early("e")] });
    expect(view.pending.map((p) => p.candidates)).toEqual([[], null]);
    expect([...view.unread]).toEqual(["rsu:s-v"]);
    expect(allActivities(parts)!.map((a) => a.id)).toEqual(["e"]);
  });
  it("held differences and accepted ones are per account and symbol", () => {
    const awards = [award("m", 70, { activityIds: ["a"] }), award("s", 30, { activityIds: ["b"] }, "sam")];
    const acts = { "acc-1": [act("a", "TRANSFER_IN", "2025-03-15", 70)], "acc-2": [act("b", "TRANSFER_IN", "2025-03-15", 30)] };
    const { parts, view } = build(awards, acts);
    const held = (id: string | null) => new Map([["ACME", id === "acc-1" ? 70 : 20]]);
    const diff = accountMismatches(parts, held, SETTINGS);
    expect(diff).toEqual([{ symbol: "ACME", addon: 30, wealthfolio: 20, accountId: "acc-2" }]);
    expect(todoItems(view, [], [], diff).map((t) => t.key)).toEqual(["reconcile:acc-2:ACME"]);
    expect([ackKey("acc-1", "ACME", SETTINGS), ackKey("acc-2", "ACME", SETTINGS)]).toEqual(["ACME", "acc-2:ACME"]);
    expect(accountMismatches(parts, held, { ...SETTINGS, reconcileAck: { "acc-2:ACME": "30|20" } })).toEqual([]);
    // An accepted difference of the default account does not hide the other's.
    expect(accountMismatches(parts, held, { ...SETTINGS, reconcileAck: { ACME: "30|20" } }).length).toBe(1);
  });
  it("a loss sale is a possible wash sale because of the other person's vest", () => {
    const sale: SaleEvent = { id: "loss", sourceType: "rsu", sourceId: "m-v", sellDate: "2025-04-01", shares: 10, sellPrice: 10 };
    const { view } = build([award("m", 70), award("s", 30, { vestDate: "2025-04-10" }, "sam")], {}, SETTINGS, [sale]);
    expect(view.washSales.get("loss")!.source).toBe("award s");
  });
});

describe("one split recorded in both accounts", () => {
  const awards = (k: number) => [award("m", 70 * k, { activityIds: ["a"] }), award("s", 30 * k, { activityIds: ["b"] }, "sam")];
  const acts = (samSplit: AccountActivity[] = [split("spB")]) => ({
    "acc-1": [act("a", "TRANSFER_IN", "2025-03-15", 70), split("spA")],
    "acc-2": [act("b", "TRANSFER_IN", "2025-03-15", 30), ...samSplit],
  });
  const applied: StockSplit = { symbol: "ACME", date: "2025-08-01", ratio: 2, activityId: "spA" };
  const held = (id: string | null) => new Map([["ACME", id === "acc-1" ? 140 : 60]]);

  it("is found once, applied once, then known in both, also when brokers date it differently", () => {
    for (const other of [split("spB"), split("spB", "2025-08-04")]) {
      const before = build(awards(1), acts([other]));
      expect(before.view.newSplits).toEqual([applied]);
      expect(decideSplit(before.parts, applied, held, SETTINGS)).toBe("apply");
      const after = build(awards(2), acts([other]), { ...SETTINGS, splits: [applied] });
      expect([after.view.newSplits, after.view.removedSplits]).toEqual([[], []]);
      expect(after.parts[0]!.activities![0]!.quantity).toBe(140);
      expect(accountMismatches(after.parts, held, { ...SETTINGS, splits: [applied] })).toEqual([]);
    }
  });
  it("is decided from the accounts that record it", () => {
    const { parts } = build(awards(1), acts([]));
    expect(decideSplit(parts, applied, (id) => new Map([["ACME", id === "acc-1" ? 140 : 30]]), SETTINGS)).toBe("apply");
    expect(decideSplit(parts, applied, () => null, SETTINGS)).toBe("unknown");
    // Not before every account with the stock is read.
    const unread = parts.map((p) => (p.accountId === "acc-2" ? { ...p, activities: null } : p));
    expect(decideSplit(unread, applied, (id) => new Map([["ACME", id === "acc-1" ? 140 : 30]]), SETTINGS)).toBe("unknown");
  });
  it("is taken back only when no account has it, and never while an account is unread", () => {
    const s = { ...SETTINGS, splits: [applied] };
    const a = acts();
    const gone1 = { ...a, "acc-1": a["acc-1"].slice(0, 1) };
    expect(build(awards(2), gone1, s).view.removedSplits).toEqual([]);
    expect(build(awards(2), { ...gone1, "acc-2": a["acc-2"].slice(0, 1) }, s).view.removedSplits).toEqual([applied]);
    expect(build(awards(2), { "acc-1": gone1["acc-1"] }, s).view.removedSplits).toEqual([]);
  });
});

describe("a sale whose vest was deleted", () => {
  it("stays with the account that has its activity", () => {
    const sale = { id: "x", sourceType: "rsu", sourceId: "gone-v", sellDate: "2025-05-01", shares: 5, sellPrice: 60, activityId: "sell" } as SaleEvent;
    const acts = { "acc-1": [early("e1")], "acc-2": [early("e2"), act("sell", "SELL", "2025-05-01", 5)] };
    const { view, parts } = build([award("m", 70), award("s", 30, {}, "sam")], acts, SETTINGS, [sale]);
    expect([view.staleSales, view.mapping!.needsMapping, parts.map((p) => p.records.sales.length)]).toEqual([[], [], [0, 1]]);
  });
});

describe("new records take their plan's defaults", () => {
  const offering = (id: string, over: object) => ({ id, symbol: "ACME", offeringDate: "2025-01-01", offeringFmv: 10, discountPct: 15, lookback: true, purchases: [], ...over });
  const data = {
    awards: [award("m", 1), { ...award("s", 1, {}, "sam"), symbol: "OLD" }],
    offerings: [offering("o1", { planId: "sam", symbol: "INIT", offeringDate: "2024-06-01", discountPct: 10, lookback: true }), offering("o0", { planId: "sam", symbol: "OLD", offeringDate: "2023-06-01" })],
    settings: { ...SETTINGS, plans: [SETTINGS.plans[0]!, { ...SETTINGS.plans[1]!, esppLookback: false }] },
  };
  const of = (id: string) => planDefaults(id, data);
  it("lookback from the plan, symbol and discount from its newest records", () => {
    expect(of("default")).toEqual({ symbol: "ACME", discountPct: "15", lookback: true });
    expect(of("sam")).toEqual({ symbol: "INIT", discountPct: "10", lookback: false });
    expect(planDefaults("sam", { awards: [], offerings: [], settings: data.settings })).toEqual({ symbol: "", discountPct: "15", lookback: false });
  });
  it("symbol from the plan itself when set, whatever its records say", () => {
    const [first, sam] = data.settings.plans as [Settings["plans"][0], Settings["plans"][0]];
    const plans = [{ ...first, symbol: "VTI" }, { ...sam, symbol: "NVDA" }];
    const at = (id: string) => planDefaults(id, { ...data, settings: { ...SETTINGS, plans } });
    expect(switchPlan(emptyAwardForm(at("default").symbol), "sam", at).symbol).toBe("NVDA");
    expect(switchPlan({ ...emptyEsppForm(at("sam")), planId: "sam" }, "default", at).symbol).toBe("VTI");
  });
  it("switching plan replaces untouched fields only", () => {
    expect(switchPlan(emptyEsppForm(of("default")), "sam", of)).toMatchObject({ planId: "sam", symbol: "INIT", discountPct: "10", lookback: false });
    expect(switchPlan({ ...emptyEsppForm(of("default")), symbol: "XYZ", discountPct: "5" }, "sam", of)).toMatchObject({ symbol: "XYZ", discountPct: "5", lookback: false });
    const a = switchPlan(emptyAwardForm("ACME"), "sam", of);
    expect([a.symbol, "lookback" in a]).toEqual(["INIT", false]);
  });
});

describe("awards of different plans", () => {
  const future = { status: "forecast" as const, vestDate: "2026-09-15" };
  const awards = [award("m", 70, future), award("s", 30, { ...future, vestDate: "2026-06-15" }, "sam")];
  const ctx = { today: "2026-01-01", prices: {}, settings: SETTINGS };
  it("share the one exclude-after date", () => {
    const at = (leaveDate: string | null) => unvestedRows(awards, { ...ctx, settings: { ...SETTINGS, leaveDate } }).rows.map((r) => r.award.id);
    expect([at(null), at("2026-06-30"), at("2026-01-31")]).toEqual([["s", "m"], ["s"], []]);
  });
  it("withholding starts at the plan's; only a changed bucket is stored, and a plan change moves the rest", () => {
    const pct = (incomeTaxPct: number) => ({ incomeTaxPct, regionalTaxPct: 5, socialPct: 0 });
    const settings = { ...SETTINGS, plans: [{ ...SETTINGS.plans[0]!, withholding: pct(22) }, { ...SETTINGS.plans[1]!, withholding: pct(37) }] };
    const c = { ...ctx, settings };
    const form = awardToForm(awards[0]!, settings);
    expect(form.withholding).toEqual({ incomeTaxPct: "22", regionalTaxPct: "5", socialPct: "0" });
    expect("withholding" in formToAward(form, awards[0]!, c).value!).toBe(false);
    const edited = { ...form, withholding: { ...form.withholding, regionalTaxPct: "9" } };
    expect(formToAward(edited, awards[0]!, c).value!.withholding).toEqual({ regionalTaxPct: 9 });
    const moved = { ...edited, planId: "sam", withholding: withholdingForPlan(edited.withholding, pct(22), pct(37)) };
    expect(formToAward(moved, awards[0]!, c).value!.withholding).toEqual({ regionalTaxPct: 9 });
  });
  it("editing an award keeps its plan", () => {
    expect(formToAward(awardToForm(awards[1]!, SETTINGS), awards[1]!, ctx).value!.planId).toBe("sam");
    expect("planId" in formToAward(awardToForm(awards[0]!, SETTINGS), awards[0]!, ctx).value!).toBe(false);
  });
});
