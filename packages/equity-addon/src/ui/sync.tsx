/**
 * Keeping the addon's vests and purchases in step with Wealthfolio: reading the equity accounts'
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
  DEFAULT_SETTINGS,
  activityPlan,
  allocationNote,
  applyAllocation,
  normalizeActivity,
  planOf,
  symbolsByTicker,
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
import { accountMismatches, accountParts, ackKey, allActivities, decideSplit, joinViews, recordsByAccount, type AccountPart } from "../accountViews";
import { listActivities, toAccountActivity, writableAccounts, writeLotNote, type HostAccount, type HostActivity, type LogResult } from "../activities";
import { fmtDate, shown } from "../format";
import { LOT_LABEL, lotName, outWord, splitLabel, todoItems, type DuePurchase, type HeldMismatch, type LotsView, type SkippedItem, type TodoItem } from "../lotsView";
import type { Runtime } from "../runtime";
import { currentPriceFor, describeError, trackedSymbols, needsInput, snoozeVest, type PricingCtx } from "../viewModel";
import type { MenuAction } from "./menus";
import { ItemDialog } from "./parts";
import { describeActivity } from "./lotStatus";
import { BeforeHistoryBody, HandSaleBody, LinkDialog, PickLotsBody, RecordPurchaseBody, RecordVestBody, SellBody, SplitBody, type LinkTarget } from "./syncDialogs";
import type { Actions, Data } from "./types";

type AccountState =
  | { state: "loading" }
  /** None chosen, or it no longer exists. `plan`: the plan to name, when there are several. */
  | { state: "none"; plan?: string }
  | { state: "unusable"; name: string }
  | { state: "ok"; account: HostAccount }
  | { state: "error"; message: string };

export interface Sync {
  view: LotsView;
  /** Of every equity account read so far; null until one is. */
  activities: AccountActivity[] | null;
  /** The equity accounts in use, the first plan's first. */
  accounts: AccountState[];
  /** The account a review item is about, when there is more than one in use and the item has one. */
  accountName(t: TodoItem): string | null;
  /** Whether a delivery's shares can be written to its account. */
  canLog(g: DeliveryGroup): boolean;
  reading: boolean;
  busy: boolean;
  /** Everything needing the owner, in display order. */
  todos: TodoItem[];
  /** Review list expanded on the Overview. */
  reviewOpen: boolean;
  setReviewOpen(open: boolean): void;
  read(): void;
  openSettings(): void;
  /** Opens an account's page in Wealthfolio. */
  openAccount(accountId: string): void;
  /** Opens Wealthfolio's activity list pinned to one activity. */
  openActivity(activityId: string): void;
  recordVest(award: Award, vest: VestEvent): void;
  snoozeVest(award: Award, vest: VestEvent): void;
  skipVest(award: Award, vest: VestEvent): void;
  editBeforeHistory(before: LotsView["beforeHistory"][number]): void;
  linkGroup(g: DeliveryGroup, c: LinkCandidate): void;
  /** Opens the link picker for a delivery (transfers in and buys of its symbol not already linked to it). */
  chooseLink(g: DeliveryGroup): void;
  /** Records an expected ESPP purchase whose date passed: actual shares and prices. */
  recordPurchase(due: DuePurchase): void;
  /** Marks an expected ESPP purchase as not made; it moves to the hidden items. */
  skipPurchase(due: DuePurchase): void;
  /** Accepts the current difference between shares here and Wealthfolio's holding until either changes. */
  acceptDifference(m: HeldMismatch): void;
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


const EMPTY: Data = { awards: [], offerings: [], settings: DEFAULT_SETTINGS, sales: [] };

type HeldRow = { symbol: string; quantity: number };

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
  const [hostAccounts, setHostAccounts] = useState<HostAccount[] | { error: string } | null>(null);
  /** Activities by account id; an account not read yet is missing. */
  const [host, setHost] = useState<ReadonlyMap<string, HostActivity[]>>(new Map());
  const [reading, setReading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [reviewOpen, setReviewOpen] = useState(false);
  const [confirmLog, setConfirmLog] = useState<DeliveryGroup[] | null>(null);
  const [pick, setPick] = useState<AccountActivity | null>(null);
  const [linkTarget, setLinkTarget] = useState<LinkTarget | null>(null);
  const [record, setRecord] = useState<{ award: Award; vest: VestEvent } | null>(null);
  const [historyOf, setHistoryOf] = useState<{ accountId: string | null; symbol: string } | null>(null);
  const [receive, setReceive] = useState<SkippedItem | null>(null);
  const [due, setDue] = useState<DuePurchase | null>(null);
  const [handLot, setHandLot] = useState<Lot | null>(null);
  const [sellLot, setSellLot] = useState<Lot | null>(null);
  const [splitDraft, setSplitDraft] = useState<StockSplit | "new" | null>(null);
  /** Shares per Wealthfolio ticker by account id; missing when they could not be read. */
  const [heldRows, setHeldRows] = useState<ReadonlyMap<string, HeldRow[]>>(new Map());

  const loaded = p.data != null;
  const { settings } = data;
  const byAccount = useMemo(() => recordsByAccount(data, settings), [data, settings]);
  const accountKey = byAccount.map((a) => a.accountId ?? "").join(",");
  useEffect(() => {
    if (!loaded) return;
    let live = true;
    runtime
      .listAccounts()
      .then((all) => live && setHostAccounts(all))
      .catch((e) => live && setHostAccounts({ error: describeError(e) }));
    return () => {
      live = false;
    };
  }, [runtime, accountKey, loaded]);

  const accounts = useMemo(
    () => byAccount.map(({ accountId, records }) => ({ accountId, status: accountState(accountId, hostAccounts, planNameOf(accountId, records, settings)) })),
    [byAccount, hostAccounts, settings],
  );
  const usable = new Map(accounts.flatMap((a) => (a.status.state === "ok" ? [[a.status.account.id, a.status.account] as const] : [])));

  // Whole accounts are read: a linked activity may be under a ticker no record has any more.
  // As text, so a change to other data does not read again.
  const targetsKey = JSON.stringify(byAccount.flatMap(({ accountId, records }) => (accountId && usable.has(accountId) && trackedSymbols(records).length ? [accountId] : [])));

  const read = useCallback(async () => {
    const targets = JSON.parse(targetsKey) as string[];
    if (targets.length === 0) return;
    setReading(true);
    const readAccount = async (accountId: string) => {
      const rows = await listActivities(runtime.activities, accountId);
      // The held check is secondary: if holdings can't be read, the rest of the review still works.
      let held: HeldRow[] | null = null;
      try {
        held = await runtime.holdings(accountId);
      } catch (e) {
        runtime.log(`holdings read failed: ${describeError(e)}`);
      }
      // Together: a new split must never be compared with the holding from before it.
      setHost((m) => new Map(m).set(accountId, rows));
      setHeldRows((m) => {
        const next = new Map(m);
        if (held) next.set(accountId, held);
        else next.delete(accountId);
        return next;
      });
    };
    try {
      // One account that can't be read does not hold back the others.
      const failed = (await Promise.allSettled(targets.map(readAccount))).flatMap((r) => (r.status === "rejected" ? [describeError(r.reason)] : []));
      if (failed.length) runtime.toast.error(`Could not read Wealthfolio activities: ${[...new Set(failed)].join(" ")}`);
    } finally {
      setReading(false);
    }
  }, [targetsKey, runtime]);

  useEffect(() => {
    void read();
    // Activities added, edited or deleted elsewhere in Wealthfolio show up without "Check again".
    return runtime.onPortfolioUpdated(() => void read());
  }, [read, runtime]);

  const splits = settings.splits;
  const symbolOf = useMemo(() => {
    const byTicker = symbolsByTicker(data, splits ?? [], [...host.values()].flat().map((h) => ({ id: h.id, symbol: h.assetSymbol ?? "" })));
    return (ticker: string) => byTicker.get(ticker.toUpperCase()) ?? ticker;
  }, [data, splits, host]);
  // Under the records' symbol and in today's shares: activities from before an applied split are scaled up
  // (see equity-core splits).
  const activitiesBy = useMemo(
    () =>
      new Map(
        [...host].map(([id, rows]) => [
          id,
          rows.map((h) => {
            const a = toAccountActivity(h);
            return normalizeActivity({ ...a, symbol: symbolOf(a.symbol) }, splits ?? []);
          }),
        ]),
      ),
    [host, splits, symbolOf],
  );
  const holdings = useMemo(
    () =>
      new Map(
        [...heldRows].map(([id, rows]) => {
          const held = new Map<string, number>();
          for (const h of rows) held.set(symbolOf(h.symbol), (held.get(symbolOf(h.symbol)) ?? 0) + h.quantity);
          return [id, held] as const;
        }),
      ),
    [heldRows, symbolOf],
  );
  const pricing = p.pricing;
  const parts = useMemo(
    () => accountParts(byAccount, (id) => (id ? (activitiesBy.get(id) ?? null) : null), settings, (s) => (pricing ? currentPriceFor(s, pricing) : null), today),
    [byAccount, activitiesBy, settings, pricing, today],
  );
  const view = useMemo(() => joinViews(parts, settings), [parts, settings]);
  const activities = useMemo(() => allActivities(parts), [parts]);
  const holdingsOf = useCallback((id: string | null) => (id ? (holdings.get(id) ?? null) : null), [holdings]);
  const todos = useMemo(
    () =>
      todoItems(
        view,
        loaded ? needsInput(data.awards, today) : [],
        [...new Set(accounts.flatMap((a) => accountProblem(a.status) ?? []))],
        accountMismatches(parts, holdingsOf, settings),
      ),
    [view, data.awards, today, accounts, loaded, holdingsOf, parts, settings],
  );

  const partOfLot = (key: string | undefined): AccountPart | undefined => (key ? parts.find((x) => x.view.rowByKey.has(key)) : undefined);
  const partOfActivity = (id: string): AccountPart | undefined => parts.find((x) => x.activities?.some((a) => a.id === id));
  /** The Wealthfolio account a part's shares are in, when it can be written to. */
  const accountOf = (part: AccountPart | undefined): HostAccount | null => (part?.accountId ? (usable.get(part.accountId) ?? null) : null);
  const accountOfLot = (key: string | undefined) => accountOf(partOfLot(key));
  const partOfTodo = (t: TodoItem): AccountPart | undefined => {
    switch (t.kind) {
      case "history":
        return parts.find((x) => x.accountId === t.before.accountId);
      case "reconcile":
        return parts.find((x) => x.accountId === t.accountId);
      case "delivery":
        return partOfLot(t.pending.group.lots[0]?.key);
      case "partial":
        return partOfLot(t.partial.group.lots[0]?.key);
      case "stale-link":
        return partOfLot(t.stale.lot.key);
      case "stale-sale":
        return parts.find((x) => x.view.staleSales.some((s) => s.activityId === t.stale.activityId));
      case "sale":
        return partOfActivity(t.activity.id);
      default:
        return undefined;
    }
  };
  /** The deliveries to log, by the account they go to. */
  const batches = (groups: readonly DeliveryGroup[]): { account: HostAccount; groups: DeliveryGroup[] }[] => {
    const by = new Map<string, { account: HostAccount; groups: DeliveryGroup[] }>();
    for (const g of groups) {
      const to = accountOfLot(g.lots[0]?.key);
      if (!to) continue;
      const batch = by.get(to.id) ?? { account: to, groups: [] };
      batch.groups.push(g);
      by.set(to.id, batch);
    }
    return [...by.values()];
  };

  const run = useCallback(async (fn: () => Promise<string | null>): Promise<boolean> => {
    setBusy(true);
    try {
      const done = await fn();
      if (done) runtime.toast.success(done);
      return true;
    } catch (e) {
      runtime.toast.error(describeError(e));
      return false;
    } finally {
      setBusy(false);
    }
  }, [runtime]);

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
    if (view.newSplits.length === 0) return;
    const key = JSON.stringify([view.newSplits, [...holdings].map(([id, m]) => [id, [...m]])]);
    if (splitsDone.current === key) return;
    splitsDone.current = key;
    const decided = view.newSplits.map((s) => ({ split: s, how: decideSplit(parts, s, holdingsOf, settings) })).filter((d) => d.how !== "unknown");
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
  }, [view, parts, holdings, holdingsOf, settings, actions, run]);

  const doLog = () =>
    run(async () => {
      const todo = batches(confirmLog ?? []);
      if (todo.length === 0) return null;
      const results: LogResult[] = [];
      const errors: string[] = [];
      for (const b of todo) {
        try {
          results.push(...(await actions.logToWealthfolio(b.account, activityPlan(b.groups))));
        } catch (e) {
          errors.push(todo.length > 1 ? `${b.account.name}: ${describeError(e)}` : describeError(e));
        }
      }
      if (errors.length === todo.length) throw new Error(errors.join(" "));
      setConfirmLog(null);
      await read();
      const failed = [...errors, ...results.flatMap((r) => r.error ?? [])];
      const logged = results.filter((r) => !r.error).length;
      if (failed.length) {
        runtime.toast.error(`Logged ${logged}${errors.length ? "" : ` of ${results.length}`}. ${failed.join(" ")}`);
        return null;
      }
      return `Logged ${results.length} ${results.length === 1 ? "activity" : "activities"} to ${todo.map((b) => b.account.name).join(" and ")}.`;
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
    runtime.navigate(`/activities?tab=investments&activity=${encodeURIComponent(id)}`).catch((e) => runtime.toast.error(`Could not open the transaction: ${describeError(e)}`));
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
    // Selling writes a SELL to the lot's equity account, so the shares must be there: linked or in the opening position.
    const inAccount = lot.activityIds.length > 0 || view.preHistory.has(lot.key);
    return [
      ...(accountOfLot(lot.key) && inAccount && held > 0 ? [{ label: "Sell...", icon: Icons.ArrowUpRight, onClick: () => setSellLot(lot) }] : []),
      ...(() => {
        const award = lot.type === "rsu" ? data.awards.find((a) => a.id === lot.parentId) : undefined;
        const vest = award?.vests.find((v) => v.id === lot.sourceId);
        return award && vest ? [{ label: "Edit recorded vest...", onClick: () => setRecord({ award, vest }) }] : [];
      })(),
      ...(partOfLot(lot.key)?.activities ? [{ label: "Link to a Wealthfolio activity...", icon: Icons.Link, onClick: () => setLinkTarget(targetOfLot(lot)) }] : []),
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
      ...(view.preHistory.has(lot.key) ? [{ label: "Edit shares held when the account's history starts...", onClick: () => setHistoryOf({ accountId: partOfLot(lot.key)?.accountId ?? null, symbol: lot.symbol }) }] : []),
      ...(lot.activityIds.length === 0 && !(view.salesByLot.get(lot.key) ?? []).some((s) => s.beforeTracking)
        ? [
            lot.notTracked
              ? { label: "Track in Wealthfolio again", onClick: () => setNotTracked([lot.key], false, `The ${name}`) }
              : { label: "Don't track in Wealthfolio", onClick: () => setNotTracked([lot.key], true, `The ${name}`) },
          ]
        : []),
    ];
  };

  const historyItem = historyOf ? view.beforeHistory.find((b) => b.symbol === historyOf.symbol && b.accountId === historyOf.accountId) : undefined;

  const logTo = batches(confirmLog ?? []);
  const sellTo = accountOfLot(sellLot?.key);

  const dialogs = (
    <>
      <AlertDialog open={confirmLog != null} onOpenChange={(o) => !o && setConfirmLog(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Log to Wealthfolio?</AlertDialogTitle>
            <AlertDialogDescription>
              {logTo.length && confirmLog
                ? `Adds ${confirmLog.length} transfer${confirmLog.length === 1 ? "" : "s"} in to ${logTo.map((b) => b.account.name).join(" and ")}. These are real shares, so your net worth in Wealthfolio changes. You can delete them in Wealthfolio later.`
                : ""}
            </AlertDialogDescription>
          </AlertDialogHeader>
          {confirmLog ? (
            <ul className="space-y-1 text-sm">
              {logTo.flatMap((b) => b.groups.map((g) => (
                <li key={g.id} className="tabular-nums">
                  {fmtDate(g.date)}: {shown.fmtShares(g.shares)} {g.symbol} at {shown.fmtPrice(g.unitPrice)} ({LOT_LABEL[g.type].long})
                  {g.lots
                    .filter((l) => l.cover)
                    .map((l) => `, then a sale of ${shown.fmtShares(l.cover!.shares)} at ${shown.fmtPrice(l.cover!.price)} to cover tax`)
                    .join("")}
                  {logTo.length > 1 ? ` to ${b.account.name}` : ""}
                </li>
              )))}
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
        activities={partOfLot(linkTarget?.keys[0])?.activities ?? []}
        symbols={trackedSymbols(data)}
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
            view={partOfActivity(pick.id)?.view ?? view}
            onClose={() => setPick(null)}
            onSave={async (sale, allocations, writeNote) => {
              await actions.applyLotChanges({ sales: applyAllocation(sale, allocations) });
              let text = `Mapped the ${fmtDate(sale.date)} ${outWord(sale.type === "TRANSFER_OUT")}.`;
              if (writeNote) {
                const raw = [...host.values()].flat().find((h) => h.id === sale.id);
                if (raw) {
                  // The note goes in the shares of the sale's own date.
                  await writeLotNote(runtime.activities, raw, scaleLotNote(allocationNote(allocations, view.lots), 1 / (sale.noteScale ?? 1)));
                  await read();
                  text += " The lot note was added to its comment in Wealthfolio.";
                }
              }
              setPick(null);
              runtime.toast.success(text);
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
                runtime.toast.success(`Recorded the ${fmtDate(record.vest.vestDate)} vest. It now shows under Vested shares on the Awards tab.`);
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
              runtime.toast.success(`Recorded the ${fmtDate(next.purchaseDate)} ESPP purchase. Link or log its shares from the review list.`);
            }}
          />
        )}
      </ItemDialog>

      <ItemDialog item={sellLot} onClose={() => setSellLot(null)}>
        {(sellLot) =>
          sellTo ? (
            <SellBody
              lot={sellLot}
              held={view.held.get(sellLot.key) ?? 0}
              price={pricing ? currentPriceFor(sellLot.symbol, pricing) : null}
              today={today}
              account={sellTo.name}
              onClose={() => setSellLot(null)}
              onSave={async (row) => {
                await actions.sellInWealthfolio(sellTo, row);
                setSellLot(null);
                await read();
                runtime.toast.success(`Sold ${shown.fmtShares(row.quantity)} ${row.symbol} from the ${fmtDate(sellLot.acquired)} ${lotName(sellLot)} in ${sellTo.name}. You can edit or delete it in Wealthfolio.`);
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
              runtime.toast.success(`Applied the ${splitLabel(split.ratio)} ${split.symbol} split of ${fmtDate(split.date)}. Undo it in Settings if it was wrong.`);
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
              runtime.toast.success(`Recorded the ${fmtDate(sale.sellDate)} ${sale.kind === "moved" ? "move" : "sale"} of ${shown.fmtShares(sale.shares)} shares. Nothing changed in Wealthfolio.`);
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
              runtime.toast.success(`Recorded which ${historyItem.symbol} shares were in the account on ${fmtDate(historyItem.start)}. The rest count as sold or moved before then.`);
            }}
          />
        )}
      </ItemDialog>
    </>
  );

  return {
    view,
    activities,
    accounts: accounts.map((a) => a.status),
    accountName: (t) => (accounts.length > 1 ? (accountOf(partOfTodo(t))?.name ?? null) : null),
    canLog: (g) => accountOfLot(g.lots[0]?.key) != null,
    reading,
    busy,
    todos,
    reviewOpen,
    setReviewOpen,
    read: () => void read(),
    openSettings,
    openAccount: (id) => {
      runtime.navigate(`/accounts/${encodeURIComponent(id)}`).catch((e) => runtime.toast.error(`Could not open ${usable.get(id)?.name ?? "the account"}: ${describeError(e)}`));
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
    editBeforeHistory: ({ accountId, symbol }) => setHistoryOf({ accountId, symbol }),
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
    acceptDifference: ({ symbol, addon, wealthfolio, accountId }) =>
      void run(async () => {
        await actions.saveSettings({ ...settings, reconcileAck: { ...settings.reconcileAck, [ackKey(accountId ?? null, symbol, settings)]: `${addon}|${wealthfolio}` } });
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

function accountState(accountId: string | null, all: HostAccount[] | { error: string } | null, plan: string | undefined): AccountState {
  if (!all) return { state: "loading" };
  if (!Array.isArray(all)) return { state: "error", message: all.error };
  const a = accountId ? all.find((x) => x.id === accountId) : undefined;
  if (!a) return { state: "none", ...(plan ? { plan } : {}) };
  return writableAccounts(all).some((c) => c.id === a.id) ? { state: "ok", account: a } : { state: "unusable", name: a.name };
}

/** The plan to name for an account, when there are several. */
function planNameOf(accountId: string | null, records: Pick<Data, "awards" | "offerings">, settings: Data["settings"]): string | undefined {
  if (settings.plans.length === 1) return undefined;
  const rec = [...records.awards, ...records.offerings][0];
  return (rec ? planOf(rec, settings) : settings.plans.find((p) => p.accountId === accountId))?.name;
}

function accountProblem(a: AccountState): string | null {
  switch (a.state) {
    case "none":
      if (a.plan) return `Choose the account that shares of ${a.plan} arrive in.`;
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
