/**
 * Keeping the addon's vests and purchases in step with Wealthfolio: reading the equity account's
 * activities, linking or logging deliveries, mapping sales to lots, recording vests. One hook owns the
 * state and the dialogs; the Overview review list and the Awards and ESPP rows call into it.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  Badge,
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Icons,
} from "@wealthfolio/ui";
import {
  activityPlan,
  allocationNote,
  applyAllocation,
  checkAllocation,
  confirmVest,
  esppPurchasePrice,
  handSale,
  normalizeActivity,
  symbolByTicker,
  wealthfolioTickers,
  scaleLotNote,
  sellPlan,
  settleBeforeHistory,
  skipVest,
  suggestAllocation,
  WASH_SALE_DAYS,
  type AccountActivity,
  type ActivityPlanRow,
  type Allocation,
  type Award,
  type BeforeHistory,
  type DeliveryGroup,
  type EsppPurchase,
  type ISODate,
  type LinkCandidate,
  type Lot,
  type LotRow,
  type SaleEvent,
  type StockSplit,
  type WashSaleFlag,
  type VestEvent,
} from "equity-core";
import { listActivities, toAccountActivity, writableAccounts, writeLotNote, type HostAccount, type HostActivity } from "../activities";
import { fmtCurrency, fmtDate, fmtPrice, fmtShares, shown } from "../format";
import { heldMismatches, holdingLabel, lotsView, splitDecision, splitLabel, todoItems, type DuePurchase, type LotsView, type SkippedItem, type TodoItem } from "../lotsView";
import type { Runtime } from "../runtime";
import { currentPriceFor, describeError, needsInput, parseNumber, parseWithholding, snoozeVest, vestRow, withholdingFor, withholdingBuckets, withholdingText, type PricingCtx, type WithholdingText } from "../viewModel";
import type { MenuAction } from "./menus";
import { ErrorList, Field, Notice, SelectField, SwitchField, submitOnEnter } from "./parts";
import type { Actions, Data } from "./types";

export type AccountState =
  | { state: "loading" }
  | { state: "none" }
  | { state: "unusable"; name: string }
  | { state: "ok"; account: HostAccount }
  | { state: "error"; message: string };

type Msg = { kind: "success" | "error" | "warning"; text: string };

export interface Sync {
  view: LotsView;
  /** null until the account's activities have been read. */
  activities: AccountActivity[] | null;
  account: AccountState;
  reading: boolean;
  busy: boolean;
  msg: Msg | null;
  /** Everything needing the owner, in display order. */
  todos: TodoItem[];
  /** Review list expanded on the Overview. */
  reviewOpen: boolean;
  setReviewOpen(open: boolean): void;
  read(): void;
  openSettings(): void;
  /** Opens the equity account's page in Wealthfolio; no-op without a usable account. */
  openAccount(): void;
  /** Opens Wealthfolio's activity list pinned to one activity. */
  openActivity(activityId: string): void;
  recordVest(award: Award, vest: VestEvent): void;
  snoozeVest(award: Award, vest: VestEvent): void;
  skipVest(award: Award, vest: VestEvent): void;
  editBeforeHistory(symbol: string): void;
  linkGroup(g: DeliveryGroup, c: LinkCandidate): void;
  /** Opens the link picker for a delivery (transfers in and buys of its symbol not already linked to it). */
  chooseLink(g: DeliveryGroup): void;
  /** Records an expected ESPP purchase whose date passed: actual shares and prices. */
  recordPurchase(due: DuePurchase): void;
  /** Marks an expected ESPP purchase as not made; it moves to the hidden items. */
  skipPurchase(due: DuePurchase): void;
  /** Accepts the current difference between shares here and Wealthfolio's holding until either changes. */
  acceptDifference(symbol: string, addon: number, wealthfolio: number): void;
  /** Opens the stock split dialog, prefilled from a split found in Wealthfolio or blank. */
  openSplit(split: StockSplit | null): void;
  /** Records a split without restating the records (they are already in post-split shares). */
  noteSplit(split: StockSplit): void;
  /** Removes a link to an activity that is no longer in the equity account. */
  dropLink(lot: Lot, activityId: string): void;
  /** Removes the sale records of one Wealthfolio SELL; it is offered for mapping again if it still exists. */
  unmapSale(activityId: string, sellDate: ISODate): void;
  log(groups: DeliveryGroup[]): void;
  pickLots(sale: AccountActivity): void;
  markReceived(it: SkippedItem): void;
  /** Keys are lot keys (`rsu:<vestId>` / `espp:<purchaseId>`). */
  setNotTracked(keys: readonly string[], on: boolean, label: string): void;
  lotActions(lot: Lot): MenuAction[];
  /** Confirm, link, pick-lots, record-vest and before-history dialogs; render once. */
  dialogs: ReactNode;
}

const EMPTY: Data = { awards: [], offerings: [], settings: {} as Data["settings"], sales: [] };

export function useSync(p: {
  data: Data | null;
  pricing: PricingCtx | null;
  today: ISODate;
  actions: Actions;
  runtime: Runtime;
  openSettings: () => void;
}): Sync {
  const { actions, runtime, today, openSettings } = p;
  const data = p.data ?? EMPTY;
  const [account, setAccount] = useState<AccountState>({ state: "loading" });
  const [host, setHost] = useState<HostActivity[] | null>(null);
  const [reading, setReading] = useState(false);
  const [msg, setMsg] = useState<Msg | null>(null);
  const [busy, setBusy] = useState(false);
  const [reviewOpen, setReviewOpen] = useState(false);
  const [confirmLog, setConfirmLog] = useState<DeliveryGroup[] | null>(null);
  const [pick, setPick] = useState<AccountActivity | null>(null);
  const [linkTarget, setLinkTarget] = useState<LinkTarget | null>(null);
  const [record, setRecord] = useState<{ award: Award; vest: VestEvent } | null>(null);
  const [historyOf, setHistoryOf] = useState<string | null>(null);
  const [receive, setReceive] = useState<SkippedItem | null>(null);
  const [due, setDue] = useState<DuePurchase | null>(null);
  const [handLot, setHandLot] = useState<Lot | null>(null);
  const [sellLot, setSellLot] = useState<Lot | null>(null);
  const [splitDraft, setSplitDraft] = useState<StockSplit | "new" | null>(null);
  const [holdings, setHoldings] = useState<Map<string, number> | null>(null);

  const loaded = p.data != null;
  const accountId = data.settings.defaultAccountId;
  useEffect(() => {
    if (!loaded) return;
    let live = true;
    runtime
      .listAccounts()
      .then((all) => {
        if (!live) return;
        const a = accountId ? all.find((x) => x.id === accountId) : undefined;
        if (!a) setAccount({ state: "none" });
        else if (!writableAccounts(all).some((c) => c.id === a.id)) setAccount({ state: "unusable", name: a.name });
        else setAccount({ state: "ok", account: a });
      })
      .catch((e) => live && setAccount({ state: "error", message: describeError(e) }));
    return () => {
      live = false;
    };
  }, [runtime, accountId, loaded]);

  // Every Wealthfolio ticker of the tracked symbols (current and earlier ones).
  const tickers = data.settings.tickers;
  const symbolKey = [...new Set([...data.awards.map((a) => a.symbol), ...data.offerings.map((o) => o.symbol)].flatMap((s) => wealthfolioTickers(tickers, s)))].sort().join(",");
  const okAccount = account.state === "ok" ? account.account : null;

  const read = useCallback(async () => {
    if (!okAccount || !symbolKey) return;
    setReading(true);
    try {
      const rows: HostActivity[] = [];
      const seen = new Set<string>();
      for (const s of symbolKey.split(","))
        for (const h of await listActivities(runtime.activities, okAccount.id, s))
          if (!seen.has(h.id)) {
            seen.add(h.id);
            rows.push(h);
          }
      setHost(rows);
      // The held check is secondary: if holdings can't be read, the rest of the review still works.
      try {
        const m = new Map<string, number>();
        const bySymbol = symbolByTicker(tickers);
        for (const h of await runtime.holdings(okAccount.id)) {
          const s = bySymbol.get(h.symbol.toUpperCase()) ?? h.symbol;
          m.set(s, (m.get(s) ?? 0) + h.quantity);
        }
        setHoldings(m);
      } catch (e) {
        runtime.log(`holdings read failed: ${describeError(e)}`);
        setHoldings(null);
      }
    } catch (e) {
      setMsg({ kind: "error", text: `Could not read Wealthfolio activities: ${describeError(e)}` });
    } finally {
      setReading(false);
    }
  }, [okAccount, symbolKey, runtime, tickers]);

  useEffect(() => {
    void read();
    // Activities added, edited or deleted elsewhere in Wealthfolio show up without "Check again".
    return runtime.onPortfolioUpdated(() => void read());
  }, [read, runtime]);

  // In today's shares: activities from before an applied split are scaled up (see equity-core splits).
  const splits = data.settings.splits;
  // Under the addon's symbol (a Wealthfolio ticker maps back to it) and in today's shares.
  const activities = useMemo(() => {
    const bySymbol = symbolByTicker(tickers);
    return (
      host?.map((h) => {
        const a = toAccountActivity(h);
        return normalizeActivity({ ...a, symbol: bySymbol.get(a.symbol) ?? a.symbol }, splits ?? []);
      }) ?? null
    );
  }, [host, splits, tickers]);
  const pricing = p.pricing;
  const { linkWindowRsuDays: rsuWindow, linkWindowEsppDays: esppWindow, leaveDate, reconcileAck, taxRules } = data.settings;
  const view = useMemo(
    () => lotsView(data, activities, (s) => (pricing ? currentPriceFor(s, pricing) : null), today, { windows: { rsu: rsuWindow ?? 3, espp: esppWindow ?? 10 }, leaveDate, splits, taxRules }),
    [data, activities, pricing, today, rsuWindow, esppWindow, leaveDate, splits, taxRules],
  );
  const todos = useMemo(
    () =>
      todoItems(
        view,
        loaded ? needsInput(data.awards, today) : [],
        accountProblem(account),
        holdings && activities ? heldMismatches(view, holdings, reconcileAck ?? {}) : [],
      ),
    [view, data.awards, today, account, loaded, holdings, activities, reconcileAck],
  );

  const run = useCallback(async (fn: () => Promise<string | null>): Promise<boolean> => {
    setBusy(true);
    setMsg(null);
    try {
      const done = await fn();
      if (done) setMsg({ kind: "success", text: done });
      return true;
    } catch (e) {
      setMsg({ kind: "error", text: describeError(e) });
      return false;
    } finally {
      setBusy(false);
    }
  }, []);

  // After each read, make the links and note mappings that need no decision (addon records only).
  const autoDone = useRef<string>("");
  useEffect(() => {
    const links = view.autoLinks;
    const sales = view.mapping?.linked ?? [];
    const covers = view.mapping?.covers ?? [];
    const key = JSON.stringify([links, sales.map((x) => x.id), covers]);
    if ((links.length === 0 && sales.length === 0 && covers.length === 0) || autoDone.current === key) return;
    autoDone.current = key;
    const nSales = new Set(sales.map((x) => x.activityId)).size;
    void run(async () => {
      await actions.applyLotChanges({ link: links, sales, covers });
      const parts = [
        links.length ? `linked ${links.length} ${links.length === 1 ? "delivery" : "deliveries"} to matching Wealthfolio activities` : "",
        nSales ? `mapped ${nSales} ${nSales === 1 ? "sale" : "sales"} from lot notes` : "",
        covers.length ? `matched ${covers.length} sell-to-cover ${covers.length === 1 ? "sale" : "sales"}` : "",
      ].filter(Boolean);
      return `Automatically ${parts.join(" and ")}. Use the row's menu on the Awards or ESPP tab to unlink if one is wrong.`;
    });
  }, [view.autoLinks, view.mapping, actions, run]);

  // A split Wealthfolio has for a tracked symbol is handled once its holding shows which way the records
  // are: restated when they are still pre-split, only noted when they already are post-split. Otherwise
  // it stays in the review list for the owner. Undo is in Settings.
  const splitsDone = useRef<string>("");
  useEffect(() => {
    // A split deleted (or changed) in Wealthfolio is taken back first; a changed one then comes back as new.
    if (view.removedSplits.length) {
      const key = JSON.stringify(view.removedSplits);
      if (splitsDone.current === key) return;
      splitsDone.current = key;
      void run(async () => {
        for (const s of view.removedSplits) await actions.forgetSplit(s);
        return `Took back ${view.removedSplits.map((s) => `the ${splitLabel(s.ratio)} ${s.symbol} split of ${fmtDate(s.date)}`).join(" and ")}: it was deleted or changed in Wealthfolio.`;
      });
      return;
    }
    if (view.newSplits.length === 0 || !holdings) return;
    const key = JSON.stringify([view.newSplits, [...holdings]]);
    if (splitsDone.current === key) return;
    splitsDone.current = key;
    const decided = view.newSplits.map((s) => ({ split: s, how: splitDecision(data, view, s, holdings) })).filter((d) => d.how !== "unknown");
    if (decided.length === 0) return;
    void run(async () => {
      for (const d of decided) await actions.applySplit(d.how === "apply" ? { ...d.split, future: true } : { ...d.split, recordOnly: true });
      return decided
        .map((d) =>
          d.how === "apply"
            ? `Applied the ${splitLabel(d.split.ratio)} ${d.split.symbol} split of ${fmtDate(d.split.date)}: records before it, and unvested vests and expected purchases, are now in post-split shares, matching Wealthfolio's holding.`
            : `Noted the ${splitLabel(d.split.ratio)} ${d.split.symbol} split of ${fmtDate(d.split.date)}: your records already match Wealthfolio's post-split holding, so they were not changed.`,
        )
        .join(" ")
        .concat(" Undo in Settings if that is wrong.");
    });
  }, [view, holdings, data, actions, run]);

  const doLog = () =>
    run(async () => {
      if (!okAccount || !confirmLog) return null;
      const results = await actions.logToWealthfolio(okAccount, activityPlan(confirmLog));
      setConfirmLog(null);
      await read();
      const failed = results.filter((r) => r.error);
      if (failed.length) {
        setMsg({ kind: "error", text: `Logged ${results.length - failed.length} of ${results.length}. ${failed.map((f) => f.error).join(" ")}` });
        return null;
      }
      return `Logged ${results.length} ${results.length === 1 ? "activity" : "activities"} to ${okAccount.name}.`;
    });

  const setNotTracked = (keys: readonly string[], on: boolean, label: string) =>
    void run(async () => {
      await actions.setNotTracked(keys, on);
      return on ? `${label}: hidden from review. Restore it from the review list's hidden items.` : `${label}: back in review.`;
    });

  const byId = new Map((activities ?? []).map((a) => [a.id, a]));
  /**
   * Opens Wealthfolio's activity list pinned to one transaction. `tab=investments` is needed: without it the page
   * opens on the tab last used, and the Spending tab ignores the `activity` filter.
   */
  const goToActivity = (id: string) =>
    runtime.navigate(`/activities?tab=investments&activity=${encodeURIComponent(id)}`).catch((e) => setMsg({ kind: "error", text: `Could not open the transaction: ${describeError(e)}` }));
  const lotActions = (lot: Lot): MenuAction[] => {
    const sold = new Map<string, { date: ISODate; moved: boolean }>();
    const byHand: SaleEvent[] = [];
    for (const s of view.salesByLot.get(lot.key) ?? []) {
      if (s.beforeTracking) continue;
      if (s.activityId) sold.set(s.activityId, { date: s.sellDate, moved: s.kind === "moved" });
      else if (!s.cover) byHand.push(s);
    }
    const held = view.held.get(lot.key) ?? 0;
    const name = `${fmtDate(lot.acquired)} ${lotName(lot)}`;
    // Selling writes a SELL to the equity account, so the shares must be there: linked or in the opening position.
    const inAccount = lot.activityIds.length > 0 || view.preHistory.has(lot.key);
    return [
      ...(okAccount && inAccount && held > 0 ? [{ label: "Sell...", icon: Icons.ArrowUpRight, onClick: () => setSellLot(lot) }] : []),
      ...(() => {
        const award = lot.type === "rsu" ? data.awards.find((a) => a.id === lot.parentId) : undefined;
        const vest = award?.vests.find((v) => v.id === lot.sourceId);
        return award && vest ? [{ label: "Edit recorded vest...", onClick: () => setRecord({ award, vest }) }] : [];
      })(),
      ...(activities ? [{ label: "Link to a Wealthfolio activity...", icon: Icons.Link, onClick: () => setLinkTarget(targetOfLot(lot)) }] : []),
      ...lot.activityIds.map((id) => {
        const a = byId.get(id);
        return { label: `Go to ${a ? describeActivity(a) : "linked transaction"}`, icon: Icons.ExternalLink, onClick: () => void goToActivity(id) };
      }),
      ...[...sold].map(([id, { date, moved }]) => {
        const a = byId.get(id);
        return { label: `Go to ${a ? describeActivity(a) : `the ${fmtDate(date)} ${moved ? "transfer out" : "sale"}`}`, icon: Icons.ExternalLink, onClick: () => void goToActivity(id) };
      }),
      ...lot.activityIds.map((id) => {
        const a = byId.get(id);
        return {
          label: `Unlink ${a ? describeActivity(a) : "activity"}`,
          onClick: () =>
            void run(async () => {
              await actions.applyLotChanges({ unlink: [{ lotKeys: [lot.key], activityId: id }] });
              return `Unlinked the ${name}. Nothing changed in Wealthfolio.`;
            }),
        };
      }),
      ...[...sold].map(([activityId, { date, moved }]) => ({
        label: `Remove mapping of the ${fmtDate(date)} ${moved ? "transfer out" : "sale"}`,
        onClick: () =>
          void run(async () => {
            await actions.unmapSale(activityId, date);
            return `Removed the mapping of the ${fmtDate(date)} ${moved ? "transfer out" : "sale"}. It is unchanged in Wealthfolio.`;
          }),
      })),
      ...(held > 0 ? [{ label: "Record a sale or move not in Wealthfolio...", onClick: () => setHandLot(lot) }] : []),
      ...byHand.map((s) => ({
        label: `Remove the ${fmtDate(s.sellDate)} ${s.kind === "moved" ? "move" : "sale"} entered by hand`,
        onClick: () =>
          void run(async () => {
            await actions.removeSale(s);
            return `Removed the ${fmtDate(s.sellDate)} ${s.kind === "moved" ? "move" : "sale"} of the ${name}.`;
          }),
      })),
      ...(view.preHistory.has(lot.key) ? [{ label: "Edit shares held when the account's history starts...", onClick: () => setHistoryOf(lot.symbol) }] : []),
      ...(lot.activityIds.length === 0 && !(view.salesByLot.get(lot.key) ?? []).some((s) => s.beforeTracking)
        ? [
            lot.notTracked
              ? { label: "Track in Wealthfolio again", onClick: () => setNotTracked([lot.key], false, `The ${name}`) }
              : { label: "Don't track in Wealthfolio", onClick: () => setNotTracked([lot.key], true, `The ${name}`) },
          ]
        : []),
    ];
  };

  const historyItem = historyOf ? view.beforeHistory.find((b) => b.symbol === historyOf) : undefined;

  const dialogs = (
    <>
      <AlertDialog open={confirmLog != null} onOpenChange={(o) => !o && setConfirmLog(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Log to Wealthfolio?</AlertDialogTitle>
            <AlertDialogDescription>
              {okAccount && confirmLog
                ? `Adds ${confirmLog.length} transfer${confirmLog.length === 1 ? "" : "s"} in to ${okAccount.name}. These are real shares, so your net worth in Wealthfolio changes. You can delete them in Wealthfolio later.`
                : ""}
            </AlertDialogDescription>
          </AlertDialogHeader>
          {confirmLog ? (
            <ul className="space-y-1 text-sm">
              {confirmLog.map((g) => (
                <li key={g.id} className="tabular-nums">
                  {fmtDate(g.date)}: {shown.fmtShares(g.shares)} {g.symbol} at {shown.fmtPrice(g.unitPrice)} ({g.type === "espp" ? "ESPP purchase" : "RSU vest"})
                  {g.lots
                    .filter((l) => l.cover)
                    .map((l) => `, then a sale of ${shown.fmtShares(l.cover!.shares)} at ${shown.fmtPrice(l.cover!.price)} to cover tax`)
                    .join("")}
                </li>
              ))}
            </ul>
          ) : null}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              disabled={busy}
              onClick={(e) => {
                e.preventDefault();
                void doLog();
              }}
            >
              Log
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <LinkDialog
        target={linkTarget}
        activities={activities ?? []}
        onClose={() => setLinkTarget(null)}
        onLink={(t, a) =>
          void run(async () => {
            await actions.applyLotChanges({ link: [{ lotKeys: t.keys, activityId: a.id }] });
            setLinkTarget(null);
            return `Linked the ${t.title} to ${describeActivity(a)}.`;
          })
        }
      />

      <PickLotsDialog
        sale={pick}
        view={view}
        onClose={() => setPick(null)}
        onSave={async (sale, allocations, writeNote) => {
          await actions.applyLotChanges({ sales: applyAllocation(sale, allocations) });
          let text = `Mapped the ${fmtDate(sale.date)} ${sale.type === "TRANSFER_OUT" ? "transfer out" : "sale"}.`;
          if (writeNote) {
            const raw = host?.find((h) => h.id === sale.id);
            if (raw) {
              // The note goes in the shares of the sale's own date.
              await writeLotNote(runtime.activities, raw, scaleLotNote(allocationNote(allocations, view.lots), 1 / (sale.noteScale ?? 1)));
              await read();
              text += " The lot note was added to its comment in Wealthfolio.";
            }
          }
          setPick(null);
          setMsg({ kind: "success", text });
        }}
      />

      <Dialog open={record != null} onOpenChange={(o) => !o && setRecord(null)}>
        <DialogContent className="sm:max-w-xl">
          {record && p.pricing ? (
            <RecordVestBody
              award={record.award}
              vest={record.vest}
              pricing={p.pricing}
              onClose={() => setRecord(null)}
              onSave={async (next) => {
                await actions.replaceVest(record.award.id, record.vest.id, next);
                setRecord(null);
                setMsg({ kind: "success", text: `Recorded the ${fmtDate(record.vest.vestDate)} vest. It now shows under Vested shares on the Awards tab.` });
              }}
            />
          ) : null}
        </DialogContent>
      </Dialog>

      <Dialog open={due != null} onOpenChange={(o) => !o && setDue(null)}>
        <DialogContent className="sm:max-w-xl">
          {due ? (
            <RecordPurchaseBody
              due={due}
              onClose={() => setDue(null)}
              onSave={async (next) => {
                await actions.saveOffering({ ...due.offering, purchases: due.offering.purchases.map((x) => (x.id === next.id ? next : x)) });
                setDue(null);
                setMsg({ kind: "success", text: `Recorded the ${fmtDate(next.purchaseDate)} ESPP purchase. Link or log its shares from the review list.` });
              }}
            />
          ) : null}
        </DialogContent>
      </Dialog>

      <Dialog open={sellLot != null} onOpenChange={(o) => !o && setSellLot(null)}>
        <DialogContent className="sm:max-w-xl">
          {sellLot && okAccount ? (
            <SellBody
              lot={sellLot}
              held={view.held.get(sellLot.key) ?? 0}
              price={pricing ? currentPriceFor(sellLot.symbol, pricing) : null}
              today={today}
              account={okAccount.name}
              onClose={() => setSellLot(null)}
              onSave={async (row) => {
                await actions.sellInWealthfolio(okAccount, row);
                setSellLot(null);
                await read();
                setMsg({ kind: "success", text: `Sold ${shown.fmtShares(row.quantity)} ${row.symbol} from the ${fmtDate(sellLot.acquired)} ${lotName(sellLot)} in ${okAccount.name}. You can edit or delete it in Wealthfolio.` });
              }}
            />
          ) : null}
        </DialogContent>
      </Dialog>

      <Dialog open={splitDraft != null} onOpenChange={(o) => !o && setSplitDraft(null)}>
        <DialogContent className="sm:max-w-xl">
          {splitDraft ? (
            <SplitBody
              draft={splitDraft === "new" ? null : splitDraft}
              symbols={[...new Set([...data.awards.map((a) => a.symbol), ...data.offerings.map((o) => o.symbol)])].sort()}
              onClose={() => setSplitDraft(null)}
              onSave={async (split) => {
                await actions.applySplit(split);
                setSplitDraft(null);
                setMsg({ kind: "success", text: `Applied the ${splitLabel(split.ratio)} ${split.symbol} split of ${fmtDate(split.date)}. Undo it in Settings if it was wrong.` });
              }}
            />
          ) : null}
        </DialogContent>
      </Dialog>

      <Dialog open={handLot != null} onOpenChange={(o) => !o && setHandLot(null)}>
        <DialogContent className="sm:max-w-xl">
          {handLot ? (
            <HandSaleBody
              lot={handLot}
              held={view.held.get(handLot.key) ?? 0}
              today={today}
              onClose={() => setHandLot(null)}
              onSave={async (sale) => {
                await actions.applyLotChanges({ sales: [sale] });
                setHandLot(null);
                setMsg({ kind: "success", text: `Recorded the ${fmtDate(sale.sellDate)} ${sale.kind === "moved" ? "move" : "sale"} of ${shown.fmtShares(sale.shares)} shares. Nothing changed in Wealthfolio.` });
              }}
            />
          ) : null}
        </DialogContent>
      </Dialog>

      <AlertDialog open={receive != null} onOpenChange={(o) => !o && setReceive(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Mark this ESPP purchase as received?</AlertDialogTitle>
            <AlertDialogDescription>
              {receive?.purchase
                ? `${shown.fmtShares(receive.purchase.shares)} ${receive.symbol} bought ${fmtDate(receive.purchase.purchaseDate)} at ${shown.fmtPrice(receive.purchase.price)} (purchase FMV ${shown.fmtPrice(receive.purchase.purchaseFmv)}). If your broker shows other values, cancel and edit the offering on the ESPP tab first. This changes only the addon.`
                : ""}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              disabled={busy}
              onClick={(e) => {
                e.preventDefault();
                const it = receive;
                if (!it?.offering || !it.purchase) return;
                void run(async () => {
                  await actions.saveOffering({ ...it.offering!, purchases: it.offering!.purchases.map((x) => (x.id === it.purchase!.id ? { ...x, status: "confirmed" as const } : x)) });
                  setReceive(null);
                  return `Marked the ${fmtDate(it.date)} purchase as received.`;
                });
              }}
            >
              Mark as received
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <Dialog open={historyItem != null} onOpenChange={(o) => !o && setHistoryOf(null)}>
        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
          {historyItem ? (
            <BeforeHistoryBody
              b={historyItem}
              startHeld={new Map(view.rows.map((r) => [r.lot.key, r.lot.shares - r.soldBeforeTracking]))}
              onClose={() => setHistoryOf(null)}
              onSave={async (h) => {
                const mapped = new Map<string, number>();
                for (const x of data.sales) if (!x.beforeTracking) mapped.set(`${x.sourceType}:${x.sourceId}`, (mapped.get(`${x.sourceType}:${x.sourceId}`) ?? 0) + x.shares);
                const plan = settleBeforeHistory(historyItem, h, mapped);
                if (typeof plan === "string") throw new Error(plan);
                await actions.applyLotChanges(plan);
                setHistoryOf(null);
                setMsg({ kind: "success", text: `Recorded which ${historyItem.symbol} shares were in the account on ${fmtDate(historyItem.start)}. The rest count as sold or moved before then.` });
              }}
            />
          ) : null}
        </DialogContent>
      </Dialog>
    </>
  );

  return {
    view,
    activities,
    account,
    reading,
    busy,
    msg,
    todos,
    reviewOpen,
    setReviewOpen,
    read: () => void read(),
    openSettings,
    openAccount: () => {
      if (!okAccount) return;
      runtime.navigate(`/accounts/${encodeURIComponent(okAccount.id)}`).catch((e) => setMsg({ kind: "error", text: `Could not open ${okAccount.name}: ${describeError(e)}` }));
    },
    openActivity: (activityId) => void goToActivity(activityId),
    recordVest: (award, vest) => setRecord({ award, vest }),
    snoozeVest: (award, vest) =>
      void run(async () => {
        await actions.replaceVest(award.id, vest.id, snoozeVest(vest, today));
        return `Snoozed the ${fmtDate(vest.vestDate)} vest.`;
      }),
    skipVest: (award, vest) =>
      void run(async () => {
        await actions.replaceVest(award.id, vest.id, skipVest(vest));
        return `Skipped the ${fmtDate(vest.vestDate)} vest.`;
      }),
    editBeforeHistory: setHistoryOf,
    linkGroup: (g, c) =>
      void run(async () => {
        await actions.applyLotChanges({ link: [{ lotKeys: c.lotKeys, activityId: c.activity.id }] });
        return c.lotKeys.length < g.lots.length
          ? `Linked one of the ${fmtDate(g.date)} vests to the existing Wealthfolio activity.`
          : `Linked ${fmtDate(g.date)} to the existing Wealthfolio activity.`;
      }),
    chooseLink: (g) =>
      setLinkTarget({
        keys: g.lots.map((l) => l.key),
        symbol: g.symbol,
        date: g.date,
        shares: g.shares,
        title: `${fmtDate(g.date)} ${g.type === "espp" ? "ESPP purchase" : "vest"}`,
        exclude: [...new Set(g.lots.flatMap((l) => l.activityIds))],
      }),
    recordPurchase: setDue,
    openSplit: (split) => setSplitDraft(split ?? "new"),
    noteSplit: (split) =>
      void run(async () => {
        await actions.applySplit({ ...split, recordOnly: true });
        return `Noted the ${splitLabel(split.ratio)} ${split.symbol} split; your records were not changed. Undo in Settings.`;
      }),
    skipPurchase: ({ offering, purchase }) =>
      void run(async () => {
        await actions.saveOffering({ ...offering, purchases: offering.purchases.map((x) => (x.id === purchase.id ? { ...x, status: "skipped" as const, notTracked: true as const } : x)) });
        return `Marked the ${fmtDate(purchase.purchaseDate)} purchase as not made. Restore it from the review list's hidden items.`;
      }),
    acceptDifference: (symbol, addon, wealthfolio) =>
      void run(async () => {
        await actions.saveSettings({ ...data.settings, reconcileAck: { ...data.settings.reconcileAck, [symbol]: `${addon}|${wealthfolio}` } });
        return `Accepted the ${symbol} difference. It comes back if either number changes.`;
      }),
    dropLink: (lot, activityId) =>
      void run(async () => {
        await actions.applyLotChanges({ unlink: [{ lotKeys: [lot.key], activityId }] });
        return `Removed the link from the ${fmtDate(lot.acquired)} ${lotName(lot)}. Link or log it again from the review list.`;
      }),
    unmapSale: (activityId, sellDate) =>
      void run(async () => {
        await actions.unmapSale(activityId, sellDate);
        return `Removed the mapping of the ${fmtDate(sellDate)} sale. If the sale is still in Wealthfolio, map it again from the review list.`;
      }),
    log: setConfirmLog,
    pickLots: setPick,
    // A vest needs its actuals (the stored estimates may be stale or zero); a purchase shows its values first.
    markReceived: (it) => {
      if (it.award && it.vest) setRecord({ award: it.award, vest: it.vest });
      else setReceive(it);
    },
    setNotTracked,
    lotActions,
    dialogs,
  };
}

function accountProblem(a: AccountState): string | null {
  switch (a.state) {
    case "none":
      return "Choose the account your vested and ESPP shares arrive in.";
    case "unusable":
      return `${a.name} is not an active account in transactions mode. Choose another.`;
    case "error":
      return `Could not read accounts: ${a.message}`;
    default:
      return null;
  }
}

const lotName = (lot: Lot) => (lot.type === "espp" ? "ESPP purchase" : "vest");

/** What a link is made for: one lot, or every lot of a delivery. */
interface LinkTarget {
  keys: string[];
  symbol: string;
  date: ISODate;
  shares: number;
  title: string;
  /** Activities already linked (not offered again). */
  exclude: readonly string[];
}

const targetOfLot = (lot: Lot): LinkTarget => ({
  keys: [lot.key],
  symbol: lot.symbol,
  date: lot.acquired,
  shares: lot.shares,
  title: `${fmtDate(lot.acquired)} ${lotName(lot)}`,
  exclude: lot.activityIds,
});

/** `inDialog`: values are always shown (see `shown`). */
export const describeActivity = (a: AccountActivity, inDialog = false) => {
  const f = inDialog ? shown : { fmtShares, fmtPrice };
  return `${a.type === "BUY" ? "Buy" : a.type === "TRANSFER_IN" ? "Transfer in" : a.type} ${fmtDate(a.date)}, ${f.fmtShares(a.quantity)} sh at ${f.fmtPrice(a.unitPrice)}${a.comment ? ` (${a.comment})` : ""}`;
};

/** `g`: the delivery the candidate is for; a candidate for one of its several lots says so. */
export const describeCandidate = (c: LinkCandidate, g?: DeliveryGroup) =>
  `${c.activity.type === "BUY" ? "Buy" : "Transfer in"} ${fmtDate(c.activity.date)}, ${fmtShares(c.activity.quantity)} sh${g && c.lotKeys.length < g.lots.length ? " (one vest)" : c.quantityMatch === "exact" ? "" : c.quantityMatch === "partial" ? " (part)" : " (more)"}`;

// ------------------------------------------------------------------ per-row status (Awards and ESPP tables)

/** Held / sold badge, the sale dates, and a warning when the shares are not in Wealthfolio. */
export function LotStatus({ row, sync }: { row: LotRow; sync: Sync }) {
  const sales = sync.view.salesByLot.get(row.lot.key) ?? [];
  const dates = (moved: boolean) => [...new Set(sales.filter((s) => !s.beforeTracking && (s.kind === "moved") === moved).map((s) => `${fmtDate(s.sellDate)}${s.cover ? " (to cover tax)" : s.activityId ? "" : " (by hand)"}`))];
  const soldOn = dates(false);
  const movedOn = dates(true);
  const missing = !row.inWealthfolio && !row.lot.notTracked && !sync.view.preHistory.has(row.lot.key) && sync.activities != null;
  return (
    <div className="flex flex-col items-start gap-1">
      <span className="inline-flex items-center gap-1">
        <Badge variant={row.holding === "held" ? "success-subtle" : "secondary"}>{holdingLabel[row.holding]}</Badge>
        {row.lot.activityIds.map((id) => {
          const a = sync.activities?.find((x) => x.id === id);
          const label = a ? `Open the linked activity: ${describeActivity(a)}` : "Open the linked Wealthfolio activity";
          return (
            <Button key={id} type="button" variant="ghost" size="icon" className="size-6" title={label} aria-label={label} onClick={() => sync.openActivity(id)}>
              <Icons.Link className="size-3.5" aria-hidden="true" />
            </Button>
          );
        })}
      </span>
      {soldOn.length ? <span className="text-muted-foreground text-xs">sold {soldOn.join(", ")}</span> : null}
      {movedOn.length ? <span className="text-muted-foreground text-xs">moved out {movedOn.join(", ")}</span> : null}
      {row.soldBeforeTracking ? <span className="text-muted-foreground text-xs">{fmtShares(row.soldBeforeTracking)} before tracking</span> : null}
      {sales.filter((s) => sync.view.washSales.has(s.id)).map((s) => (
        <WashSaleNote key={s.id} flag={sync.view.washSales.get(s.id)!} />
      ))}
      {row.lot.notTracked ? <Badge variant="outline">Not tracked</Badge> : null}
      {row.oversold > 0 ? (
        <span className="text-destructive inline-flex items-center gap-1 text-xs">
          <Icons.AlertTriangle className="size-3.5" aria-hidden="true" />
          {fmtShares(row.oversold)} more sold than received
        </span>
      ) : null}
      {missing ? (
        <span className="text-warning inline-flex items-center gap-1 text-xs">
          <Icons.AlertTriangle className="size-3.5" aria-hidden="true" />
          Not in Wealthfolio
        </span>
      ) : null}
    </div>
  );
}

/** "Possible wash sale" under a sale at a loss with a vest or purchase within 30 days. A flag only. */
export function WashSaleNote({ flag }: { flag: WashSaleFlag }) {
  const what = `${flag.expected ? "expected " : ""}${flag.by} of ${flag.source} on ${fmtDate(flag.acquired)}`;
  return (
    <span className="text-warning inline-flex items-center gap-1 text-xs" title={`Sold at a loss within ${WASH_SALE_DAYS} days of a ${what}. The addon does not adjust the loss or basis.`}>
      <Icons.AlertTriangle className="size-3.5" aria-hidden="true" />
      Possible wash sale ({what})
    </span>
  );
}

/** Unrealized gain on held shares plus realized gain on mapped sales; null when the price is unknown. */
export function lotGain(row: LotRow): { gain: number | null; realized: number | null } {
  const realized = row.sold > row.soldBeforeTracking ? row.realizedGain : null;
  if (row.held > 0 && row.unrealizedGain == null) return { gain: null, realized };
  return { gain: (row.held > 0 ? (row.unrealizedGain ?? 0) : 0) + (realized ?? 0), realized };
}

export const gainClass = (n: number | null) => (n == null ? "" : n >= 0 ? "text-success" : "text-destructive");

// ------------------------------------------------------------------ dialogs

/** `total - part` as text, or "" while either is not a number. */
function sharesLeft(total: string, part: string): string {
  const t = parseNumber(total);
  const p = parseNumber(part);
  return t == null || p == null ? "" : String(Number((t - p).toFixed(6)));
}

function RecordVestBody(p: { award: Award; vest: VestEvent; pricing: PricingCtx; onClose: () => void; onSave: (next: VestEvent) => Promise<void> }) {
  const { award, vest } = p;
  const row = vestRow(award, vest, p.pricing);
  const [shares, setShares] = useState(String(vest.shares));
  const [fmv, setFmv] = useState(row.fmv == null ? "" : String(row.fmv));
  const [withheld, setWithheld] = useState(String(row.withheld));
  // Withheld and deposited add up to the actual shares: the one typed last sets the other.
  const [deposited, setDeposited] = useState(sharesLeft(String(vest.shares), String(row.withheld)));
  const [typed, setTyped] = useState<"withheld" | "deposited">("withheld");
  const changeShares = (v: string) => {
    setShares(v);
    if (typed === "withheld") setDeposited(sharesLeft(v, withheld));
    else setWithheld(sharesLeft(v, deposited));
  };
  const changeWithheld = (v: string) => {
    setWithheld(v);
    setDeposited(sharesLeft(shares, v));
    setTyped("withheld");
  };
  const changeDeposited = (v: string) => {
    setDeposited(v);
    setWithheld(sharesLeft(shares, v));
    setTyped("deposited");
  };
  // The tax method comes from Settings; a vest recorded the other way is converted when saved here.
  const cover = (p.pricing.settings.rsuTaxMethod ?? "withhold") === "sell-to-cover";
  const converts = vest.status === "confirmed" && (vest.sellToCover != null) !== cover;
  const [coverPrice, setCoverPrice] = useState(vest.sellToCover?.price != null ? String(vest.sellToCover.price) : "");
  const [withholding, setWithholding] = useState<WithholdingText>(() => withholdingText(vest.withholding ?? withholdingFor(award, p.pricing.settings)));
  const [errors, setErrors] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);

  const save = async () => {
    const s = parseNumber(shares);
    const f = parseNumber(fmv);
    const w = parseNumber(withheld);
    const errs: string[] = [];
    if (s == null || s < 0) errs.push("Actual shares must be zero or more.");
    if (f == null || f <= 0) errs.push("FMV must be more than zero.");
    if (w == null || w < 0) errs.push("Withheld shares must be zero or more.");
    if (s != null && w != null && w > s) errs.push("Withheld shares cannot exceed actual shares.");
    const cp = cover && coverPrice.trim() ? parseNumber(coverPrice) : null;
    if (cover && coverPrice.trim() && (cp == null || cp <= 0)) errs.push("Sale price must be more than zero, or empty to use the FMV.");
    const wh = parseWithholding(withholding, withholdingBuckets(p.pricing.settings), false);
    errs.push(...wh.errors);
    setErrors(errs);
    if (errs.length) return;
    const confirmed = confirmVest(vest, { shares: s!, fmv: f!, sharesWithheld: w! });
    delete confirmed.snoozedUntil;
    confirmed.withholding = wh.value!;
    if (cover) confirmed.sellToCover = { ...(cp != null ? { price: cp } : {}), ...(vest.sellToCover?.activityId ? { activityId: vest.sellToCover.activityId } : {}) };
    else delete confirmed.sellToCover;
    setBusy(true);
    try {
      await p.onSave(confirmed);
    } catch (e) {
      setErrors([describeError(e)]);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div role="form" className="space-y-4" onKeyDown={submitOnEnter(() => void save())}>
      <DialogHeader>
        <DialogTitle>
          Record the {award.symbol} vest on {fmtDate(vest.vestDate)}
        </DialogTitle>
        <DialogDescription>
          Award ID {award.awardNumber?.trim() || award.id}. Forecast {shown.fmtShares(vest.shares)} shares, about {shown.fmtShares(row.withheld)} withheld for tax. Enter what your
          broker shows. This updates only the addon; adding the shares to Wealthfolio is the next step in the review list.
        </DialogDescription>
      </DialogHeader>
      {row.fmv == null ? <Notice kind="warning">No price is available for this date. Enter the FMV yourself.</Notice> : null}
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Actual shares" type="number" value={shares} onChange={changeShares} />
        <Field label="FMV per share" type="number" value={fmv} onChange={setFmv} hint={row.fmvSource === "history" ? "Close the trading day before the vest" : undefined} />
        <Field label={cover ? "Shares sold to cover" : "Shares withheld"} type="number" value={withheld} onChange={changeWithheld} />
        <Field label={cover ? "Shares kept" : "Shares deposited"} type="number" value={deposited} onChange={changeDeposited} hint={cover ? "Actual shares minus shares sold" : "Actual shares minus shares withheld"} />
      </div>
      <p className="text-muted-foreground text-xs">
        {cover
          ? "Sell to cover (Settings): all shares were delivered and the shares sold to cover were sold for the tax. Log adds the delivery and that sale."
          : "Shares withheld (Settings): the withheld shares were kept back for the tax. Log adds the net shares."}
      </p>
      {converts ? (
        <Notice kind="warning">This vest was recorded as {cover ? "shares withheld" : "sell to cover"}. Saving records it as {cover ? "sell to cover" : "shares withheld"}, as Settings says now.</Notice>
      ) : null}
      {cover ? <Field label="Sale price per share" type="number" value={coverPrice} onChange={setCoverPrice} placeholder={fmv} hint="Empty uses the FMV" /> : null}
      <fieldset className="space-y-2">
        <legend className="text-sm font-semibold">Tax withheld (% of the vest value)</legend>
        <div className="grid gap-3 sm:grid-cols-3">
          {withholdingBuckets(p.pricing.settings).map((b) => (
            <Field key={b.key} label={b.name} type="number" value={withholding[b.key]} onChange={(v) => setWithholding({ ...withholding, [b.key]: v })} hint={b.hint} />
          ))}
        </div>
        <p className="text-muted-foreground text-xs">From your settings; change them if your vest statement shows other rates. Kept with this vest.</p>
      </fieldset>
      <ErrorList errors={errors} />
      <DialogFooter>
        <Button type="button" variant="outline" onClick={p.onClose} disabled={busy}>
          Cancel
        </Button>
        <Button type="button" onClick={() => void save()} disabled={busy}>
          Save actuals
        </Button>
      </DialogFooter>
    </div>
  );
}

/**
 * Lots acquired before the equity account's first activity: the owner says how many shares of each were
 * still in the account then (they make up the opening position); the rest were sold or moved before.
 */
function BeforeHistoryBody(p: {
  b: BeforeHistory & { settled: boolean };
  /** Per lot: shares not marked as sold or moved before tracking (the saved answer, for editing). */
  startHeld: ReadonlyMap<string, number>;
  onClose: () => void;
  onSave: (h: Map<string, number>) => Promise<void>;
}) {
  const { b } = p;
  const [qty, setQty] = useState<Record<string, string>>(() => (b.settled ? Object.fromEntries(b.lots.map((l) => [l.key, String(p.startHeld.get(l.key) ?? 0)])) : {}));
  const [errors, setErrors] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const total = b.lots.reduce((a, l) => a + (parseNumber(qty[l.key] ?? "") ?? 0), 0);

  const save = async () => {
    const m = new Map<string, number>();
    for (const l of b.lots) {
      const n = parseNumber(qty[l.key] ?? "");
      if (n == null && (qty[l.key] ?? "").trim()) return setErrors([`Shares for ${l.acquired} must be a number.`]);
      if (n) m.set(l.key, n);
    }
    setErrors([]);
    setBusy(true);
    try {
      await p.onSave(m);
    } catch (e) {
      setErrors([describeError(e)]);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div role="form" className="space-y-4" onKeyDown={submitOnEnter(() => void save())}>
      <DialogHeader>
        <DialogTitle>
          {b.symbol} vests and purchases from before {fmtDate(b.start)}
        </DialogTitle>
        <DialogDescription>
          {b.opening.length
            ? `Wealthfolio's history for this account starts with ${b.opening.map((o) => `${shown.fmtShares(o.quantity)} shares on ${fmtDate(o.date)}${o.comment ? ` ("${o.comment}")` : ""}`).join(" and ")}. Enter how many shares of each that included; leave the others empty. Everything else counts as sold or moved before then.`
            : "None of these were in the account when its history starts. Save to count them as sold or moved before then."}
        </DialogDescription>
      </DialogHeader>
      <div className="grid gap-3 sm:grid-cols-3">
        {b.lots.map((l) => (
          <Field
            key={l.key}
            label={`${l.type === "espp" ? "ESPP" : "RSU"} ${fmtDate(l.acquired)}`}
            type="number"
            value={qty[l.key] ?? ""}
            onChange={(v) => setQty({ ...qty, [l.key]: v })}
            hint={`${shown.fmtShares(l.shares)} received`}
          />
        ))}
      </div>
      <div className={`text-sm tabular-nums ${Math.abs(total - b.openingShares) < 1e-6 ? "text-success" : "text-muted-foreground"}`}>
        {shown.fmtShares(total)} of {shown.fmtShares(b.openingShares)} shares
      </div>
      <ErrorList errors={errors} />
      <DialogFooter>
        <Button type="button" variant="outline" onClick={p.onClose} disabled={busy}>
          Cancel
        </Button>
        <Button type="button" onClick={() => void save()} disabled={busy}>
          Save
        </Button>
      </DialogFooter>
    </div>
  );
}

/** An expected ESPP purchase whose date passed: the owner enters what was actually bought. */
function RecordPurchaseBody(p: { due: DuePurchase; onClose: () => void; onSave: (next: EsppPurchase) => Promise<void> }) {
  const { offering, purchase } = p.due;
  const [shares, setShares] = useState(String(purchase.shares || ""));
  const [fmv, setFmv] = useState(purchase.purchaseFmv > 0 ? String(purchase.purchaseFmv) : "");
  const [price, setPrice] = useState("");
  const [errors, setErrors] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const f = parseNumber(fmv);
  const computed = f != null && f > 0 ? esppPurchasePrice({ offeringFmv: offering.offeringFmv, purchaseFmv: f, discountPct: offering.discountPct, lookback: offering.lookback }) : null;

  const save = async () => {
    const s = parseNumber(shares);
    const pr = price.trim() ? parseNumber(price) : computed;
    const errs: string[] = [];
    if (s == null || s <= 0) errs.push("Shares must be more than zero.");
    if (f == null || f <= 0) errs.push("Purchase FMV must be more than zero.");
    if (pr == null || pr <= 0) errs.push("Price paid must be more than zero.");
    setErrors(errs);
    if (errs.length) return;
    setBusy(true);
    try {
      await p.onSave({ ...purchase, shares: s!, purchaseFmv: f!, price: pr!, totalPaid: Math.round(s! * pr! * 100) / 100, status: "confirmed" });
    } catch (e) {
      setErrors([describeError(e)]);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div role="form" className="space-y-4" onKeyDown={submitOnEnter(() => void save())}>
      <DialogHeader>
        <DialogTitle>
          Record the {offering.symbol} ESPP purchase on {fmtDate(purchase.purchaseDate)}
        </DialogTitle>
        <DialogDescription>
          Offering {fmtDate(offering.offeringDate)}, {offering.discountPct}% discount{offering.lookback ? " with lookback" : ""}. Enter what your broker shows. This updates only the addon; adding the
          shares to Wealthfolio is the next step in the review list.
        </DialogDescription>
      </DialogHeader>
      <div className="grid gap-3 sm:grid-cols-3">
        <Field label="Shares bought" type="number" value={shares} onChange={setShares} />
        <Field label="Purchase FMV" type="number" value={fmv} onChange={setFmv} />
        <Field label="Price paid per share" type="number" value={price} onChange={setPrice} placeholder={computed == null ? "" : String(computed)} hint={computed == null ? undefined : `Empty uses ${shown.fmtPrice(computed)}`} />
      </div>
      <ErrorList errors={errors} />
      <DialogFooter>
        <Button type="button" variant="outline" onClick={p.onClose} disabled={busy}>
          Cancel
        </Button>
        <Button type="button" onClick={() => void save()} disabled={busy}>
          Save purchase
        </Button>
      </DialogFooter>
    </div>
  );
}

/** Records a stock split: rewrites the addon's records from before it, after the owner confirms. */
function SplitBody(p: { draft: StockSplit | null; symbols: readonly string[]; onClose: () => void; onSave: (split: StockSplit) => Promise<void> }) {
  const [symbol, setSymbol] = useState(p.draft?.symbol ?? p.symbols[0] ?? "");
  const [date, setDate] = useState(p.draft?.date ?? "");
  const [ratio, setRatio] = useState(p.draft ? String(p.draft.ratio) : "");
  const [future, setFuture] = useState(p.draft?.future ?? true);
  const [errors, setErrors] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const r = parseNumber(ratio);

  const save = async () => {
    const errs: string[] = [];
    if (!symbol) errs.push("Choose a symbol.");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) errs.push("Enter the date the split took effect.");
    if (r == null || !(r > 0) || r === 1) errs.push("Ratio must be more than zero and not 1: new shares per old share, e.g. 2 for 2-for-1 or 0.25 for 1-for-4.");
    setErrors(errs);
    if (errs.length) return;
    setBusy(true);
    try {
      await p.onSave({ symbol, date, ratio: r!, future });
    } catch (e) {
      setErrors([describeError(e)]);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div role="form" className="space-y-4" onKeyDown={submitOnEnter(() => void save())}>
      <DialogHeader>
        <DialogTitle>{p.draft ? `Apply the ${p.draft.symbol} stock split` : "Record a stock split"}</DialogTitle>
        <DialogDescription>
          {p.draft ? "" : "For a split Wealthfolio doesn't have; splits in the equity account are handled automatically when its holding shows how. "}Vests, purchases and sales before the date are restated in today's shares: shares x ratio, prices / ratio. Values
          and gains don't change. This changes only the addon; Wealthfolio applies its own split activity.
        </DialogDescription>
      </DialogHeader>
      <div className="grid gap-3 sm:grid-cols-3">
        <SelectField label="Symbol" value={symbol} options={p.symbols.map((s) => ({ value: s, label: s }))} onChange={setSymbol} />
        <Field label="Effective date" type="date" value={date} onChange={setDate} />
        <Field label="New shares per old share" type="number" value={ratio} onChange={setRatio} hint={r && r > 0 && r !== 1 ? splitLabel(r) : "2 for 2-for-1"} />
      </div>
      <SwitchField
        label="Also restate unvested vests and expected purchases on or after the date"
        checked={future}
        onChange={setFuture}
        hint="On if they were entered before the split. Off if you already updated them to the new share counts. Recorded vests and purchases after the date are never changed."
      />
      <ErrorList errors={errors} />
      <DialogFooter>
        <Button type="button" variant="outline" onClick={p.onClose} disabled={busy}>
          Cancel
        </Button>
        <Button type="button" onClick={() => void save()} disabled={busy}>
          Apply split
        </Button>
      </DialogFooter>
    </div>
  );
}

/** Sells shares of one lot: writes a SELL with its lot note to the equity account, after the owner confirms. */
function SellBody(p: { lot: Lot; held: number; price: number | null; today: ISODate; account: string; onClose: () => void; onSave: (row: ActivityPlanRow) => Promise<void> }) {
  const { lot } = p;
  const [date, setDate] = useState(p.today);
  const [shares, setShares] = useState(String(p.held));
  const [price, setPrice] = useState(p.price == null ? "" : String(p.price));
  const [fee, setFee] = useState("0");
  const [row, setRow] = useState<ActivityPlanRow | null>(null);
  const [errors, setErrors] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);

  const review = () => {
    const s = parseNumber(shares);
    const pr = parseNumber(price);
    const f = fee.trim() ? parseNumber(fee) : 0;
    if (s == null || pr == null || f == null) return setErrors(["Shares, price and fee must be numbers."]);
    const r = sellPlan(lot, p.held, { date, shares: s, price: pr, fee: f, nonce: Date.now().toString(36) });
    if (typeof r === "string") return setErrors([r]);
    setErrors([]);
    setRow(r);
  };
  const confirm = async () => {
    if (!row) return;
    setBusy(true);
    try {
      await p.onSave(row);
    } catch (e) {
      setErrors([describeError(e)]);
    } finally {
      setBusy(false);
    }
  };

  if (row) {
    return (
      <div className="space-y-4">
        <DialogHeader>
          <DialogTitle>Sell in Wealthfolio?</DialogTitle>
          <DialogDescription>
            Adds a sale to {p.account}: {shown.fmtShares(row.quantity)} {row.symbol} on {fmtDate(row.date)} at {shown.fmtPrice(row.unitPrice)}
            {row.fee ? `, fee ${shown.fmtCurrency(row.fee)}` : ""}, proceeds {shown.fmtCurrency(row.amount ?? 0)}. This records the sale; it does not place an order. Your holdings
            and cash in Wealthfolio change. The comment carries the lot note {row.comment}.
          </DialogDescription>
        </DialogHeader>
        <ErrorList errors={errors} />
        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => setRow(null)} disabled={busy}>
            Back
          </Button>
          <Button type="button" onClick={() => void confirm()} disabled={busy}>
            {busy ? "Writing..." : "Sell"}
          </Button>
        </DialogFooter>
      </div>
    );
  }

  return (
    <div role="form" className="space-y-4" onKeyDown={submitOnEnter(review)}>
      <DialogHeader>
        <DialogTitle>
          Sell from the {fmtDate(lot.acquired)} {lotName(lot)}
        </DialogTitle>
        <DialogDescription>
          {shown.fmtShares(p.held)} {lot.symbol} held, cost {shown.fmtPrice(lot.cost)} per share. Sell all or part. You confirm before anything is written.
        </DialogDescription>
      </DialogHeader>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Date" type="date" value={date} onChange={setDate} />
        <Field label="Shares" type="number" value={shares} onChange={setShares} hint={`Up to ${shown.fmtShares(p.held)}`} />
        <Field label="Price per share" type="number" value={price} onChange={setPrice} hint={p.price == null ? undefined : `Current ${shown.fmtPrice(p.price)}`} />
        <Field label="Fee" type="number" value={fee} onChange={setFee} />
      </div>
      <ErrorList errors={errors} />
      <DialogFooter>
        <Button type="button" variant="outline" onClick={p.onClose}>
          Cancel
        </Button>
        <Button type="button" onClick={review}>
          Review sale
        </Button>
      </DialogFooter>
    </div>
  );
}

/** A sale or move that Wealthfolio doesn't record, e.g. shares that went to an account it doesn't follow. */
function HandSaleBody(p: { lot: Lot; held: number; today: ISODate; onClose: () => void; onSave: (sale: SaleEvent) => Promise<void> }) {
  const { lot } = p;
  const [moved, setMoved] = useState(false);
  const [date, setDate] = useState(p.today);
  const [shares, setShares] = useState(String(p.held));
  const [price, setPrice] = useState("");
  const [note, setNote] = useState("");
  const [errors, setErrors] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);

  const save = async () => {
    const s = parseNumber(shares);
    const pr = moved ? null : parseNumber(price);
    const errs: string[] = [];
    if (s == null) errs.push("Shares must be a number.");
    else if (s > p.held + 1e-9) errs.push(`Only ${shown.fmtShares(p.held)} shares of this lot are held.`);
    if (!moved && pr == null) errs.push("Enter the sale price per share.");
    const r = errs.length ? null : handSale(lot, { date, shares: s!, price: pr, note: note.trim() || undefined });
    if (typeof r === "string") errs.push(r);
    setErrors(errs);
    if (errs.length || !r || typeof r === "string") return;
    setBusy(true);
    try {
      await p.onSave(r);
    } catch (e) {
      setErrors([describeError(e)]);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div role="form" className="space-y-4" onKeyDown={submitOnEnter(() => void save())}>
      <DialogHeader>
        <DialogTitle>
          Record a {moved ? "move" : "sale"} of the {fmtDate(lot.acquired)} {lotName(lot)}
        </DialogTitle>
        <DialogDescription>
          For shares that left outside the equity account, so Wealthfolio has no activity for it. {shown.fmtShares(p.held)} {lot.symbol} held. This changes only the addon.
        </DialogDescription>
      </DialogHeader>
      <SwitchField label="Moved out, not sold" checked={moved} onChange={setMoved} hint="No proceeds and no gain or loss; the shares stop counting as owned here." />
      <div className="grid gap-3 sm:grid-cols-3">
        <Field label="Date" type="date" value={date} onChange={setDate} />
        <Field label="Shares" type="number" value={shares} onChange={setShares} />
        {moved ? null : <Field label="Sale price per share" type="number" value={price} onChange={setPrice} />}
      </div>
      <Field label="Note (optional)" value={note} onChange={setNote} placeholder="e.g. transferred to another broker" />
      <ErrorList errors={errors} />
      <DialogFooter>
        <Button type="button" variant="outline" onClick={p.onClose} disabled={busy}>
          Cancel
        </Button>
        <Button type="button" onClick={() => void save()} disabled={busy}>
          Save
        </Button>
      </DialogFooter>
    </div>
  );
}

function PickLotsDialog(p: { sale: AccountActivity | null; view: LotsView; onClose: () => void; onSave: (sale: AccountActivity, allocations: Allocation[], writeNote: boolean) => Promise<void> }) {
  return (
    <Dialog open={p.sale != null} onOpenChange={(o) => !o && p.onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">{p.sale ? <PickLotsBody {...p} sale={p.sale} /> : null}</DialogContent>
    </Dialog>
  );
}

function PickLotsBody({ sale, view, onClose, onSave }: { sale: AccountActivity; view: LotsView; onClose: () => void; onSave: (sale: AccountActivity, allocations: Allocation[], writeNote: boolean) => Promise<void> }) {
  const choices = view.lots.filter((l) => l.symbol === sale.symbol && l.acquired <= sale.date && (view.held.get(l.key) ?? 0) > 0);
  const [qty, setQty] = useState<Record<string, string>>(() => Object.fromEntries(suggestAllocation(sale, view.lots, view.held).map((a) => [a.lotKey, String(a.shares)])));
  const [writeNote, setWriteNote] = useState(false);
  const [errors, setErrors] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);

  const save = async () => {
    const allocations: Allocation[] = [];
    for (const l of choices) {
      const raw = qty[l.key]?.trim();
      if (!raw) continue;
      const n = parseNumber(raw);
      if (n == null) return setErrors([`Shares for ${l.acquired} must be a number.`]);
      if (n > 0) allocations.push({ lotKey: l.key, shares: n });
    }
    const err = checkAllocation(sale, allocations, view.lots, view.held);
    setErrors(err ? [err] : []);
    if (err) return;
    setBusy(true);
    try {
      await onSave(sale, allocations, writeNote);
    } catch (e) {
      setErrors([describeError(e)]);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div role="form" className="space-y-4" onKeyDown={submitOnEnter(() => void save())}>
      <DialogHeader>
        <DialogTitle>
          Pick lots for the {fmtDate(sale.date)} {sale.type === "TRANSFER_OUT" ? "transfer out" : "sale"}
        </DialogTitle>
        <DialogDescription>
          {sale.type === "TRANSFER_OUT"
            ? `${shown.fmtShares(sale.quantity)} ${sale.symbol} moved out of the account. Enter the shares taken from each vest or purchase. They stop counting as owned here, with no gain or loss.`
            : `${shown.fmtShares(sale.quantity)} ${sale.symbol} sold at ${shown.fmtPrice(sale.unitPrice)}. Enter the shares taken from each vest or purchase, as chosen at your broker.`}
        </DialogDescription>
      </DialogHeader>
      {choices.length === 0 ? <Notice kind="warning">No held shares of {sale.symbol} were acquired on or before this sale.</Notice> : null}
      <div className="grid gap-3 sm:grid-cols-2">
        {choices.map((l) => (
          <Field
            key={l.key}
            label={`${l.type === "espp" ? "ESPP" : "RSU"} ${fmtDate(l.acquired)}`}
            type="number"
            value={qty[l.key] ?? ""}
            onChange={(v) => setQty({ ...qty, [l.key]: v })}
            hint={`${shown.fmtShares(view.held.get(l.key) ?? 0)} held · cost ${shown.fmtPrice(l.cost)}`}
          />
        ))}
      </div>
      <SwitchField label="Also add the lot note to the activity's comment in Wealthfolio" checked={writeNote} onChange={setWriteNote} hint="Changes only the comment of that activity. Off by default." />
      <ErrorList errors={errors} />
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onClose} disabled={busy}>
          Cancel
        </Button>
        <Button type="button" onClick={() => void save()} disabled={busy || choices.length === 0}>
          Save mapping
        </Button>
      </DialogFooter>
    </div>
  );
}

/**
 * Links a lot or delivery to any transfer in or buy of its symbol, nearest date first, e.g. an "Opening
 * position" that holds several lots, or a deposit that arrived days later.
 */
function LinkDialog({ target, activities, onClose, onLink }: { target: LinkTarget | null; activities: readonly AccountActivity[]; onClose: () => void; onLink: (t: LinkTarget, a: AccountActivity) => void }) {
  const day = (d: string) => Date.UTC(Number(d.slice(0, 4)), Number(d.slice(5, 7)) - 1, Number(d.slice(8, 10)));
  const choices = target
    ? activities
        .filter((a) => a.symbol === target.symbol && (a.type === "TRANSFER_IN" || a.type === "BUY") && !target.exclude.includes(a.id))
        .sort((a, b) => Math.abs(day(a.date) - day(target.date)) - Math.abs(day(b.date) - day(target.date)))
    : [];
  return (
    <Dialog open={target != null} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
        {target ? (
          <div className="space-y-4">
            <DialogHeader>
              <DialogTitle>Link the {target.title}</DialogTitle>
              <DialogDescription>
                {shown.fmtShares(target.shares)} {target.symbol} received. Pick the Wealthfolio activity that records these shares, nearest date first. One activity can cover
                several, such as an opening position. Nothing changes in Wealthfolio.
              </DialogDescription>
            </DialogHeader>
            {choices.length === 0 ? <Notice kind="warning">No transfers in or buys of {target.symbol} in the equity account.</Notice> : null}
            <ul className="space-y-2">
              {choices.map((a) => (
                <li key={a.id} className="flex items-center justify-between gap-3 text-sm">
                  <span className="tabular-nums">{describeActivity(a, true)}</span>
                  <Button size="sm" variant="outline" onClick={() => onLink(target, a)}>
                    Link
                  </Button>
                </li>
              ))}
            </ul>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={onClose}>
                Cancel
              </Button>
            </DialogFooter>
          </div>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
