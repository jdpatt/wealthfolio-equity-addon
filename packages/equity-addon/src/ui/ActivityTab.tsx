/**
 * Timeline of everything the addon tracks: vests and purchases received, and sales and moves out of
 * them, newest first, with where each one stands in Wealthfolio. Read-only; built from stored records.
 */
import { useMemo, useState } from "react";
import { AnimatedToggleGroup, Badge, Card, CardContent, Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@wealthfolio/ui";
import { fmtCurrency, fmtDate, fmtPrice, fmtShares } from "../format";
import { activityRows, type ActivityKind, type ActivityRow } from "../lotsView";
import { CardHeading, SelectField } from "./parts";
import { describeActivity, gainClass, WashSaleNote } from "./lotStatus";
import type { TabProps } from "./types";

type Filter = "all" | "in" | "sold" | "moved";
const FILTERS: { value: Filter; label: string }[] = [
  { value: "all", label: "All" },
  { value: "in", label: "Received" },
  { value: "sold", label: "Sold" },
  { value: "moved", label: "Moved out" },
];
const IN_FILTER: Record<ActivityKind, Filter | null> = { vest: "in", purchase: "in", sale: "sold", cover: "sold", moved: "moved", before: "moved", split: null };

const KIND: Record<ActivityKind, { label: string; variant: "outline" | "secondary" | "success-subtle" }> = {
  vest: { label: "RSU vest", variant: "success-subtle" },
  purchase: { label: "ESPP purchase", variant: "success-subtle" },
  sale: { label: "Sale", variant: "secondary" },
  cover: { label: "Sold to cover", variant: "secondary" },
  moved: { label: "Moved out", variant: "outline" },
  before: { label: "Before history", variant: "outline" },
  split: { label: "Stock split", variant: "outline" },
};

const ALL = "*";

export function ActivityTab({ data, sync }: TabProps) {
  const rows = useMemo(() => activityRows(sync.view, data, sync.activities, data.settings.splits), [sync.view, data, sync.activities]);
  const [filter, setFilter] = useState<Filter>("all");
  const symbols = useMemo(() => [...new Set(rows.map((r) => r.symbol))].sort(), [rows]);
  const [symbol, setSymbol] = useState<string>(ALL);
  const shown = rows.filter((r) => (filter === "all" || IN_FILTER[r.kind] === filter) && (symbol === ALL || r.symbol === symbol));

  return (
    <Card>
      <CardContent className="space-y-3 pt-6">
        <CardHeading
          kicker="Activity"
          title="Received, sold and moved"
          aside={
            <div className="flex flex-wrap items-end justify-end gap-2">
              {symbols.length > 1 ? (
                <SelectField label="Symbol" value={symbol} options={[{ value: ALL, label: "All symbols" }, ...symbols.map((s) => ({ value: s, label: s }))]} onChange={setSymbol} />
              ) : null}
              <AnimatedToggleGroup<Filter> variant="default" size="sm" rounded="full" className="bg-muted/60 p-1" items={FILTERS} value={filter} onValueChange={setFilter} aria-label="Show" />
            </div>
          }
        />
        <p className="text-muted-foreground text-xs">
          From the vests, purchases and sale mappings recorded here. Price is the cost per share for what was received and the sale price for sales. To change an entry, use its
          row's menu on the Awards or ESPP tab.
        </p>
        {shown.length === 0 ? (
          <p className="text-muted-foreground py-6 text-center text-sm">{rows.length === 0 ? "Nothing recorded yet. Vests and purchases appear here once recorded." : "Nothing matches."}</p>
        ) : (
          <Table aria-label="Equity activity">
            <TableHeader>
              <TableRow>
                <TableHead>Date</TableHead>
                <TableHead>Type</TableHead>
                <TableHead>From</TableHead>
                <TableHead className="text-end">Shares</TableHead>
                <TableHead className="text-end">Price</TableHead>
                <TableHead className="text-end">Gain</TableHead>
                <TableHead>In Wealthfolio</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {shown.map((r) => (
                <TableRow key={r.key}>
                  <TableCell className="tabular-nums">
                    {fmtDate(r.date)}
                    <div className="text-muted-foreground text-xs">{r.symbol}</div>
                  </TableCell>
                  <TableCell>
                    <Badge variant={KIND[r.kind].variant}>{KIND[r.kind].label}</Badge>
                  </TableCell>
                  <TableCell className="text-sm">
                    {r.source}
                    {r.note ? <div className="text-muted-foreground text-xs">{r.note}</div> : null}
                    {r.washSale ? <WashSaleNote flag={r.washSale} /> : null}
                  </TableCell>
                  <TableCell className="text-end tabular-nums">
                    {r.kind === "split" ? "" : `${r.kind === "vest" || r.kind === "purchase" ? "" : "-"}${fmtShares(r.shares)}`}
                  </TableCell>
                  <TableCell className="text-end tabular-nums">{r.price == null ? "" : fmtPrice(r.price)}</TableCell>
                  {r.kind === "vest" && r.price != null ? (
                    // Value at vest: shares arriving, not a gain, so it is not colored.
                    <TableCell className="text-end tabular-nums">{fmtCurrency(r.shares * r.price)}</TableCell>
                  ) : (
                    <TableCell className={`text-end tabular-nums ${gainClass(r.gain)}`}>{r.gain == null ? "" : fmtCurrency(r.gain)}</TableCell>
                  )}
                  <TableCell className="text-xs">
                    <WealthfolioCell r={r} />
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </CardContent>
    </Card>
  );
}

function WealthfolioCell({ r }: { r: ActivityRow }) {
  const w = r.wealthfolio;
  switch (w.state) {
    case "linked":
      return (
        <div className="space-y-0.5">
          {w.activities.map((a) => (
            <div key={a.id}>{describeActivity(a)}</div>
          ))}
          {w.missing ? <div className="text-warning">{w.missing === 1 ? "A linked activity is" : `${w.missing} linked activities are`} no longer in the account</div> : null}
        </div>
      );
    case "opening":
      return <span className="text-muted-foreground">Part of the opening position</span>;
    case "split":
      return <span className="text-muted-foreground">Recorded here</span>;
    case "before-history":
      return <span className="text-muted-foreground">Before the account's history</span>;
    case "not-tracked":
      return <span className="text-muted-foreground">Not tracked</span>;
    case "by-hand":
      return <span className="text-muted-foreground">Entered by hand</span>;
    case "none":
      return <span className="text-warning">Not in Wealthfolio</span>;
    case "unknown":
      return <span className="text-muted-foreground">-</span>;
  }
}
