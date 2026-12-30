/**
 * Per-lot display shared by the Awards, ESPP and Activity tabs and the review list: the held / sold status,
 * wash-sale notes, gains, and one-line descriptions of Wealthfolio activities.
 */
import { Badge, Button, Icons, TableCell } from "@wealthfolio/ui";
import { WASH_SALE_DAYS, type AccountActivity, type DeliveryGroup, type LinkCandidate, type LotRow, type WashSaleFlag } from "equity-core";
import { fmtCurrency, fmtDate, fmtPrice, fmtShares, shown } from "../format";
import { holdingLabel } from "../lotsView";
import type { Sync } from "./sync";

/** `inDialog`: values are always shown (see `shown`). */
export const describeActivity = (a: AccountActivity, inDialog = false) => {
  const f = inDialog ? shown : { fmtShares, fmtPrice };
  return `${a.type === "BUY" ? "Buy" : a.type === "TRANSFER_IN" ? "Transfer in" : a.type} ${fmtDate(a.date)}, ${f.fmtShares(a.quantity)} sh at ${f.fmtPrice(a.unitPrice)}${a.comment ? ` (${a.comment})` : ""}`;
};

/** `g`: the delivery the candidate is for; a candidate for one of its several lots says so. */
export const describeCandidate = (c: LinkCandidate, g?: DeliveryGroup) =>
  `${c.activity.type === "BUY" ? "Buy" : "Transfer in"} ${fmtDate(c.activity.date)}, ${fmtShares(c.activity.quantity)} sh${g && c.lotKeys.length < g.lots.length ? " (one vest)" : c.quantityMatch === "exact" ? "" : c.quantityMatch === "partial" ? " (part)" : " (more)"}`;

/** Held / sold badge, the sale dates, and a warning when the shares are not in Wealthfolio. */
export function LotStatus({ row, sync }: { row: LotRow; sync: Sync }) {
  const sales = sync.view.salesByLot.get(row.lot.key) ?? [];
  const dates = (moved: boolean) => [...new Set(sales.filter((s) => !s.beforeTracking && (s.kind === "moved") === moved).map((s) => `${fmtDate(s.sellDate)}${s.cover ? " (to cover tax)" : s.activityId ? "" : " (by hand)"}`))];
  const soldOn = dates(false);
  const movedOn = dates(true);
  const missing = !row.inWealthfolio && !row.lot.notTracked && !sync.view.preHistory.has(row.lot.key) && !sync.view.unread.has(row.lot.key);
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

/** A lot's gain, green or red, with its realized part under it while shares are still held. `empty` shows a dash. */
export function GainCell({ gain, realized, held, empty = false }: { gain: number | null; realized: number | null | undefined; held: number; empty?: boolean }) {
  return (
    <TableCell className={`text-end tabular-nums ${gainClass(gain)}`}>
      {empty ? "–" : fmtCurrency(gain)}
      {realized != null && held > 0 ? <div className="text-muted-foreground text-xs">realized {fmtCurrency(realized)}</div> : null}
    </TableCell>
  );
}

export const gainClass = (n: number | null) => (n == null ? "" : n >= 0 ? "text-success" : "text-destructive");
