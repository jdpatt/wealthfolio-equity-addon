import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Award, EsppOffering, Settings } from "equity-core";
import { collectSymbols, type Runtime } from "../runtime";
import type { PriceMap } from "../prices";
import { describeError, needsInput, type PricingCtx } from "../viewModel";
import { AwardsTab } from "./AwardsTab";
import { DataTab } from "./DataTab";
import { EsppTab } from "./EsppTab";
import { Message, S, TabPanel, Tabs, type TabDef } from "./kit";
import { OverviewTab } from "./OverviewTab";
import { SettingsTab } from "./SettingsTab";
import type { Actions, Data } from "./types";
import { WhatIfTab } from "./WhatIfTab";

type TabId = "overview" | "awards" | "espp" | "whatif" | "settings" | "data";
const TABS: readonly TabDef<TabId>[] = [
  { id: "overview", label: "Overview" },
  { id: "awards", label: "Awards" },
  { id: "espp", label: "ESPP" },
  { id: "whatif", label: "What-if" },
  { id: "settings", label: "Settings" },
  { id: "data", label: "Data" },
];

export function App({ runtime }: { runtime: Runtime }) {
  const [tab, setTab] = useState<TabId>("overview");
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState<string | null>(runtime.bootError);
  const [prices, setPrices] = useState<PriceMap>(runtime.prices.get());
  const [priceBusy, setPriceBusy] = useState(false);
  const dataRef = useRef<Data | null>(null);
  const today = runtime.today();

  const publish = useCallback(
    (d: Data) => {
      dataRef.current = d;
      setData(d);
      runtime.setAwaiting(needsInput(d.awards, runtime.today()).length);
    },
    [runtime],
  );

  const load = useCallback(async (): Promise<Data | null> => {
    try {
      const [awards, offerings, settings] = await Promise.all([runtime.repo.listAwards(), runtime.repo.listOfferings(), runtime.repo.getSettings()]);
      const d: Data = { awards, offerings, settings };
      publish(d);
      setError(null);
      return d;
    } catch (e) {
      const msg = describeError(e);
      runtime.log(`load failed: ${msg}`);
      setError(msg);
      return null;
    }
  }, [runtime, publish]);

  const refreshPrices = useCallback(async () => {
    setPriceBusy(true);
    try {
      const { symbols, manual } = await collectSymbols(runtime.repo);
      await runtime.prices.refresh(symbols, manual);
    } catch (e) {
      runtime.log(`price refresh failed: ${describeError(e)}`);
    } finally {
      setPriceBusy(false);
    }
  }, [runtime]);

  useEffect(() => {
    const off = runtime.prices.subscribe(setPrices);
    void load().then((d) => {
      if (d) void refreshPrices();
    });
    return off;
  }, [runtime, load, refreshPrices]);

  const actions = useMemo<Actions>(() => {
    const afterWrite = async (refresh: boolean) => {
      await load();
      if (refresh) void refreshPrices();
    };
    return {
      async saveAward(a: Award) {
        await runtime.repo.saveAward(a);
        await afterWrite(true);
      },
      async deleteAward(id: string) {
        await runtime.repo.deleteAward(id);
        await afterWrite(false);
      },
      async saveOffering(o: EsppOffering) {
        await runtime.repo.saveOffering(o);
        await afterWrite(true);
      },
      async deleteOffering(id: string) {
        await runtime.repo.deleteOffering(id);
        await afterWrite(false);
      },
      async saveSettings(s: Settings) {
        await runtime.repo.saveSettings(s);
        runtime.prices.reresolve(s.manualPrices);
        await afterWrite(false);
      },
      async replaceVest(awardId, vestId, next) {
        const award = await runtime.repo.getAward(awardId);
        if (!award) throw new Error(`Award ${awardId} no longer exists`);
        await runtime.repo.saveAward({ ...award, vests: award.vests.map((v) => (v.id === vestId ? next : v)) });
        await afterWrite(false);
      },
      async reload() {
        await afterWrite(true);
      },
      refreshPrices,
    };
  }, [runtime, load, refreshPrices]);

  const pricing: PricingCtx | null = data ? { today, prices, settings: data.settings } : null;
  const notices = data ? Object.values(prices).filter((p) => p.notice) : [];

  return (
    <div style={S.page}>
      <h1 style={S.h1}>Equity compensation</h1>
      {error ? (
        <Message kind="error">
          <strong>Could not read stored equity data.</strong> {error}
          <div style={S.muted}>
            Nothing was changed. If the data is damaged, open the Data tab to import a backup, or use Repair index.
          </div>
        </Message>
      ) : null}
      <Tabs tabs={TABS} active={tab} onChange={setTab} />
      {notices.map((p) => (
        <Message key={p.symbol} kind="notice">
          {p.notice}
        </Message>
      ))}
      {priceBusy ? <div style={S.muted}>Looking up quotes...</div> : null}
      <TabPanel label={TABS.find((t) => t.id === tab)!.label}>
        {tab === "data" ? (
          <DataTab runtime={runtime} actions={actions} />
        ) : !data || !pricing ? (
          error ? null : <div role="status">Loading...</div>
        ) : (
          <TabBody tab={tab} data={data} prices={prices} pricing={pricing} today={today} actions={actions} runtime={runtime} />
        )}
      </TabPanel>
    </div>
  );
}

function TabBody(p: {
  tab: Exclude<TabId, "data">;
  data: Data;
  prices: PriceMap;
  pricing: PricingCtx;
  today: string;
  actions: Actions;
  runtime: Runtime;
}) {
  const props = { data: p.data, prices: p.prices, pricing: p.pricing, today: p.today, actions: p.actions, runtime: p.runtime };
  switch (p.tab) {
    case "overview":
      return <OverviewTab {...props} />;
    case "awards":
      return <AwardsTab {...props} />;
    case "espp":
      return <EsppTab {...props} />;
    case "whatif":
      return <WhatIfTab {...props} />;
    case "settings":
      return <SettingsTab {...props} />;
  }
}
