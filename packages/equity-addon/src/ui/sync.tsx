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
  Icons,
} from "@wealthfolio/ui";
import {
  activityPlan,
  allocationNote,
  applyAllocation,
  normalizeActivity,
  symbolByTicker,
  wealthfolioTickers,
  scaleLotNote,
  settleBeforeHistory,
  skipVest,
  type AccountActivity,
  type Award,
  type DeliveryGroup,
  type ISODate,
  type LinkCandidate,
  type Lot,
  type SaleEvent,
  type StockSplit,
  type VestEvent,
  soldByLot,
} from "equity-core";
import { listActivities, toAccountActivity, writableAccounts, writeLotNote, type HostAccount, type HostActivity } from "../activities";
import { fmtDate, fmtPrice, fmtShares, shown } from "../format";
import { heldMismatches, LOT_LABEL, lotName, lotsView, outWord, splitDecision, splitLabel, todoItems, type DuePurchase, type LotsView, type SkippedItem, type TodoItem } from "../lotsView";
import type { Runtime } from "../runtime";
import { currentPriceFor, describeError, trackedSymbols, needsInput, snoozeVest, type PricingCtx } from "../viewModel";
import type { MenuAction } from "./menus";
import { ItemDialog } from "./parts";
import { describeActivity } from "./lotStatus";
import { BeforeHistoryBody, HandSaleBody, LinkDialog, PickLotsBody, RecordPurchaseBody, RecordVestBody, SellBody, SplitBody, type LinkTarget } from "./syncDialogs";
import type { Actions, Data } from "./types";

type AccountState =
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
  const symbolKey = [...new Set(trackedSymbols(data).flatMap((s) => wealthfolioTickers(tickers, s)))].sort().join(",");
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
        return { label: `Go to ${a ? describeActivity(a) : `the ${fmtDate(date)} ${outWord(moved)}`}`, icon: Icons.ExternalLink, onClick: () => void goToActivity(id) };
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
        label: `Remove mapping of the ${fmtDate(date)} ${outWord(moved)}`,
        onClick: () =>
          void run(async () => {
            await actions.unmapSale(activityId, date);
            return `Removed the mapping of the ${fmtDate(date)} ${outWord(moved)}. It is unchanged in Wealthfolio.`;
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
                  {fmtDate(g.date)}: {shown.fmtShares(g.shares)} {g.symbol} at {shown.fmtPrice(g.unitPrice)} ({LOT_LABEL[g.type].long})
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

      <ItemDialog item={pick} onClose={() => setPick(null)} wide>
        {(pick) => (
          <PickLotsBody
            sale={pick}
            view={view}
            onClose={() => setPick(null)}
            onSave={async (sale, allocations, writeNote) => {
              await actions.applyLotChanges({ sales: applyAllocation(sale, allocations) });
              let text = `Mapped the ${fmtDate(sale.date)} ${outWord(sale.type === "TRANSFER_OUT")}.`;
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
        )}
      </ItemDialog>

      <ItemDialog item={record} onClose={() => setRecord(null)}>
        {(record) =>
          p.pricing ? (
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
          ) : null
        }
      </ItemDialog>

      <ItemDialog item={due} onClose={() => setDue(null)}>
        {(due) => (
          <RecordPurchaseBody
            due={due}
            onClose={() => setDue(null)}
            onSave={async (next) => {
              await actions.replacePurchase(due.offering.id, next.id, next);
              setDue(null);
              setMsg({ kind: "success", text: `Recorded the ${fmtDate(next.purchaseDate)} ESPP purchase. Link or log its shares from the review list.` });
            }}
          />
        )}
      </ItemDialog>

      <ItemDialog item={sellLot} onClose={() => setSellLot(null)}>
        {(sellLot) =>
          okAccount ? (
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
          ) : null
        }
      </ItemDialog>

      <ItemDialog item={splitDraft} onClose={() => setSplitDraft(null)}>
        {(splitDraft) => (
          <SplitBody
            draft={splitDraft === "new" ? null : splitDraft}
            symbols={trackedSymbols(data)}
            onClose={() => setSplitDraft(null)}
            onSave={async (split) => {
              await actions.applySplit(split);
              setSplitDraft(null);
              setMsg({ kind: "success", text: `Applied the ${splitLabel(split.ratio)} ${split.symbol} split of ${fmtDate(split.date)}. Undo it in Settings if it was wrong.` });
            }}
          />
        )}
      </ItemDialog>

      <ItemDialog item={handLot} onClose={() => setHandLot(null)}>
        {(handLot) => (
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
        )}
      </ItemDialog>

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
                  await actions.replacePurchase(it.offering!.id, it.purchase!.id, { ...it.purchase!, status: "confirmed" });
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

      <ItemDialog item={historyItem} onClose={() => setHistoryOf(null)} wide>
        {(historyItem) => (
          <BeforeHistoryBody
            b={historyItem}
            startHeld={new Map(view.rows.map((r) => [r.lot.key, r.lot.shares - r.soldBeforeTracking]))}
            onClose={() => setHistoryOf(null)}
            onSave={async (h) => {
              const plan = settleBeforeHistory(historyItem, h, soldByLot(data.sales.filter((x) => !x.beforeTracking)));
              if (typeof plan === "string") throw new Error(plan);
              await actions.applyLotChanges(plan);
              setHistoryOf(null);
              setMsg({ kind: "success", text: `Recorded which ${historyItem.symbol} shares were in the account on ${fmtDate(historyItem.start)}. The rest count as sold or moved before then.` });
            }}
          />
        )}
      </ItemDialog>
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
        title: `${fmtDate(g.date)} ${lotName(g)}`,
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
        await actions.replacePurchase(offering.id, purchase.id, { ...purchase, status: "skipped", notTracked: true });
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

const targetOfLot = (lot: Lot): LinkTarget => ({
  keys: [lot.key],
  symbol: lot.symbol,
  date: lot.acquired,
  shares: lot.shares,
  title: `${fmtDate(lot.acquired)} ${lotName(lot)}`,
  exclude: lot.activityIds,
});
