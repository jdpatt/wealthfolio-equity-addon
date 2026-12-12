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
import { awardLabel, buildTaxSnapshot, coverSales, DEFAULT_SETTINGS, type Award, type EsppOffering } from "equity-core";
import { refreshPricesFromRepo, type Runtime } from "../runtime";
import { createActions } from "../store";
import type { PriceMap } from "../prices";
import { setFormat, setHidden } from "../format";
import { currencyFor, trackedSymbols, describeError, fmvFor, needsInput, trackedCurrencies, type PricingCtx } from "../viewModel";
import { AwardDialog } from "./AwardDialog";
import { AwardsTab } from "./AwardsTab";
import { EsppDialog } from "./EsppDialog";
import { ActivityTab } from "./ActivityTab";
import { EsppTab } from "./EsppTab";
import { OverviewTab } from "./OverviewTab";
import { Notice } from "./parts";
import { SettingsDialog } from "./SettingsDialog";
import { useSync } from "./sync";
import type { Data, Openers } from "./types";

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
      await refreshPricesFromRepo(runtime.repo, runtime.prices, runtime.log);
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

  const actions = useMemo(() => createActions(runtime, { load, refreshPrices, saved: setFlash }), [runtime, load, refreshPrices]);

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
  const tabProps = data && pricing ? { data, pricing, open, sync } : null;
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
        {!tabProps ? (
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
              <OverviewTab {...tabProps} prices={prices} today={today} runtime={runtime} />
            </TabsContent>
            <TabsContent value="awards" className="pt-4">
              <AwardsTab {...tabProps} />
            </TabsContent>
            <TabsContent value="espp" className="pt-4">
              <EsppTab {...tabProps} />
            </TabsContent>
            <TabsContent value="activity" className="pt-4">
              <ActivityTab {...tabProps} />
            </TabsContent>
          </Tabs>
        )}
      </PageContent>

      {/* Settings stays reachable when storage is unreadable, so a backup can be imported. */}
      <SettingsDialog open={settingsOpen} onClose={() => setSettingsOpen(false)} settings={data?.settings ?? DEFAULT_SETTINGS} actions={actions} runtime={runtime} taxSnapshot={taxSnapshot}
        symbols={data ? trackedSymbols(data) : []}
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
