import { describe, expect, it } from "vitest";
import { accountIdOf, buildTaxSnapshot, DEFAULT_SETTINGS, EquityRepository, forecastVestEvent, normalizeSettings, type Award, type Settings } from "../src/index.js";
import { MemoryKv } from "./kv.js";

const BASE = DEFAULT_SETTINGS.plans[0]!;
const SAM = { ...BASE, id: "sam", name: "Sam", accountId: "acc-2" };
const FIRST = { ...BASE, id: "default", name: "Default Plan", accountId: "acc-1" };
const SETTINGS: Settings = { ...DEFAULT_SETTINGS, plans: [FIRST, SAM, { ...BASE, id: "p3", name: "Second job", accountId: null }] };
const award = (id: string, planId?: string): Award => ({ id, ...(planId ? { planId } : {}), symbol: "ACME", grantDate: "2025-01-01", totalShares: 10, notes: "", vests: [forecastVestEvent({ id: `${id}v`, vestDate: "2026-09-01", shares: 10 }, 50, 22, "nearest")] });

describe("plans", () => {
  it("a record without a plan, or with a deleted one, is in the first; each plan has its own account", () => {
    expect([{}, { planId: "sam" }, { planId: "p3" }, { planId: "gone" }].map((r) => accountIdOf(r, SETTINGS))).toEqual(["acc-1", "acc-2", null, "acc-1"]);
  });
  it("the tax snapshot uses each plan's withholding for vests without their own", () => {
    const plans = [FIRST, { ...SAM, withholding: { incomeTaxPct: 37, regionalTaxPct: 0, socialPct: 0 } }];
    const s = buildTaxSnapshot({ awards: [award("m"), award("s", "sam")], offerings: [], sales: [], settings: { ...SETTINGS, plans }, year: 2026, today: "2026-01-01", priceOn: () => 50, currencyOf: () => "USD" });
    expect(s.vests.map((v) => v.withholdingPct.incomeTaxPct)).toEqual([22, 37]);
  });
  it("stored settings without plans, or with damaged ones, still load", () => {
    const first = DEFAULT_SETTINGS.plans[0];
    expect(normalizeSettings({ plans: "x" }).plans).toEqual([first]);
    expect(normalizeSettings({ plans: [null, { name: "no id" }, { id: "a" }] }).plans).toEqual([first, { ...BASE, id: "a", name: "a", accountId: null }]);
  });
  it("settings from before plans become the first plan, their withholding and ESPP defaults every plan's", () => {
    const s = normalizeSettings({ defaultAccountId: "acc-1", leaveDate: "2026-06-30", tickers: { ACME: ["ACME.L"] } });
    expect([s.plans, s.leaveDate]).toEqual([[FIRST], "2026-06-30"]);
    const old = { withholding: { incomeTaxPct: 30 }, roundingRule: "floor", rsuTaxMethod: "sell-to-cover", esppLookback: false };
    const own = { ...BASE, ...old, withholding: { incomeTaxPct: 30, regionalTaxPct: 0, socialPct: 0 } };
    // Also for plans stored before they had these fields; a plan's own value wins.
    const mixed = normalizeSettings({ ...old, esppRefundOnLeave: true, plans: [{ id: "sam", name: "Sam", roundingRule: "ceil" }] });
    expect(mixed.plans).toEqual([own, { ...own, id: "sam", name: "Sam", roundingRule: "ceil" }]);
    expect(Object.keys(old).filter((k) => k in mixed)).toEqual([]);
    expect(normalizeSettings({ roundingRule: "bad", esppLookback: "x" }).plans).toEqual([BASE]);
    expect(["defaultAccountId", "tickers"].filter((k) => k in s)).toEqual([]);
    expect(normalizeSettings(s)).toEqual(s);
  });
  it("a merge import keeps the plans of the records it keeps; replace does not", async () => {
    const repo = new EquityRepository(new MemoryKv());
    await repo.saveSettings(SETTINGS);
    const other = await new EquityRepository(new MemoryKv()).exportAll();
    const bundle = { ...other, settings: { ...DEFAULT_SETTINGS, plans: [FIRST, { ...SAM, name: "Renamed" }] } };
    await repo.importAll(bundle, { mode: "merge" });
    expect((await repo.getSettings()).plans.map((p) => p.name)).toEqual(["Default Plan", "Renamed", "Second job"]);
    await repo.importAll(bundle);
    expect((await repo.getSettings()).plans.length).toBe(2);
  });
});
