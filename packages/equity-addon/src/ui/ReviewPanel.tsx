/**
 * The Overview's review list, in the style of Wealthfolio's activity review: a slim amber banner while
 * anything needs the owner, and one list (collapsed until Review is clicked) with a main action per row.
 */
import { useState } from "react";
import {
  Alert,
  AlertAction,
  AlertDescription,
  AlertTitle,
  Badge,
  Button,
  Card,
  CardContent,
  Icons,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@wealthfolio/ui";
import { fmtDate, fmtPrice, fmtShares } from "../format";
import { loggable, splitLabel, type TodoItem } from "../lotsView";
import { awardLabel } from "../viewModel";
import { ActionsMenu, type MenuAction } from "./menus";
import { CardHeading } from "./parts";
import { describeCandidate, type Sync } from "./sync";

const KIND: Record<TodoItem["kind"], string> = {
  setup: "Setup",
  vesting: "Vesting",
  history: "Before history",
  delivery: "Not in Wealthfolio",
  sale: "Sale",
  skipped: "Skipped",
  "stale-link": "Changed in Wealthfolio",
  "stale-sale": "Changed in Wealthfolio",
  purchase: "ESPP purchase",
  partial: "Partly linked",
  reconcile: "Shares differ",
  split: "Stock split",
};

/** Amber banner while anything needs the owner; never dismissed, gone once the list is empty. */
export function ReviewBanner({ sync }: { sync: Sync }) {
  const n = sync.todos.length;
  if (n === 0) return null;
  return (
    <Alert variant="warning" role="status" className="px-3 py-2">
      <Icons.AlertTriangle />
      <AlertTitle className="font-normal">
        {n} {n === 1 ? "item needs" : "items need"} your attention
      </AlertTitle>
      <AlertDescription className="text-xs">Vests and purchases to record, shares to add to Wealthfolio, sales to map to lots.</AlertDescription>
      <AlertAction>
        <Button size="sm" onClick={() => sync.setReviewOpen(!sync.reviewOpen)}>
          {sync.reviewOpen ? "Hide" : "Review"}
        </Button>
      </AlertAction>
    </Alert>
  );
}

export function ReviewPanel({ sync }: { sync: Sync }) {
  const [showHidden, setShowHidden] = useState(false);
  if (!sync.reviewOpen) return null;
  const { todos, account, view } = sync;
  const canLog = account.state === "ok";
  const ready = loggable(view.pending);
  const hidden = view.notTracked;

  return (
    <Card>
      <CardContent className="space-y-3 pt-6">
        <CardHeading
          kicker="Review"
          title={todos.length ? `${todos.length} to review` : "Nothing needs your attention"}
          aside={
            <div className="flex items-center gap-2">
              {ready.length > 1 ? (
                <Button size="sm" disabled={!canLog || sync.busy} onClick={() => sync.log(ready)}>
                  Log {ready.length} without a match
                </Button>
              ) : null}
              <Button size="sm" variant="outline" onClick={sync.read} disabled={account.state !== "ok" || sync.reading}>
                <Icons.Refresh className="size-4" aria-hidden="true" />
                {sync.reading ? "Reading..." : "Check again"}
              </Button>
              <Button size="sm" variant="ghost" onClick={() => sync.setReviewOpen(false)}>
                Hide
              </Button>
            </div>
          }
        />
        <p className="text-muted-foreground text-xs">
          {account.state === "ok" ? (
            <>
              Equity account:{" "}
              <button type="button" className="underline" onClick={sync.openAccount}>
                {account.account.name}
              </button>
              .{" "}
              <button type="button" className="underline" onClick={sync.openSettings}>
                Change in Settings
              </button>
            </>
          ) : null}
        </p>
        {todos.length ? (
          <Table aria-label="Items to review">
            <TableHeader>
              <TableRow>
                <TableHead>Date</TableHead>
                <TableHead>Type</TableHead>
                <TableHead>What</TableHead>
                <TableHead className="text-end">Shares</TableHead>
                <TableHead className="w-48">
                  <span className="sr-only">Actions</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {todos.map((t) => (
                <TodoRow key={t.key} t={t} sync={sync} canLog={canLog} />
              ))}
            </TableBody>
          </Table>
        ) : null}
        {hidden.length ? (
          <div className="space-y-2">
            <button type="button" className="text-muted-foreground text-xs underline" onClick={() => setShowHidden(!showHidden)}>
              {showHidden ? "Hide" : "Show"} {hidden.length} hidden {hidden.length === 1 ? "item" : "items"} (not tracked or kept skipped)
            </button>
            {showHidden ? (
              <ul className="space-y-1 text-sm">
                {hidden.map((it) => (
                  <li key={it.key} className="flex items-center justify-between gap-3">
                    <span className="tabular-nums">
                      {fmtDate(it.date)} · {it.type} {it.source} · {fmtShares(it.shares)} sh · {it.vest?.status === "skipped" || it.purchase?.status === "skipped" ? "kept skipped" : "not tracked"}
                    </span>
                    <Button size="sm" variant="outline" disabled={sync.busy} onClick={() => sync.setNotTracked([it.key], false, `The ${fmtDate(it.date)} ${it.type === "RSU" ? "vest" : "purchase"}`)}>
                      Restore
                    </Button>
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}

function TodoRow({ t, sync, canLog }: { t: TodoItem; sync: Sync; canLog: boolean }) {
  const { what, detail, shares, primary, menu } = describe(t, sync, canLog);
  return (
    <TableRow className="bg-warning/5">
      <TableCell className="relative">
        <span className="bg-warning absolute inset-y-0 start-0 w-[3px]" aria-hidden="true" />
        {"date" in t ? fmtDate(t.date) : t.kind === "reconcile" ? "Now" : ""}
        {"symbol" in t ? <div className="text-muted-foreground text-xs">{t.symbol}</div> : null}
      </TableCell>
      <TableCell>
        <Badge variant="secondary">{KIND[t.kind]}</Badge>
      </TableCell>
      <TableCell className="text-sm">
        {what}
        {detail ? <div className="text-muted-foreground text-xs">{detail}</div> : null}
      </TableCell>
      <TableCell className="text-end tabular-nums">{shares == null ? "" : fmtShares(shares)}</TableCell>
      <TableCell>
        <div className="flex items-center justify-end gap-1">
          {primary ? (
            <Button size="sm" disabled={primary.disabled || sync.busy} onClick={primary.onClick} title={primary.title}>
              {primary.label}
            </Button>
          ) : null}
          {menu.length ? <ActionsMenu label={`More actions for ${KIND[t.kind].toLowerCase()} ${"date" in t ? t.date : "symbol" in t ? t.symbol : ""}`} size="icon-sm" actions={menu} /> : null}
        </div>
      </TableCell>
    </TableRow>
  );
}

interface Described {
  what: string;
  detail?: string;
  shares?: number;
  primary?: { label: string; onClick: () => void; disabled?: boolean; title?: string };
  menu: MenuAction[];
}

function describe(t: TodoItem, sync: Sync, canLog: boolean): Described {
  switch (t.kind) {
    case "setup":
      return { what: t.text, primary: { label: "Open Settings", onClick: sync.openSettings }, menu: [] };
    case "vesting":
      return {
        what: "Vest date passed: record what you received",
        detail: `Award ${awardLabel(t.award)} · forecast ${fmtShares(t.vest.shares)} shares`,
        shares: t.vest.shares,
        primary: { label: "Record actuals", onClick: () => sync.recordVest(t.award, t.vest) },
        menu: [
          { label: "Not yet (ask again in a week)", onClick: () => sync.snoozeVest(t.award, t.vest) },
          { label: "Skip (handled elsewhere)", onClick: () => sync.skipVest(t.award, t.vest) },
        ],
      };
    case "history":
      return {
        what: `${t.before.lots.length} vests and purchases from before the account's history`,
        detail: `Say which made up the ${fmtShares(t.before.openingShares)} shares the account starts with`,
        primary: { label: "Enter shares", onClick: () => sync.editBeforeHistory(t.symbol) },
        menu: [],
      };
    case "delivery": {
      const { group: g, candidates } = t.pending;
      const kind = g.type === "espp" ? "ESPP purchase" : "RSU vest";
      const label = `The ${fmtDate(g.date)} ${g.type === "espp" ? "purchase" : "vest"}`;
      const keys = g.lots.map((l) => l.key);
      const notTracked: MenuAction = { label: "Don't track in Wealthfolio", onClick: () => sync.setNotTracked(keys, true, label) };
      if (candidates && candidates.length > 0) {
        // One click links only an exact match; anything else is a choice.
        const exact = candidates.length === 1 && candidates[0]!.quantityMatch === "exact";
        return {
          what: `${kind} at ${fmtPrice(g.unitPrice)}`,
          detail: `Possible match: ${describeCandidate(candidates[0]!, g)}${candidates.length > 1 ? ` (+${candidates.length - 1} more)` : ""}`,
          shares: g.shares,
          primary: exact ? { label: "Link", onClick: () => sync.linkGroup(g, candidates[0]!) } : { label: "Choose match", onClick: () => sync.chooseLink(g) },
          menu: [
            ...(exact ? [] : candidates.map((c) => ({ label: `Link to ${describeCandidate(c, g)}`, onClick: () => sync.linkGroup(g, c) }))),
            ...(canLog ? [{ label: "Log anyway (adds a second activity)", onClick: () => sync.log([g]) }] : []),
            notTracked,
          ],
        };
      }
      return {
        what: `${kind} at ${fmtPrice(g.unitPrice)}`,
        detail: candidates == null ? (canLog ? "Checking Wealthfolio..." : "Choose the equity account first") : "No match in Wealthfolio: log it as a transfer in",
        shares: g.shares,
        primary: { label: "Log", onClick: () => sync.log([g]), disabled: !canLog || candidates == null },
        menu: [...(candidates != null ? [{ label: "Link to another activity...", onClick: () => sync.chooseLink(g) }] : []), notTracked],
      };
    }
    case "sale":
      return {
        what:
          t.activity.type === "TRANSFER_OUT"
            ? "Transfer out: pick the vests or purchases the shares came from"
            : `Sale at ${fmtPrice(t.activity.unitPrice)}: pick the vests or purchases it came from`,
        detail: t.reason,
        shares: t.activity.quantity,
        primary: { label: "Pick lots", onClick: () => sync.pickLots(t.activity) },
        menu: [],
      };
    case "stale-link": {
      const { lot, activityId } = t.stale;
      return {
        what: `${lot.type === "espp" ? "ESPP purchase" : "Vest"} is linked to an activity that is no longer in the equity account`,
        detail: `Activity ${activityId}. It was deleted, or the equity account changed.`,
        shares: lot.shares,
        primary: { label: "Remove link", onClick: () => sync.dropLink(lot, activityId) },
        menu: [],
      };
    }
    case "purchase": {
      const { offering, purchase } = t.due;
      return {
        what: "ESPP purchase date passed: record what you bought",
        detail: `Offering ${fmtDate(offering.offeringDate)} · forecast ${fmtShares(purchase.shares)} shares`,
        shares: purchase.shares,
        primary: { label: "Record purchase", onClick: () => sync.recordPurchase(t.due) },
        menu: [{ label: "No purchase was made", onClick: () => sync.skipPurchase(t.due) }],
      };
    }
    case "partial": {
      const { group: g, linkedShares } = t.partial;
      return {
        what: `${g.type === "espp" ? "ESPP purchase" : "RSU vest"} only partly linked`,
        detail: `Linked deposits add up to ${fmtShares(linkedShares)} of ${fmtShares(g.shares)} shares. Link the other deposit, or edit the shares if they are wrong.`,
        shares: g.shares,
        primary: { label: "Link another deposit", onClick: () => sync.chooseLink(g) },
        menu: [],
      };
    }
    case "split":
      return {
        what: `${splitLabel(t.split.ratio)} split in Wealthfolio: are your records here pre-split or post-split?`,
        detail: "Wealthfolio's holding didn't settle it. Apply restates records before the split; if you entered them in post-split shares already, only note it.",
        primary: { label: "Apply split", onClick: () => sync.openSplit(t.split) },
        menu: [{ label: "Records are already in post-split shares", onClick: () => sync.noteSplit(t.split) }],
      };
    case "reconcile":
      return {
        what: `This addon counts ${fmtShares(t.addon)} ${t.symbol} in the equity account; Wealthfolio holds ${fmtShares(t.wealthfolio)}`,
        detail: "A sale, transfer or deposit may be missing on one side. Check the account's activities.",
        primary: { label: "Open account", onClick: sync.openAccount },
        menu: [{ label: "This difference is expected", onClick: () => sync.acceptDifference(t.symbol, t.addon, t.wealthfolio) }],
      };
    case "stale-sale":
      return {
        what: "A mapped sale or transfer out changed in Wealthfolio",
        detail: t.stale.reason,
        shares: t.stale.shares,
        primary: { label: "Remove mapping", onClick: () => sync.unmapSale(t.stale.activityId, t.stale.sellDate) },
        menu: [],
      };
    case "skipped": {
      const it = t.item;
      const label = `The ${fmtDate(it.date)} ${it.type === "RSU" ? "vest" : "purchase"}`;
      return {
        what: `${it.type === "RSU" ? "Vest" : "ESPP purchase"} marked skipped (${it.source})`,
        detail: "If the shares arrived, mark them received",
        shares: it.shares,
        primary: { label: "Mark as received", onClick: () => sync.markReceived(it) },
        menu: [{ label: "Keep skipped", onClick: () => sync.setNotTracked([it.key], true, label) }],
      };
    }
  }
}
