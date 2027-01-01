import { createElement } from "react";
import { renderToString } from "react-dom/server";
import i18n from "i18next";
import { initReactI18next } from "react-i18next";
import { beforeAll, describe, expect, it } from "vitest";
import { EquityRepository, type SaleEvent } from "equity-core";
import { makeKv } from "../src/kv";
import { runBoot } from "../src/boot";
import { PriceService, type Runtime } from "../src/runtime";
import { HIDDEN, setHidden, shown } from "../src/format";
import { AwardsTab } from "../src/ui/AwardsTab";
import { EsppTab } from "../src/ui/EsppTab";
import { ActivityTab } from "../src/ui/ActivityTab";
import { LotStatus } from "../src/ui/lotStatus";
import type { Sync } from "../src/ui/sync";
import { lotsView, todoItems } from "../src/lotsView";
import { needsInput } from "../src/viewModel";
import { OverviewTab } from "../src/ui/OverviewTab";
import type { Openers, OverviewProps } from "../src/ui/types";
import { resolveAll } from "../src/prices";
import acme from "../fixtures/acme-demo.json?raw";
import { MemoryStorage } from "./helpers";

const TODAY = "2026-12-02";

beforeAll(async () => {
  // @wealthfolio/ui components call useTranslation(); give them an instance so SSR does not warn.
  await i18n.use(initReactI18next).init({ lng: "en", resources: { en: {} }, interpolation: { escapeValue: false } });
});

const html = (c: unknown, p: unknown) => renderToString(createElement(c as never, p as never)).replace(/<!-- -->/g, "");

async function props(): Promise<OverviewProps> {
  const repo = new EquityRepository(makeKv(new MemoryStorage()), { addonId: "equity-comp" });
  await repo.importAll(acme);
  await runBoot(repo, TODAY);
  const [awards, offerings, settings] = [await repo.listAwards(), await repo.listOfferings(), await repo.getSettings()];
  const prices = resolveAll(
    { ACME: { symbol: "ACME", assetId: null, quotes: [], status: "missing", lookupFailed: false, currency: null } },
    settings.manualPrices,
  );
  const runtime = { repo, today: () => TODAY, bootError: null, prices: new PriceService({} as never), listAccounts: async () => [], activities: {} as never, addonId: "equity-comp", setAwaiting: () => {}, log: () => {}, toast: { success: () => {}, error: () => {}, info: () => {}, warning: () => {} }, navigate: async () => {}, holdings: async () => [], onPortfolioUpdated: () => () => {}, hideValues: { get: () => false, set: async () => {} } } as Runtime;
  const open: Openers = { editAward: () => {}, deleteAward: () => {}, editOffering: () => {}, deleteOffering: () => {} };
  const data = { awards, offerings, settings, sales: [] };
  const view = lotsView(data, null, () => null, TODAY);
  const noopFn = () => {};
  const sync: Sync = {
    view,
    activities: null,
    accounts: [{ state: "none" }],
    accountName: () => null,
    canLog: () => false,
    reading: false,
    busy: false,
    todos: todoItems(view, needsInput(awards, TODAY), ["Choose the account your vested and ESPP shares arrive in."]),
    reviewOpen: true,
    setReviewOpen: noopFn,
    read: noopFn,
    openSettings: noopFn,
    openAccount: noopFn,
    openActivity: noopFn,
    recordVest: noopFn,
    snoozeVest: noopFn,
    skipVest: noopFn,
    editBeforeHistory: noopFn,
    linkGroup: noopFn,
    chooseLink: noopFn,
    recordPurchase: noopFn,
    skipPurchase: noopFn,
    acceptDifference: noopFn,
    openSplit: noopFn,
    noteSplit: noopFn,
    dropLink: noopFn,
    unmapSale: noopFn,
    log: noopFn,
    pickLots: noopFn,
    markReceived: noopFn,
    setNotTracked: noopFn,
    lotActions: () => [],
    dialogs: null,
  };
  return { data, prices, pricing: { today: TODAY, prices, settings }, today: TODAY, runtime, open, sync };
}

/** Server-render smoke test: each tab renders from the synthetic ACME fixture and shows its landmarks. */
describe("hidden values", () => {
  it("Overview shows no amount or share count while hidden", async () => {
    setHidden(true);
    try {
      const out = html(OverviewTab, await props());
      expect(out).toContain(HIDDEN);
      expect(out).not.toMatch(/\$\d/);
      expect(out).not.toMatch(/\d shares/);
    } finally {
      setHidden(false);
    }
  });
});

describe("dialogs while hidden", () => {
  it("dialog formatters still show values", () => {
    setHidden(true);
    try {
      expect([shown.fmtShares(78), shown.fmtPrice(12.5), shown.fmtCurrency(1234.5)]).toEqual(["78", "12.50", "$1,234.50"]);
    } finally {
      setHidden(false);
    }
  });
});

describe("tab render smoke", () => {
  it("Overview: needs-input cards, equity donut card, breakdown table, next vest", async () => {
    const out = html(OverviewTab, await props());
    expect(out).toMatch(/\d+ items need your attention/);
    expect(out).toContain("Record actuals");
    expect(out).toContain("Vesting");
    expect(out).toContain(">Overview<");
    expect(out).toContain("Current price of ACME"); // quote chip (no quote in the fixture)
    for (const label of ["Total owned", "ESPP shares", "Vested award shares", "Total unvested", "Unvested RSUs"]) expect(out).toContain(label);
    expect(out).toContain("Next vest");
    expect(out).toContain("Award ID A-1001");
    expect(out).toContain("Coming up");
    expect(out).toContain("Timeline");
    expect(out).toContain("Vest income by year");
    expect(out).toMatch(/wash window/i);
    expect(out).toMatch(/xcludes \d+ vests? after/); // the fixture sets a date and has later vests
    expect(out).not.toContain("What-if");
  });

  it("Overview: value over time shows the owned shares' change since the previous close, unless hidden", async () => {
    const p = await props();
    const quotes = [
      { date: "2090-01-02", close: 40 },
      { date: "2090-01-03", close: 44 },
    ];
    const prices = { ACME: { ...p.prices.ACME!, quotes, source: "quote" as const, currency: "USD" } };
    const withQuotes = { ...p, prices, pricing: { ...p.pricing, prices } };
    expect(html(OverviewTab, withQuotes)).toContain("since Jan 2, 2090");
    setHidden(true);
    try {
      expect(html(OverviewTab, withQuotes)).not.toContain("since Jan 2, 2090");
    } finally {
      setHidden(false);
    }
  });

  it("Awards: unvested total, chart controls, month-grouped table with the required columns", async () => {
    const out = html(AwardsTab, await props());
    expect(out).not.toContain("Unvested total"); // the chart lives on the Overview tab
    expect(out).not.toContain("Future vesting details");
    for (const c of ["Vested shares", "Unvested shares", "Award date", "Symbol", "Award ID"]) expect(out).toContain(c);
    expect(out).toContain("A-1001");
    expect(out).toContain("Actions for award A-1001");
    // Each award's schedule starts collapsed behind a toggle.
    expect(out).toContain("Show vesting schedule for award A-1001");
    expect(out).toContain('aria-expanded="false"');
    expect(out).not.toContain("Vesting date");
  });

  it("Overview: review list asks for the account and lists deliveries not in Wealthfolio", async () => {
    const out = html(OverviewTab, await props());
    expect(out).toContain(["Choose the account your vested and ESPP shares arrive in."]);
    expect(out).toContain("Open Settings");
    expect(out).toContain("Not in Wealthfolio");
    expect(out).toContain("Choose the equity account first");
  });

  it("Awards: vested shares table with held, gain and status", async () => {
    const out = html(AwardsTab, await props());
    for (const h of ["Vested shares", "Vest date", "Received", "Held", "FMV at vest", "Held value", "Long-term from", "Status"]) expect(out).toContain(h);
  });

  it("Status: a linked lot shows one link button per Wealthfolio activity", async () => {
    const p = await props();
    const row = p.sync.view.rows[0]!;
    expect(html(LotStatus, { row, sync: p.sync })).not.toContain("Open the linked");
    const linked = { ...row, lot: { ...row.lot, activityIds: ["w-1", "w-2"] } };
    expect(html(LotStatus, { row: linked, sync: p.sync }).match(/aria-label="Open the linked Wealthfolio activity"/g)).toHaveLength(2);
  });

  it("Awards and ESPP: fully sold lots are hidden by default", async () => {
    const p = await props();
    const sales: SaleEvent[] = p.sync.view.lots.map((l, i) => ({ id: `s${i}`, sourceType: l.type, sourceId: l.sourceId, sellDate: TODAY, shares: l.shares, sellPrice: 50 }));
    const data = { ...p.data, sales };
    const sold = { ...p, data, sync: { ...p.sync, view: lotsView(data, null, () => null, TODAY) } };
    const awards = html(AwardsTab, sold);
    expect(awards).toContain("Hide sold (");
    expect(awards).toContain("Every vest is sold or moved out.");
    const espp = html(EsppTab, sold);
    expect(espp).toContain("Hide sold (");
    expect(html(EsppTab, p)).not.toContain("Hide sold");
  });

  it("Activity: received rows with filters, newest first", async () => {
    const out = html(ActivityTab, await props());
    expect(out).toContain("Received, sold and moved");
    expect(out).toContain('aria-label="Equity activity"');
    expect(out).toContain("RSU vest");
    expect(out).toContain("Moved out");
    // A vest's Gain cell shows its value at vest, uncolored.
    const vestRow = out.split("<tr").find((r) => r.includes("RSU vest"))!;
    const gainCell = vestRow.split("<td").at(-2)!;
    expect(gainCell).toMatch(/\$[\d,]+\.\d{2}/);
    expect(gainCell).not.toMatch(/text-success|text-destructive/);
  });

  it("ESPP: purchases table with status badges, and no sell-now-vs-wait panel", async () => {
    const out = html(EsppTab, await props());
    for (const c of ["Purchase date", "Offering date", "Shares", "Held", "Subscription price", "Purchase FMV", "Purchase price", "Amount paid", "Current value", "Gain", "Qualifying date", "Status"]) expect(out).toContain(c);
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
