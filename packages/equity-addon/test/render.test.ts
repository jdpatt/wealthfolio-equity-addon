import { createElement } from "react";
import { renderToString } from "react-dom/server";
import i18n from "i18next";
import { initReactI18next } from "react-i18next";
import { beforeAll, describe, expect, it } from "vitest";
import { EquityRepository, type Settings } from "equity-core";
import { makeKv } from "../src/kv";
import { runBoot } from "../src/boot";
import { PriceService, type Runtime } from "../src/runtime";
import { AwardsTab } from "../src/ui/AwardsTab";
import { EsppTab } from "../src/ui/EsppTab";
import { OverviewTab } from "../src/ui/OverviewTab";
import type { Actions, Openers, TabProps } from "../src/ui/types";
import { resolveAll } from "../src/prices";
import acme from "../fixtures/acme-demo.json?raw";
import { MemoryStorage } from "./helpers";

const TODAY = "2026-12-02";

beforeAll(async () => {
  // @wealthfolio/ui components call useTranslation(); give them an instance so SSR does not warn.
  await i18n.use(initReactI18next).init({ lng: "en", resources: { en: {} }, interpolation: { escapeValue: false } });
});

const html = (c: unknown, p: unknown) => renderToString(createElement(c as never, p as never)).replace(/<!-- -->/g, "");

async function props(): Promise<TabProps> {
  const repo = new EquityRepository(makeKv(new MemoryStorage()), { addonId: "equity-comp" });
  await repo.importAll(acme);
  await runBoot(repo, TODAY);
  const [awards, offerings, settings] = [await repo.listAwards(), await repo.listOfferings(), await repo.getSettings()];
  const prices = resolveAll(
    { ACME: { symbol: "ACME", assetId: null, quotes: [], status: "missing", lookupFailed: false, cachedAt: null, cachedQuotes: [] } },
    settings.manualPrices,
  );
  const runtime = { repo, today: () => TODAY, bootError: null, prices: new PriceService({} as never), listAccounts: async () => [], setAwaiting: () => {}, log: () => {} } as Runtime;
  const noop = async () => {};
  const actions: Actions = { saveAward: noop, deleteAward: noop, saveOffering: noop, deleteOffering: noop, saveSettings: noop as (s: Settings) => Promise<void>, replaceVest: noop, reload: noop, refreshPrices: noop };
  const open: Openers = { editAward: () => {}, deleteAward: () => {}, editOffering: () => {}, deleteOffering: () => {} };
  return { data: { awards, offerings, settings }, prices, pricing: { today: TODAY, prices, settings }, today: TODAY, actions, runtime, open };
}

/** Server-render smoke test: each tab renders from the synthetic ACME fixture and shows its landmarks. */
describe("tab render smoke", () => {
  it("Overview: needs-input cards, equity donut card, breakdown table, next vest", async () => {
    const out = html(OverviewTab, await props());
    expect(out).toContain("Needs your input (3)");
    expect(out).toContain("Record actuals");
    expect(out).toContain("Not yet");
    expect(out).toContain("Skip");
    expect(out).toContain("Equity today");
    expect(out).toContain("ACME ·"); // current price chip
    for (const label of ["Total owned", "ESPP shares", "Vested award shares", "Total unvested", "Unvested RSUs"]) expect(out).toContain(label);
    expect(out).toContain("Next vest");
    expect(out).toContain("Award ID A-1001");
    expect(out).toContain("Coming up");
    expect(out).toContain("after leave date"); // the fixture sets a leave date and has later vests
    expect(out).not.toContain("What-if");
  });

  it("Awards: unvested total, chart controls, month-grouped table with the required columns", async () => {
    const out = html(AwardsTab, await props());
    expect(out).toContain("Unvested total");
    for (const t of ["Shares", "Market value", "3M", "6M", "1Y", "2Y", "3Y", "All"]) expect(out).toContain(t);
    for (const c of ["Vested shares", "Unvested shares", "Vesting date", "Quantity", "Current market value", "Award date", "Symbol", "Award ID", "Type"]) expect(out).toContain(c);
    expect(out).toContain("RSU");
    expect(out).toContain("A-1001");
    expect(out).toMatch(/(January|February|March|April|May|June|July|August|September|October|November|December) 20\d\d/);
    expect(out).toContain("Actions for award A-1001");
  });

  it("ESPP: purchases table with status badges, and no sell-now-vs-wait panel", async () => {
    const out = html(EsppTab, await props());
    for (const c of ["Purchase date", "Offering date", "Shares", "Subscription price", "Purchase FMV", "Purchase price", "Amount paid", "Current value", "Gain", "Qualifying date", "Status"]) expect(out).toContain(c);
    expect(out).toMatch(/Qualified|Not yet \(\d+ days?\)/);
    expect(out).not.toContain("Sell now vs wait");
  });

  it("ESPP: an offering saved with no purchases still shows, with its actions", async () => {
    const p = await props();
    const empty = { id: "off-empty", symbol: "NEWCO", offeringDate: "2026-12-16", offeringFmv: 50, discountPct: 15, lookback: true, purchases: [] };
    const out = html(EsppTab, { ...p, data: { ...p.data, offerings: [...p.data.offerings, empty] } });
    expect(out).toContain("No purchases");
    expect(out).toContain("Edit the offering to add its purchases.");
    expect(out).toContain("Actions for NEWCO offering of 2026-12-16");
  });
});
