import { useMemo, useState } from "react";
import { Badge, Card, CardContent, Icons, Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@wealthfolio/ui";
import type { EsppOffering } from "equity-core";
import { fmtCurrency, fmtDate, fmtPrice, fmtShares } from "../format";
import { esppRows } from "../viewModel";
import { ActionsMenu, type MenuAction } from "./menus";
import { gainClass, lotGain, LotStatus } from "./sync";
import { CardHeading, HideSoldToggle, isGone } from "./parts";
import type { Openers, TabProps } from "./types";

/** Columns of the purchases table; the qualifying date column is shown under US tax rules only. */
const columnCount = (us: boolean) => (us ? 13 : 12);

export function EsppTab({ data, pricing, open, sync }: TabProps) {
  const { rows } = useMemo(() => esppRows(data.offerings, pricing), [data.offerings, pricing]);
  const us = data.settings.taxRules === "us";
  const columns = columnCount(us);
  // Offerings with nothing to list (no purchases yet, or all skipped/after leave date) still get a row,
  // so a freshly saved offering never vanishes and stays editable.
  const [hideSold, setHideSold] = useState(true);
  const gone = (r: (typeof rows)[number]) => {
    const lot = sync.view.rowByKey.get(`espp:${r.purchase.id}`);
    return lot != null && isGone(lot);
  };
  const soldCount = rows.filter(gone).length;
  const shown = hideSold ? rows.filter((r) => !gone(r)) : rows;
  const bare = useMemo(() => data.offerings.filter((o) => !rows.some((r) => r.offering.id === o.id)), [data.offerings, rows]);

  if (data.offerings.length === 0) {
    return (
      <Card>
        <CardContent className="space-y-1 py-10 text-center">
          <p className="font-medium">No ESPP offerings yet</p>
          <p className="text-muted-foreground text-sm">Use Add ESPP at the top right, or import data from Settings.</p>
        </CardContent>
      </Card>
    );
  }

  return (
    <Card>
      <CardContent className="space-y-3 pt-6">
        <CardHeading kicker="ESPP" title="Purchases" aside={soldCount > 0 ? <HideSoldToggle checked={hideSold} onChange={setHideSold} count={soldCount} /> : null} />
        <p className="text-muted-foreground text-xs">
          Prices are per share. Subscription price is the price on the offering date; purchase FMV is the price on the purchase date; purchase price is what you
          paid after the discount (with lookback, off the lower of the two). Amount paid is purchase price × shares. Current value is for the shares still held; gain adds
          mapped sales.
        </p>
        <Table aria-label="ESPP purchases">
          <TableHeader>
            <TableRow>
              <TableHead>Purchase date</TableHead>
              <TableHead>Offering date</TableHead>
              <TableHead className="text-end">Shares</TableHead>
              <TableHead className="text-end">Held</TableHead>
              <TableHead className="text-end">Subscription price</TableHead>
              <TableHead className="text-end">Purchase FMV</TableHead>
              <TableHead className="text-end">Purchase price</TableHead>
              <TableHead className="text-end">Amount paid</TableHead>
              <TableHead className="text-end">Current value</TableHead>
              <TableHead className="text-end">Gain</TableHead>
              {us ? <TableHead>Qualifying date</TableHead> : null}
              <TableHead>Status</TableHead>
              <TableHead className="w-10">
                <span className="sr-only">Actions</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {shown.map((r) => {
              const lot = sync.view.rowByKey.get(`espp:${r.purchase.id}`);
              const g = lot ? lotGain(lot) : null;
              const value = lot ? (lot.held > 0 ? lot.heldValue : null) : r.currentValue;
              const gain = g ? g.gain : r.gain;
              return (
              <TableRow key={r.key}>
                <TableCell>
                  <div className="flex items-center gap-2 whitespace-nowrap">
                    {fmtDate(r.purchase.purchaseDate)}
                    {r.purchase.status === "forecast" ? <Badge variant="outline">Expected</Badge> : null}
                  </div>
                  <div className="text-muted-foreground text-xs">{r.offering.symbol}</div>
                </TableCell>
                <TableCell>{fmtDate(r.offering.offeringDate)}</TableCell>
                <TableCell className="text-end tabular-nums">{fmtShares(r.purchase.shares)}</TableCell>
                <TableCell className="text-end tabular-nums">{lot ? fmtShares(lot.held) : "–"}</TableCell>
                <TableCell className="text-end tabular-nums">{fmtPrice(r.offering.offeringFmv)}</TableCell>
                <TableCell className="text-end tabular-nums">{fmtPrice(r.purchase.purchaseFmv)}</TableCell>
                <TableCell className="text-end tabular-nums">
                  {fmtPrice(r.purchase.price)}
                  <div className="text-muted-foreground text-xs">{discountNote(r.offering)}</div>
                </TableCell>
                <TableCell className="text-end tabular-nums">{fmtCurrency(r.purchase.totalPaid)}</TableCell>
                <TableCell className="text-end tabular-nums">{lot && lot.held === 0 ? "–" : fmtCurrency(value)}</TableCell>
                <TableCell className={`text-end tabular-nums ${gainClass(gain)}`}>
                  {fmtCurrency(gain)}
                  {g?.realized != null && lot!.held > 0 ? <div className="text-muted-foreground text-xs">realized {fmtCurrency(g.realized)}</div> : null}
                </TableCell>
                {us ? <TableCell>{r.qualifyingDate ? fmtDate(r.qualifyingDate) : "–"}</TableCell> : null}
                <TableCell>
                  <div className="flex flex-col items-start gap-1">
                    {r.afterLeave ? <Badge variant="warning-subtle">After leave date</Badge> : null}
                    {r.status && (!lot || lot.held > 0) ? <Badge variant={r.status.qualified ? "success-subtle" : "warning-subtle"}>{r.status.label}</Badge> : null}
                    {lot ? <LotStatus row={lot} sync={sync} /> : null}
                  </div>
                </TableCell>
                <TableCell>
                  <OfferingActions offering={r.offering} open={open} extra={lot ? sync.lotActions(lot.lot) : []} />
                </TableCell>
              </TableRow>
              );
            })}
            {bare.map((o) => (
              <TableRow key={o.id}>
                <TableCell>
                  <Badge variant="outline">No purchases</Badge>
                  <div className="text-muted-foreground text-xs">{o.symbol}</div>
                </TableCell>
                <TableCell>{fmtDate(o.offeringDate)}</TableCell>
                <TableCell />
                <TableCell />
                <TableCell className="text-end tabular-nums">{fmtPrice(o.offeringFmv)}</TableCell>
                <TableCell colSpan={columns - 6} className="text-muted-foreground text-sm">
                  {o.purchases.length === 0 ? "Edit the offering to add its purchases." : "All purchases are skipped or after the leave date."}
                </TableCell>
                <TableCell>
                  <OfferingActions offering={o} open={open} />
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </CardContent>
    </Card>
  );
}

function discountNote(o: EsppOffering): string {
  return `${o.discountPct}% off ${o.lookback ? "lower price" : "subscription"}`;
}

function OfferingActions({ offering, open, extra = [] }: { offering: EsppOffering; open: Openers; extra?: MenuAction[] }) {
  return (
    <ActionsMenu
      label={`Actions for ${offering.symbol} offering of ${offering.offeringDate}`}
      size="icon-sm"
      actions={[
        ...extra,
        { label: "Edit offering", icon: Icons.Pencil, onClick: () => open.editOffering(offering) },
        { label: "Delete offering", icon: Icons.Trash, destructive: true, onClick: () => open.deleteOffering(offering) },
      ]}
    />
  );
}
