import { useMemo } from "react";
import { Badge, Card, CardContent, Icons, Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@wealthfolio/ui";
import type { EsppOffering } from "equity-core";
import { fmtCurrency, fmtDate, fmtPrice, fmtShares } from "../format";
import { esppRows } from "../viewModel";
import { ActionsMenu } from "./menus";
import { CardHeading } from "./parts";
import type { Openers, TabProps } from "./types";

const COLUMNS = 12;

export function EsppTab({ data, pricing, open }: TabProps) {
  const { rows, excludedCount } = useMemo(() => esppRows(data.offerings, pricing), [data.offerings, pricing]);
  // Offerings with nothing to list (no purchases yet, or all skipped/after leave date) still get a row,
  // so a freshly saved offering never vanishes and stays editable.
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
        <CardHeading kicker="ESPP" title="Purchases" />
        {excludedCount > 0 ? (
          <p className="text-muted-foreground text-xs">
            Excludes {excludedCount} expected purchase{excludedCount === 1 ? "" : "s"} after leave date.
          </p>
        ) : null}
        <p className="text-muted-foreground text-xs">
          Prices are per share. Subscription price is the price on the offering date; purchase FMV is the price on the purchase date; purchase price is what you
          paid after the discount (with lookback, off the lower of the two). Amount paid is purchase price × shares.
        </p>
        <Table aria-label="ESPP purchases">
          <TableHeader>
            <TableRow>
              <TableHead>Purchase date</TableHead>
              <TableHead>Offering date</TableHead>
              <TableHead className="text-end">Shares</TableHead>
              <TableHead className="text-end">Subscription price</TableHead>
              <TableHead className="text-end">Purchase FMV</TableHead>
              <TableHead className="text-end">Purchase price</TableHead>
              <TableHead className="text-end">Amount paid</TableHead>
              <TableHead className="text-end">Current value</TableHead>
              <TableHead className="text-end">Gain</TableHead>
              <TableHead>Qualifying date</TableHead>
              <TableHead>Status</TableHead>
              <TableHead className="w-10">
                <span className="sr-only">Actions</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((r) => (
              <TableRow key={r.key}>
                <TableCell>
                  {fmtDate(r.purchase.purchaseDate)}
                  {r.purchase.status === "forecast" ? (
                    <Badge variant="outline" className="ms-2">
                      Expected
                    </Badge>
                  ) : null}
                  <div className="text-muted-foreground text-xs">{r.offering.symbol}</div>
                </TableCell>
                <TableCell>{fmtDate(r.offering.offeringDate)}</TableCell>
                <TableCell className="text-end tabular-nums">{fmtShares(r.purchase.shares)}</TableCell>
                <TableCell className="text-end tabular-nums">{fmtPrice(r.offering.offeringFmv)}</TableCell>
                <TableCell className="text-end tabular-nums">{fmtPrice(r.purchase.purchaseFmv)}</TableCell>
                <TableCell className="text-end tabular-nums">
                  {fmtPrice(r.purchase.price)}
                  <div className="text-muted-foreground text-xs">{discountNote(r.offering)}</div>
                </TableCell>
                <TableCell className="text-end tabular-nums">{fmtCurrency(r.purchase.totalPaid)}</TableCell>
                <TableCell className="text-end tabular-nums">{fmtCurrency(r.currentValue)}</TableCell>
                <TableCell className={`text-end tabular-nums ${r.gain == null ? "" : r.gain >= 0 ? "text-success" : "text-destructive"}`}>{fmtCurrency(r.gain)}</TableCell>
                <TableCell>{fmtDate(r.qualifyingDate)}</TableCell>
                <TableCell>
                  <Badge variant={r.status.qualified ? "success-subtle" : "warning-subtle"}>{r.status.label}</Badge>
                </TableCell>
                <TableCell>
                  <OfferingActions offering={r.offering} open={open} />
                </TableCell>
              </TableRow>
            ))}
            {bare.map((o) => (
              <TableRow key={o.id}>
                <TableCell>
                  <Badge variant="outline">No purchases</Badge>
                  <div className="text-muted-foreground text-xs">{o.symbol}</div>
                </TableCell>
                <TableCell>{fmtDate(o.offeringDate)}</TableCell>
                <TableCell />
                <TableCell className="text-end tabular-nums">{fmtPrice(o.offeringFmv)}</TableCell>
                <TableCell colSpan={COLUMNS - 5} className="text-muted-foreground text-sm">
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

function OfferingActions({ offering, open }: { offering: EsppOffering; open: Openers }) {
  return (
    <ActionsMenu
      label={`Actions for ${offering.symbol} offering of ${offering.offeringDate}`}
      size="icon-sm"
      actions={[
        { label: "Edit offering", icon: Icons.Pencil, onClick: () => open.editOffering(offering) },
        { label: "Delete offering", icon: Icons.Trash, destructive: true, onClick: () => open.deleteOffering(offering) },
      ]}
    />
  );
}
