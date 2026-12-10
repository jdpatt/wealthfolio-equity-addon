import { Fragment, useMemo, useState } from "react";
import { Area, AreaChart, CartesianGrid, ReferenceArea, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import {
  AnimatedToggleGroup,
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
import type { Award } from "equity-core";
import { valuesHidden, fmtCurrency, fmtCurrency0, fmtDate, fmtMonthShort, fmtPrice, fmtShares } from "../format";
import { awardLabel, awardShareSplit, CHART_RANGES, cumulativeSeries, unvestedRows, type ChartRange, type UnvestedRow } from "../viewModel";
import { CardHeading, HideSoldToggle, isGone, Notice } from "./parts";
import { ActionsMenu } from "./menus";
import { gainClass, lotGain, LotStatus, type Sync } from "./sync";
import type { Openers, TabProps } from "./types";

type Mode = "shares" | "value";

export function AwardsTab({ data, pricing, open, sync }: TabProps) {
  const view = useMemo(() => unvestedRows(data.awards, pricing), [data.awards, pricing]);

  if (data.awards.length === 0) {
    return (
      <Card>
        <CardContent className="space-y-1 py-10 text-center">
          <p className="font-medium">No awards yet</p>
          <p className="text-muted-foreground text-sm">Use Add award at the top right, or import data from Settings.</p>
        </CardContent>
      </Card>
    );
  }

  return (
    <div className="space-y-4">
      <VestedCard awards={data.awards} sync={sync} us={data.settings.taxRules === "us"} />
      <AwardList awards={data.awards} upcoming={view.rows} open={open} />
    </div>
  );
}

/** Vests that delivered shares: what is still held, what was sold, and whether Wealthfolio has them. */
function VestedCard({ awards, sync, us }: { awards: readonly Award[]; sync: Sync; us: boolean }) {
  const [hideSold, setHideSold] = useState(true);
  const all = sync.view.rows.filter((r) => r.lot.type === "rsu").sort((a, b) => (a.lot.acquired < b.lot.acquired ? 1 : -1));
  if (all.length === 0) return null;
  const soldCount = all.filter(isGone).length;
  const rows = hideSold ? all.filter((r) => !isGone(r)) : all;
  const byId = new Map(awards.map((a) => [a.id, a]));
  return (
    <Card>
      <CardContent className="space-y-3 pt-6">
        <CardHeading kicker="Vested" title="Vested shares" aside={soldCount > 0 ? <HideSoldToggle checked={hideSold} onChange={setHideSold} count={soldCount} /> : null} />
        <p className="text-muted-foreground text-xs">Received is net of shares withheld for tax. Cost is the FMV at vest. Gain adds the gain on held shares and on mapped sales.</p>
        <Table aria-label="Vested shares">
          <TableHeader>
            <TableRow>
              <TableHead>Vest date</TableHead>
              <TableHead>Award ID</TableHead>
              <TableHead className="text-end">Received</TableHead>
              <TableHead className="text-end">Held</TableHead>
              <TableHead className="text-end">FMV at vest</TableHead>
              <TableHead className="text-end">Held value</TableHead>
              <TableHead className="text-end">Gain</TableHead>
              {us ? <TableHead>Long-term from</TableHead> : null}
              <TableHead>Status</TableHead>
              <TableHead className="w-10">
                <span className="sr-only">Actions</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.length === 0 ? (
              <TableRow>
                <TableCell colSpan={us ? 10 : 9} className="text-muted-foreground py-6 text-center text-sm">
                  Every vest is sold or moved out.
                </TableCell>
              </TableRow>
            ) : null}
            {rows.map((r) => {
              const award = byId.get(r.lot.parentId);
              const { gain, realized } = lotGain(r);
              return (
                <TableRow key={r.lot.key}>
                  <TableCell>
                    {fmtDate(r.lot.acquired)}
                    <div className="text-muted-foreground text-xs">{r.lot.symbol}</div>
                  </TableCell>
                  <TableCell>{award ? awardLabel(award) : ""}</TableCell>
                  <TableCell className="text-end tabular-nums">{fmtShares(r.lot.shares)}</TableCell>
                  <TableCell className="text-end tabular-nums">{fmtShares(r.held)}</TableCell>
                  <TableCell className="text-end tabular-nums">{fmtPrice(r.lot.cost)}</TableCell>
                  <TableCell className="text-end tabular-nums">{r.held > 0 ? fmtCurrency(r.heldValue) : "–"}</TableCell>
                  <TableCell className={`text-end tabular-nums ${gainClass(gain)}`}>
                    {r.held > 0 || realized != null ? fmtCurrency(gain) : "–"}
                    {realized != null && r.held > 0 ? <div className="text-muted-foreground text-xs">realized {fmtCurrency(realized)}</div> : null}
                  </TableCell>
                  {us ? <TableCell>{r.held > 0 && r.longTermDate ? fmtDate(r.longTermDate) : "–"}</TableCell> : null}
                  <TableCell>
                    <LotStatus row={r} sync={sync} />
                  </TableCell>
                  <TableCell>
                    <ActionsMenu label={`Actions for the ${r.lot.acquired} vest`} size="icon-sm" actions={sync.lotActions(r.lot)} />
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </CardContent>
    </Card>
  );
}

function AwardMenu({ award, open }: { award: Award; open: Openers }) {
  return (
    <ActionsMenu
      label={`Actions for award ${awardLabel(award)}`}
      size="icon-sm"
      actions={[
        { label: "Edit award", icon: Icons.Pencil, onClick: () => open.editAward(award) },
        { label: "Delete award", icon: Icons.Trash, destructive: true, onClick: () => open.deleteAward(award) },
      ]}
    />
  );
}

/** `upcoming`: forecast vests (leave date applied); each award's open under its row. */
function AwardList({ awards, upcoming, open }: { awards: readonly Award[]; upcoming: readonly UnvestedRow[]; open: Openers }) {
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const toggle = (id: string) =>
    setExpanded((cur) => {
      const next = new Set(cur);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  return (
    <Card>
      <CardContent className="space-y-3 pt-6">
        <CardHeading kicker="Awards" title="Your awards" />
        <Table aria-label="Awards">
          <TableHeader>
            <TableRow>
              <TableHead className="w-10">
                <span className="sr-only">Vesting schedule</span>
              </TableHead>
              <TableHead>Award ID</TableHead>
              <TableHead>Symbol</TableHead>
              <TableHead>Award date</TableHead>
              <TableHead className="text-end">Total shares</TableHead>
              <TableHead className="text-end">Vested shares</TableHead>
              <TableHead className="text-end">Unvested shares</TableHead>
              <TableHead className="w-10">
                <span className="sr-only">Actions</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {awards.map((a) => {
              const split = awardShareSplit(a);
              const vests = upcoming.filter((r) => r.award.id === a.id);
              const isOpen = expanded.has(a.id);
              const scheduleId = `award-schedule-${a.id}`;
              return (
                <Fragment key={a.id}>
                  <TableRow>
                    <TableCell>
                      {vests.length > 0 ? (
                        <Button
                          variant="ghost"
                          size="icon-sm"
                          onClick={() => toggle(a.id)}
                          aria-expanded={isOpen}
                          aria-controls={scheduleId}
                          aria-label={`${isOpen ? "Hide" : "Show"} vesting schedule for award ${awardLabel(a)}`}
                        >
                          {isOpen ? <Icons.ChevronDown className="size-4" aria-hidden="true" /> : <Icons.ChevronRight className="size-4 rtl:rotate-180" aria-hidden="true" />}
                        </Button>
                      ) : null}
                    </TableCell>
                    <TableCell>
                      {awardLabel(a)}
                      {a.notes ? <div className="text-muted-foreground text-xs">{a.notes}</div> : null}
                      {a.fmvBasis ? <div className="text-muted-foreground text-xs">FMV basis: {a.fmvBasis}</div> : null}
                    </TableCell>
                    <TableCell>{a.symbol}</TableCell>
                    <TableCell>{fmtDate(a.grantDate)}</TableCell>
                    <TableCell className="text-end tabular-nums">{fmtShares(a.totalShares)}</TableCell>
                    <TableCell className="text-end tabular-nums">{fmtShares(split.vested)}</TableCell>
                    <TableCell className="text-end tabular-nums">{fmtShares(split.unvested)}</TableCell>
                    <TableCell>
                      <AwardMenu award={a} open={open} />
                    </TableCell>
                  </TableRow>
                  {isOpen ? (
                    <TableRow id={scheduleId} className="bg-muted/30 hover:bg-muted/30">
                      <TableCell />
                      <TableCell colSpan={7} className="py-2">
                        <Table aria-label={`Vesting schedule for award ${awardLabel(a)}`}>
                          <TableHeader>
                            <TableRow>
                              <TableHead>Vesting date</TableHead>
                              <TableHead className="text-end">Quantity</TableHead>
                              <TableHead className="text-end">Current market value</TableHead>
                            </TableRow>
                          </TableHeader>
                          <TableBody>
                            {vests.map((r) => (
                              <TableRow key={r.key}>
                                <TableCell>{fmtDate(r.vestDate)}</TableCell>
                                <TableCell className="text-end tabular-nums">{fmtShares(r.shares)}</TableCell>
                                <TableCell className="text-end tabular-nums">{fmtCurrency(r.value)}</TableCell>
                              </TableRow>
                            ))}
                          </TableBody>
                        </Table>
                      </TableCell>
                    </TableRow>
                  ) : null}
                </Fragment>
              );
            })}
          </TableBody>
        </Table>
      </CardContent>
    </Card>
  );
}

const RANGE_ITEMS = CHART_RANGES.map((r) => ({ value: r, label: r, "aria-label": r === "All" ? "All time" : `Next ${r}` }));
const MODE_ITEMS: { value: Mode; label: string }[] = [
  { value: "shares", label: "Shares" },
  { value: "value", label: "Market value" },
];

const dayNumber = (iso: string) => Date.UTC(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)) - 1, Number(iso.slice(8, 10))) / 86_400_000;
const shortDate = (n: number) => {
  const d = new Date(n * 86_400_000);
  return fmtDate(`${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-${String(d.getUTCDate()).padStart(2, "0")}`);
};
const axisDate = (n: number) => {
  const d = new Date(n * 86_400_000);
  return fmtMonthShort(`${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`);
};

export function FutureVesting({ rows, today, excluded, hidden, leave }: { rows: readonly UnvestedRow[]; today: string; excluded: number; hidden: readonly UnvestedRow[]; leave: string | null }) {
  const [mode, setMode] = useState<Mode>("shares");
  const [range, setRange] = useState<ChartRange>("All");
  const series = useMemo(() => cumulativeSeries(hidden.length ? [...rows, ...hidden] : rows, range, today).map((p) => ({ ...p, t: dayNumber(p.date) })), [rows, hidden, range, today]);
  // Full schedule is drawn; vests after the leave date (not counted in the total) sit in a shaded region.
  const shadeFrom = leave && excluded > 0 && series.length > 0 && dayNumber(leave) < series[series.length - 1]!.t ? Math.max(dayNumber(leave), series[0]!.t) : null;
  const totalShares = rows.reduce((a, r) => a + r.shares, 0);
  const totalValue = rows.some((r) => r.value == null) ? null : rows.reduce((a, r) => a + (r.value ?? 0), 0);
  const fmtY = (n: number) => (mode === "value" ? fmtCurrency0(n) : fmtShares(n));

  return (
    <Card>
      <CardContent className="space-y-4 pt-6">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-1">
            <CardHeading kicker="Future vesting" title="Unvested total" />
            <div className="text-2xl font-bold tabular-nums" aria-live="polite">
              {mode === "value" ? fmtCurrency(totalValue) : `${fmtShares(totalShares)} shares`}
            </div>
            <div className="text-muted-foreground text-xs">
              {mode === "value" ? `${fmtShares(totalShares)} shares` : fmtCurrency(totalValue)}
              {excluded > 0 ? ` · excludes ${excluded} vest${excluded === 1 ? "" : "s"} after leave date${leave ? ` (${fmtDate(leave)})` : ""}` : ""}
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <AnimatedToggleGroup<Mode> variant="default" size="sm" rounded="full" className="bg-muted/60 p-1" items={MODE_ITEMS} value={mode} onValueChange={setMode} aria-label="Chart measure" />
            <AnimatedToggleGroup<ChartRange> variant="default" size="sm" rounded="full" className="bg-muted/60 p-1" items={RANGE_ITEMS} value={range} onValueChange={setRange} aria-label="Chart range" />
          </div>
        </div>
        {rows.length === 0 && hidden.length === 0 ? (
          <Notice>No unvested awards to chart.</Notice>
        ) : (
          <div className="h-64 w-full" role="img" aria-label={`Cumulative unvested ${mode === "value" ? "market value" : "shares"} over the selected range`}>
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={series} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
                <defs>
                  <linearGradient id="equity-unvested-fill" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="5%" stopColor="var(--chart-1)" stopOpacity={0.3} />
                    <stop offset="95%" stopColor="var(--chart-1)" stopOpacity={0.02} />
                  </linearGradient>
                </defs>
                <CartesianGrid vertical={false} strokeDasharray="3 3" stroke="var(--border)" />
                <XAxis dataKey="t" type="number" scale="time" domain={["dataMin", "dataMax"]} tickFormatter={axisDate} tick={{ fontSize: 11, fill: "var(--muted-foreground)" }} tickLine={false} axisLine={false} minTickGap={40} />
                <YAxis tickFormatter={fmtY} tick={valuesHidden() ? false : { fontSize: 11, fill: "var(--muted-foreground)" }} tickLine={false} axisLine={false} width={64} />
                <Tooltip
                  cursor={{ stroke: "var(--border)" }}
                  content={({ active, payload }) => {
                    const p = active ? (payload?.[0]?.payload as (typeof series)[number] | undefined) : undefined;
                    if (!p) return null;
                    return (
                      <div className="bg-popover text-popover-foreground rounded-md border p-2 text-xs shadow-md">
                        <div className="font-medium">{shortDate(p.t)}</div>
                        <div className="tabular-nums">{fmtShares(p.shares)} shares</div>
                        <div className="tabular-nums">{fmtCurrency(p.value)}</div>
                      </div>
                    );
                  }}
                />
                {shadeFrom != null ? <ReferenceArea x1={shadeFrom} x2={series[series.length - 1]!.t} fill="var(--warning)" fillOpacity={0.18} stroke="none" ifOverflow="hidden" /> : null}
                {shadeFrom != null ? <ReferenceLine x={shadeFrom} stroke="var(--warning)" strokeWidth={3} ifOverflow="hidden" label={{ value: "Leave date", position: "insideTopLeft", fill: "var(--warning)", fontSize: 12 }} /> : null}
                <Area type="stepAfter" dataKey={mode} stroke="var(--chart-1)" strokeWidth={2} fill="url(#equity-unvested-fill)" isAnimationActive={false} />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
