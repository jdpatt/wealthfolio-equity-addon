import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { EquityRepository, type Settings } from "equity-core";
import { makeKv } from "../src/kv";
import { runBoot } from "../src/boot";
import { PriceService, type Runtime } from "../src/runtime";
import { AwardsTab } from "../src/ui/AwardsTab";
import { DataTab } from "../src/ui/DataTab";
import { EsppTab } from "../src/ui/EsppTab";
import { OverviewTab } from "../src/ui/OverviewTab";
import { SettingsTab } from "../src/ui/SettingsTab";
import type { Actions, TabProps } from "../src/ui/types";
import { WhatIfTab } from "../src/ui/WhatIfTab";
import { resolveAll } from "../src/prices";
import acme from "../fixtures/acme-demo.json?raw";
import { MemoryStorage } from "./helpers";

const TODAY = "2026-12-02";

/** Server-render smoke test: every tab renders from the ACME fixture without throwing. */
describe("tab render smoke", () => {
  it("renders all tabs with the ACME fixture and shows the expected landmarks", async () => {
    const repo = new EquityRepository(makeKv(new MemoryStorage()), { addonId: "equity-comp" });
    await repo.importAll(acme);
    await runBoot(repo, TODAY);
    const [awards, offerings, settings] = [await repo.listAwards(), await repo.listOfferings(), await repo.getSettings()];
    const prices = resolveAll(
      { ACME: { symbol: "ACME", assetId: null, quotes: [], status: "missing", lookupFailed: false, cachedAt: null, cachedQuotes: [] } },
      settings.manualPrices,
    );
    const runtime = { repo, today: () => TODAY, bootError: null, prices: new PriceService({} as never), listAccounts: async () => [], listGoals: async () => [], setAwaiting: () => {}, log: () => {} } as Runtime;
    const noop = async () => {};
    const actions: Actions = { saveAward: noop, deleteAward: noop, saveOffering: noop, deleteOffering: noop, saveSettings: noop as (s: Settings) => Promise<void>, replaceVest: noop, reload: noop, refreshPrices: noop };
    const props: TabProps = { data: { awards, offerings, settings }, prices, pricing: { today: TODAY, prices, settings }, today: TODAY, actions, runtime };

    const html = (c: unknown, p: unknown) => renderToString(createElement(c as never, p as never)).replace(/<!-- -->/g, "");
    const overview = html(OverviewTab, props);
    expect(overview).toContain("Needs your input (3)");
    expect(overview).toContain("Record actuals");
    expect(overview).toContain("Not yet");
    expect(overview).toContain("Skip");
    expect(overview).toContain("Upcoming vests");
    expect(overview).toContain("excludes");
    expect(overview).toContain("later version");

    expect(html(AwardsTab, props)).toContain("Add award");
    const espp = html(EsppTab, props);
    expect(espp).toContain("Sell now vs wait");
    expect(espp).toContain("Qualifying date");
    expect(html(WhatIfTab, props)).toContain("Expected equity income by year");
    expect(html(SettingsTab, props)).toContain("Save settings");
    expect(html(DataTab, { runtime, actions })).toContain("Repair index");
  });
});
