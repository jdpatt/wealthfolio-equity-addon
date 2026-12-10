import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  Button,
  buttonVariants,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  Icons,
  Page,
  PageContent,
  PageHeader,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  useLocalizationSettings,
} from "@wealthfolio/ui";
import { applyAllocation, applySplit, attachActivity, buildTaxSnapshot, coverSales, detachActivity, setCoverActivity, setNotTracked, toActivityBasis, yearOf, DEFAULT_SETTINGS, type ActivityPlanRow, type Award, type EsppOffering, type Settings, type StockSplit, wealthfolioTickers } from "equity-core";
import { logDeliveries } from "../activities";
import { collectSymbols, type Runtime } from "../runtime";
import type { PriceMap } from "../prices";
import { setFormat, setHidden } from "../format";
import { awardLabel, currencyFor, describeError, fmvFor, needsInput, trackedCurrencies, type PricingCtx } from "../viewModel";
import { AwardDialog } from "./AwardDialog";
import { AwardsTab } from "./AwardsTab";
import { EsppDialog } from "./EsppDialog";
import { ActivityTab } from "./ActivityTab";
import { EsppTab } from "./EsppTab";
import { OverviewTab } from "./OverviewTab";
import { Notice } from "./parts";
import { SettingsDialog } from "./SettingsDialog";
import { useSync } from "./sync";
import type { Actions, Data, Openers } from "./types";

type TabId = "overview" | "awards" | "espp" | "activity";
const SUBTITLE = "RSU vests and ESPP purchases, estimated at the current share price";

type Confirm = { kind: "award"; item: Award } | { kind: "offering"; item: EsppOffering } | null;

export function App({ runtime }: { runtime: Runtime }) {
  const [tab, setTab] = useState<TabId>("overview");
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState<string | null>(runtime.bootError);
  const [prices, setPrices] = useState<PriceMap>(runtime.prices.get());
  const [priceBusy, setPriceBusy] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [awardDlg, setAwardDlg] = useState<{ open: boolean; award: Award | null }>({ open: false, award: null });
  const [esppDlg, setEsppDlg] = useState<{ open: boolean; offering: EsppOffering | null }>({ open: false, offering: null });
  const [confirm, setConfirm] = useState<Confirm>(null);
  const [confirmErr, setConfirmErr] = useState<string | null>(null);
  const [flash, setFlash] = useState<string | null>(null);
  const [hidden, setHiddenState] = useState(() => runtime.hideValues.get());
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
      const [awards, offerings, settings, sales] = await Promise.all([runtime.repo.listAwards(), runtime.repo.listOfferings(), runtime.repo.getSettings(), runtime.repo.listSales()]);
      // Sell-to-cover sales are derived from their vests and joined to the stored sales here.
      const d: Data = { awards, offerings, settings, sales: [...sales, ...coverSales(awards)] };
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
      const { symbols, manual, tickers } = await collectSymbols(runtime.repo);
      await runtime.prices.refresh(symbols, manual, tickers);
    } catch (e) {
      runtime.log(`price refresh failed: ${describeError(e)}`);
    } finally {
      setPriceBusy(false);
    }
  }, [runtime]);

  const toggleHidden = () => {
    const next = !hidden;
    setHiddenState(next);
    runtime.hideValues.set(next).catch((e) => runtime.log(`hide-values setting not saved: ${describeError(e)}`));
  };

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
    type Records = { awards: Award[]; offerings: EsppOffering[] };
    /** Applies `fn` to the stored awards and offerings, saving only the records that changed. */
    const update = async (fn: (r: Records) => Records) => {
      const [awards0, offerings0] = await Promise.all([runtime.repo.listAwards(), runtime.repo.listOfferings()]);
      const next = fn({ awards: awards0, offerings: offerings0 });
      for (let i = 0; i < next.awards.length; i++) if (JSON.stringify(next.awards[i]) !== JSON.stringify(awards0[i])) await runtime.repo.saveAward(next.awards[i]!);
      for (let i = 0; i < next.offerings.length; i++) if (JSON.stringify(next.offerings[i]) !== JSON.stringify(offerings0[i])) await runtime.repo.saveOffering(next.offerings[i]!);
    };
    const sameSplit = (a: StockSplit, b: StockSplit) => a.symbol === b.symbol && a.date === b.date && a.ratio === b.ratio && a.activityId === b.activityId;
    /** Rewrites awards, offerings and stored sales for a split (or its inverse). */
    const rescale = async (split: StockSplit) => {
      const out = applySplit({ awards: await runtime.repo.listAwards(), offerings: await runtime.repo.listOfferings(), sales: await runtime.repo.listSales() }, split);
      await update(() => ({ awards: out.awards, offerings: out.offerings }));
      if (out.sales.length) await runtime.repo.upsertSales(out.sales);
    };
    /** Adds (or removes) activity ids on the vests/purchases behind each lot key. */
    const attach = (links: readonly { lotKeys: readonly string[]; activityId: string }[], op = attachActivity) =>
      update((r) => links.reduce((acc, l) => op(acc.awards, acc.offerings, l.lotKeys, l.activityId), r));
    return {
      async applyLotChanges({ link = [], unlink = [], sales = [], covers = [] }) {
        if (link.length) await attach(link);
        if (covers.length) await update((r) => ({ ...r, awards: setCoverActivity(r.awards, covers) }));
        if (unlink.length) await attach(unlink, detachActivity);
        if (sales.length) await runtime.repo.upsertSales(sales);
        await afterWrite(false);
      },
      async logToWealthfolio(account, plan) {
        // The plan is in today's shares; Wealthfolio gets each activity in the shares of its own date.
        const settings = await runtime.repo.getSettings();
        const toWealthfolio = (r: ActivityPlanRow) => ({ ...toActivityBasis(r, settings.splits ?? []), symbol: wealthfolioTickers(settings.tickers, r.symbol)[0]! });
        const results = await logDeliveries(runtime.activities, account, plan.map(toWealthfolio), runtime.addonId);
        // Deliveries link to their lots; a sell-to-cover SELL links to its vest's cover sale.
        await attach(results.filter((r, i) => r.activityId && !plan[i]!.coverOf).map((r) => ({ lotKeys: r.lotKeys, activityId: r.activityId! })));
        const covers = results.flatMap((r, i) => (r.activityId && plan[i]!.coverOf ? [{ vestId: plan[i]!.coverOf!, activityId: r.activityId }] : []));
        if (covers.length) await update((r) => ({ ...r, awards: setCoverActivity(r.awards, covers) }));
        await afterWrite(false);
        return results;
      },
      async sellInWealthfolio(account, row) {
        if (row.activityType !== "SELL" || row.lotKeys.length !== 1) throw new Error("A sale is written from one lot");
        const settings = await runtime.repo.getSettings();
        const [r] = await logDeliveries(runtime.activities, account, [{ ...toActivityBasis(row, settings.splits ?? []), symbol: wealthfolioTickers(settings.tickers, row.symbol)[0]! }], runtime.addonId);
        if (!r?.activityId) throw new Error(`The sale was not written to ${account.name}: ${r?.error ?? "no activity returned"}`);
        const sale = { id: r.activityId, type: "SELL", symbol: row.symbol, date: row.date, quantity: row.quantity, unitPrice: row.unitPrice, comment: row.comment };
        await runtime.repo.upsertSales(applyAllocation(sale, [{ lotKey: row.lotKeys[0]!, shares: row.quantity }]));
        await afterWrite(false);
        return r.activityId;
      },
      async applySplit(split) {
        const settings = await runtime.repo.getSettings();
        const same = (s: StockSplit) => (split.activityId ? s.activityId === split.activityId : !s.activityId && s.symbol === split.symbol && s.date === split.date && s.ratio === split.ratio);
        const all = settings.splits ?? [];
        if (all.some((s) => same(s) && !s.undone)) throw new Error(`This ${split.symbol} split of ${split.date} is already applied`);
        const { undone: _u, ...active } = split;
        if (!active.recordOnly) await rescale(active);
        await runtime.repo.saveSettings({ ...settings, splits: [...all.filter((s) => !same(s)), active].sort((a, b) => (a.date < b.date ? -1 : 1)) });
        await afterWrite(false);
      },
      async undoSplit(split) {
        const settings = await runtime.repo.getSettings();
        if (split.undone) return;
        if (!split.recordOnly) await rescale({ ...split, ratio: 1 / split.ratio });
        // Kept as undone, so a split Wealthfolio still has is not applied again automatically.
        await runtime.repo.saveSettings({
          ...settings,
          splits: (settings.splits ?? []).map((s) => (sameSplit(s, split) ? { ...s, undone: true as const } : s)),
        });
        await afterWrite(false);
      },
      async forgetSplit(split) {
        const settings = await runtime.repo.getSettings();
        if (!split.undone && !split.recordOnly) await rescale({ ...split, ratio: 1 / split.ratio });
        await runtime.repo.saveSettings({ ...settings, splits: (settings.splits ?? []).filter((s) => !sameSplit(s, split)) });
        await afterWrite(false);
      },
      async setNotTracked(keys, on) {
        await update((r) => setNotTracked(r.awards, r.offerings, keys, on));
        await afterWrite(false);
      },
      async removeSale(sale) {
        await runtime.repo.deleteSale(yearOf(sale.sellDate), sale.id);
        await afterWrite(false);
      },
      async unmapSale(activityId, sellDate) {
        await runtime.repo.deleteSalesForActivity(activityId, sellDate);
        // A sell-to-cover sale stays (it is part of the vest); only its link to the SELL goes.
        await update((r) => ({
          ...r,
          awards: setCoverActivity(r.awards, r.awards.flatMap((a) => a.vests.filter((v) => v.sellToCover?.activityId === activityId).map((v) => ({ vestId: v.id, activityId: null })))),
        }));
        await afterWrite(false);
      },
      async saveAward(a: Award) {
        await runtime.repo.saveAward(a);
        await afterWrite(true);
        setFlash(`Saved award ${awardLabel(a)}.`);
      },
      async deleteAward(id: string) {
        await runtime.repo.deleteAward(id);
        await afterWrite(false);
      },
      async saveOffering(o: EsppOffering) {
        await runtime.repo.saveOffering(o);
        await afterWrite(true);
        setFlash(`Saved ESPP offering ${o.symbol} (${o.offeringDate}).`);
      },
      async deleteOffering(id: string) {
        await runtime.repo.deleteOffering(id);
        await afterWrite(false);
      },
      async saveSettings(s: Settings) {
        const before = await runtime.repo.getSettings();
        await runtime.repo.saveSettings(s);
        if (JSON.stringify(before.tickers ?? {}) !== JSON.stringify(s.tickers ?? {})) {
          // A ticker changed: the price may come from another holding now.
          const { symbols, manual, tickers } = await collectSymbols(runtime.repo);
          await runtime.prices.refresh(symbols, manual, tickers).catch((e) => runtime.log(`price refresh failed: ${describeError(e)}`));
        } else runtime.prices.reresolve(s.manualPrices);
        await afterWrite(false);
        setFlash("Settings saved.");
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

  const open = useMemo<Openers>(
    () => ({
      editAward: (award) => setAwardDlg({ open: true, award }),
      deleteAward: (item) => {
        setConfirmErr(null);
        setConfirm({ kind: "award", item });
      },
      editOffering: (offering) => setEsppDlg({ open: true, offering }),
      deleteOffering: (item) => {
        setConfirmErr(null);
        setConfirm({ kind: "offering", item });
      },
    }),
    [],
  );

  const doDelete = async () => {
    if (!confirm) return;
    try {
      if (confirm.kind === "award") await actions.deleteAward(confirm.item.id);
      else await actions.deleteOffering(confirm.item.id);
      setFlash(confirm.kind === "award" ? `Deleted award ${awardLabel(confirm.item)}.` : `Deleted offering ${confirm.item.symbol}.`);
      setConfirm(null);
    } catch (e) {
      setConfirmErr(describeError(e));
    }
  };

  const pricing: PricingCtx | null = useMemo(() => (data ? { today, prices, settings: data.settings } : null), [data, prices, today]);
  const taxSnapshot = useMemo(
    () =>
      data && pricing
        ? (year: number) =>
            JSON.stringify(
              buildTaxSnapshot({
                awards: data.awards,
                offerings: data.offerings,
                sales: data.sales,
                settings: data.settings,
                year,
                today,
                priceOn: (symbol, date) => fmvFor(symbol, date, pricing).fmv,
                currencyOf: (symbol) => currencyFor(symbol, pricing),
              }),
              null,
              2,
            )
        : null,
    [data, pricing, today],
  );
  const openSettings = useCallback(() => setSettingsOpen(true), []);
  const sync = useSync({ data, pricing, today, actions, runtime, openSettings });
  const notices = data ? Object.values(prices).filter((p) => p.notice) : [];
  // Amounts show in the tracked symbols' currency, in Wealthfolio's formatting locale. Set before any child renders.
  const { locale } = useLocalizationSettings();
  const currencies = useMemo(() => (data && pricing ? trackedCurrencies(data, pricing) : []), [data, pricing]);
  setFormat(locale, currencies[0]);
  setHidden(hidden);

  const headerActions = (
    <>
      <Button variant="outline" size="icon" onClick={toggleHidden} aria-pressed={hidden} aria-label={hidden ? "Show values" : "Hide values"} title={hidden ? "Show values" : "Hide values"}>
        {hidden ? <Icons.Eye className="size-4" aria-hidden="true" /> : <Icons.EyeOff className="size-4" aria-hidden="true" />}
      </Button>
      {tab === "awards" ? (
        <Button onClick={() => open.editAward(null)}>
          <Icons.Plus className="size-4" aria-hidden="true" />
          Add award
        </Button>
      ) : tab === "espp" ? (
        <Button onClick={() => open.editOffering(null)}>
          <Icons.Plus className="size-4" aria-hidden="true" />
          Add ESPP
        </Button>
      ) : (
        <Button variant="outline" onClick={() => void refreshPrices()} disabled={priceBusy}>
          <Icons.Refresh className="size-4" aria-hidden="true" />
          {priceBusy ? "Refreshing..." : "Refresh prices"}
        </Button>
      )}
      <DropdownMenu>
        <DropdownMenuTrigger className={buttonVariants({ variant: "outline", size: "icon" })} aria-label="More actions">
          <Icons.MoreVertical className="size-4" aria-hidden="true" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem
            onClick={() => {
              setTab("overview");
              sync.setReviewOpen(true);
            }}
          >
            <Icons.ListChecks className="size-4" />
            Review Wealthfolio items
          </DropdownMenuItem>
          {sync.account.state === "ok" ? (
            <DropdownMenuItem onClick={sync.openAccount}>
              <Icons.ExternalLink className="size-4" />
              Open {sync.account.account.name}
            </DropdownMenuItem>
          ) : null}
          <DropdownMenuItem onClick={() => sync.openSplit(null)}>
            <Icons.Split className="size-4" />
            Record a stock split...
          </DropdownMenuItem>
          <DropdownMenuItem onClick={() => setSettingsOpen(true)}>
            <Icons.Settings className="size-4" />
            Settings
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </>
  );

  return (
    <Page>
      <PageHeader heading="Equity" text={SUBTITLE} actions={headerActions} />
      <PageContent>
        {error ? (
          <Notice kind="error">
            <strong>Could not read stored equity data.</strong> {error} Nothing was changed. If the data is damaged, open Settings from the ⋮ menu to import a backup, or use Repair index on its Data tab.
          </Notice>
        ) : null}
        {flash ? <Notice kind="success">{flash}</Notice> : null}
        {sync.msg ? <Notice kind={sync.msg.kind}>{sync.msg.text}</Notice> : null}
        {notices.map((p) => (
          <Notice key={p.symbol} kind="warning">
            {p.notice}
          </Notice>
        ))}
        {currencies.length > 1 ? (
          <Notice kind="warning">
            Your symbols are priced in different currencies ({currencies.join(", ")}). Amounts show in {currencies[0]}, and totals add them without converting.
          </Notice>
        ) : null}
        {!data || !pricing ? (
          error ? null : <div role="status">Loading...</div>
        ) : (
          <Tabs value={tab} onValueChange={(v) => setTab(v as TabId)}>
            <TabsList>
              <TabsTrigger value="overview">Overview</TabsTrigger>
              <TabsTrigger value="awards">Awards</TabsTrigger>
              <TabsTrigger value="espp">ESPP</TabsTrigger>
              <TabsTrigger value="activity">Activity</TabsTrigger>
            </TabsList>
            <TabsContent value="overview" className="pt-4">
              <OverviewTab data={data} prices={prices} pricing={pricing} today={today} actions={actions} runtime={runtime} open={open} sync={sync} />
            </TabsContent>
            <TabsContent value="awards" className="pt-4">
              <AwardsTab data={data} prices={prices} pricing={pricing} today={today} actions={actions} runtime={runtime} open={open} sync={sync} />
            </TabsContent>
            <TabsContent value="espp" className="pt-4">
              <EsppTab data={data} prices={prices} pricing={pricing} today={today} actions={actions} runtime={runtime} open={open} sync={sync} />
            </TabsContent>
            <TabsContent value="activity" className="pt-4">
              <ActivityTab data={data} prices={prices} pricing={pricing} today={today} actions={actions} runtime={runtime} open={open} sync={sync} />
            </TabsContent>
          </Tabs>
        )}
      </PageContent>

      {/* Settings stays reachable when storage is unreadable, so a backup can be imported. */}
      <SettingsDialog open={settingsOpen} onClose={() => setSettingsOpen(false)} settings={data?.settings ?? DEFAULT_SETTINGS} actions={actions} runtime={runtime} taxSnapshot={taxSnapshot}
        symbols={data ? [...new Set([...data.awards.map((a) => a.symbol), ...data.offerings.map((o) => o.symbol)])].sort() : []}
        onApplySplit={(split) => {
          setSettingsOpen(false);
          sync.openSplit(split);
        }}
      />
      {data && pricing ? (
        <>
          <AwardDialog open={awardDlg.open} award={awardDlg.award} pricing={pricing} onClose={() => setAwardDlg((d) => ({ ...d, open: false }))} onSave={actions.saveAward} />
          <EsppDialog
            open={esppDlg.open}
            offering={esppDlg.offering}
            defaultLookback={data.settings.esppLookback}
            usRules={data.settings.taxRules === "us"}
            today={today}
            onClose={() => setEsppDlg((d) => ({ ...d, open: false }))}
            onSave={actions.saveOffering}
          />
        </>
      ) : null}

      {sync.dialogs}

      <AlertDialog open={confirm != null} onOpenChange={(o) => !o && setConfirm(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{confirm?.kind === "award" ? "Delete award?" : "Delete ESPP offering?"}</AlertDialogTitle>
            <AlertDialogDescription>
              {confirm?.kind === "award"
                ? `Delete award ${awardLabel(confirm.item)} (${confirm.item.symbol}) and all ${confirm.item.vests.length} vests? This cannot be undone.`
                : confirm
                  ? `Delete the ${confirm.item.symbol} offering of ${confirm.item.offeringDate} and its ${confirm.item.purchases.length} purchases? This cannot be undone.`
                  : ""}
            </AlertDialogDescription>
          </AlertDialogHeader>
          {confirmErr ? <Notice kind="error">{confirmErr}</Notice> : null}
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={(e) => {
                e.preventDefault();
                void doDelete();
              }}
            >
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Page>
  );
}
