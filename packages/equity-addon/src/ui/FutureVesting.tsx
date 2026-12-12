import { useMemo, useState } from "react";
import { Area, AreaChart, CartesianGrid, ReferenceArea, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { AnimatedToggleGroup, Card, CardContent } from "@wealthfolio/ui";
import { addDays, daysBetween } from "equity-core";
import { valuesHidden, fmtCurrency, fmtCurrency0, fmtDate, fmtMonthShort, fmtShares } from "../format";
import { CHART_RANGES, cumulativeSeries, type ChartRange, type UnvestedRow } from "../viewModel";
import { CardHeading, Notice, TOOLTIP_BOX } from "./parts";

type Mode = "shares" | "value";

const RANGE_ITEMS = CHART_RANGES.map((r) => ({ value: r, label: r, "aria-label": r === "All" ? "All time" : `Next ${r}` }));
const MODE_ITEMS: { value: Mode; label: string }[] = [
  { value: "shares", label: "Shares" },
  { value: "value", label: "Market value" },
];

// The chart's x axis is days since 1970-01-01, so the time scale spaces vests by date.
const EPOCH = "1970-01-01";
const dayNumber = (iso: string) => daysBetween(EPOCH, iso);
const shortDate = (n: number) => fmtDate(addDays(EPOCH, n));
const axisDate = (n: number) => fmtMonthShort(addDays(EPOCH, n).slice(0, 7));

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
                      <div className={TOOLTIP_BOX}>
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
