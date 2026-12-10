import { useMemo, useState, type ReactNode } from "react";
import { Area, AreaChart, Bar, BarChart, CartesianGrid, Cell, Pie, PieChart, ReferenceDot, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { AnimatedToggleGroup, Badge, Button, Card, CardContent, GainAmount, GainPercent, Icons, Table, TableBody, TableCell, TableHead, TableHeader, TableRow, useAmountFormatting } from "@wealthfolio/ui";
import { daysBetween } from "equity-core";
import { displayCurrency, HIDDEN, valuesHidden, fmtCurrency, fmtCurrency0, fmtDate, fmtMonthName, fmtShares } from "../format";
import { holdingRoute, priceFor } from "../prices";
import {
  addMonths,
  CHART_RANGES,
  type ChartRange,
  type EventTimeline,
  eventTimeline,
  equityPosition,
  nextVest,
  ownedValueHistory,
  rangeStart,
  snoozedCount,
  type EquityPosition,
  type SymbolQuote,
  unvestedRows,
  upcomingEvents,
  type UpcomingEvent,
  type ValueEventKind,
  type ValuePoint,
  type UpcomingKind,
  vestIncomeByYear,
  type VestIncomeYear,
} from "../viewModel";
import { FutureVesting } from "./AwardsTab";
import { CardHeading, Notice } from "./parts";
import { ReviewBanner, ReviewPanel } from "./ReviewPanel";
import type { TabProps } from "./types";

const OWNED_COLOR = "var(--chart-1)";
const UNVESTED_COLOR = "var(--chart-2)";

export function OverviewTab({ data, prices, pricing, today, runtime, sync }: TabProps) {
  const snoozed = snoozedCount(data.awards, today);
  const position = equityPosition(data.awards, data.offerings, pricing, data.sales);
  const next = nextVest(data.awards, pricing);
  const empty = data.awards.length === 0 && data.offerings.length === 0;
  const unvested = useMemo(() => unvestedRows(data.awards, pricing), [data.awards, pricing]);
  const upcoming = useMemo(() => upcomingEvents(data.awards, data.offerings, pricing), [data.awards, data.offerings, pricing]);
  const timeline = useMemo(() => eventTimeline(data.awards, data.offerings, pricing), [data.awards, data.offerings, pricing]);
  const income = useMemo(() => vestIncomeByYear(data.awards, pricing), [data.awards, pricing]);
  const history = useMemo(() => ownedValueHistory(data.awards, data.offerings, data.sales, prices), [data.awards, data.offerings, data.sales, prices]);

  return (
    <div className="space-y-4">
      <ReviewBanner sync={sync} />
      <ReviewPanel sync={sync} />
      {snoozed ? (
        <p className="text-muted-foreground text-xs">
          {snoozed} snoozed vest{snoozed === 1 ? "" : "s"} will come back later.
        </p>
      ) : null}

      {empty ? (
        <Card>
          <CardContent className="space-y-1 py-10 text-center">
            <p className="font-medium">No equity yet</p>
            <p className="text-muted-foreground text-sm">Add an award on the Awards tab or an ESPP offering on the ESPP tab, or import data from Settings.</p>
          </CardContent>
        </Card>
      ) : (
        <>
          <div className="grid gap-4 lg:grid-cols-3">
            <div className="flex flex-col gap-4 lg:col-span-2">
              <Card>
                <CardContent className="space-y-4 pt-6">
                  <EquityToday
                    side={income.length > 0 ? <VestIncomePanel years={income} thisYear={Number(today.slice(0, 4))} leave={data.settings.leaveDate} /> : null}
                    position={position}
                    routeOf={(symbol) => holdingRoute(priceFor(prices, symbol))}
                    navigate={(route) => void runtime.navigate(route).catch((e) => runtime.log(`Could not open ${route}: ${String(e)}`))}
                  />
                  <PositionTable position={position} />
                </CardContent>
              </Card>
              {timeline.lanes.length > 0 ? <TimelineCard timeline={timeline} today={today} wash={data.settings.taxRules === "us"} /> : null}
            </div>
            <div className="flex flex-col gap-4">
              <NextVestCard next={next} />
              <ComingUpCard events={upcoming} />
            </div>
          </div>
          {history.points.length > 0 ? <ValueHistoryCard points={history.points} unpriced={history.unpriced} today={today} /> : null}
          {data.awards.length > 0 ? (
            <FutureVesting rows={unvested.rows} today={today} excluded={unvested.excludedCount} hidden={unvested.excludedRows} leave={data.settings.leaveDate} />
          ) : null}
        </>
      )}
    </div>
  );
}

/**
 * A symbol's name, price and day change, coloured like Wealthfolio's holdings. Opens the holding page when the
 * price comes from Wealthfolio quotes.
 */
function QuoteChip({ quote: q, route, navigate }: { quote: SymbolQuote; route: string | null; navigate: (route: string) => void }) {
  const { formatPrice } = useAmountFormatting();
  const currency = q.currency ?? displayCurrency();
  const body = (
    <div className="rounded-lg border px-3 py-1.5 text-end">
      <div className="flex items-baseline justify-end gap-2 text-xs">
        <span className="font-semibold">{q.symbol}</span>
        {q.name ? <span className="text-muted-foreground max-w-48 truncate">{q.name}</span> : null}
      </div>
      <div className="flex items-baseline justify-end gap-2 text-sm tabular-nums">
        <span className="font-semibold">{q.price == null ? "No price" : valuesHidden() ? HIDDEN : formatPrice(q.price, currency)}</span>
        {q.change != null && !valuesHidden() ? <GainAmount value={q.change} currency={currency} className="text-xs" /> : null}
        {q.changePct != null ? <GainPercent value={q.changePct} className="text-xs" /> : null}
      </div>
    </div>
  );
  return route ? (
    <button type="button" className="hover:bg-muted focus-visible:ring-ring rounded-lg focus-visible:outline-none focus-visible:ring-2" title={`Open ${q.symbol} in Wealthfolio for its price chart`} onClick={() => navigate(route)}>
      {body}
    </button>
  ) : (
    <div title={`Current price of ${q.symbol}`}>{body}</div>
  );
}

/** `side`: shown beside the donut on wide screens, below it on narrow ones. */
function EquityToday({ position, routeOf, navigate, side }: { position: EquityPosition; routeOf: (symbol: string) => string | null; navigate: (route: string) => void; side: ReactNode }) {
  const { owned, unvested, total } = position;
  const byValue = total.value != null && total.value > 0;
  const measure = (l: { shares: number; value: number | null }) => (byValue ? (l.value ?? 0) : l.shares);
  const slices = [
    { name: "Owned", value: measure(owned), color: OWNED_COLOR },
    { name: "Unvested", value: measure(unvested), color: UNVESTED_COLOR },
  ];
  const sum = slices.reduce((a, s) => a + s.value, 0);
  const pct = (v: number) => (sum > 0 ? `${((v / sum) * 100).toFixed(1)}%` : "0.0%");
  return (
    <div className="space-y-3">
      <CardHeading
        kicker="Overview"
        aside={
          <div className="flex flex-wrap justify-end gap-2">
            {position.prices.map((q) => (
              <QuoteChip key={q.symbol} quote={q} route={routeOf(q.symbol)} navigate={navigate} />
            ))}
          </div>
        }
      />
      <div className={side ? "grid items-center gap-6 md:grid-cols-2" : undefined}>
        <div className="space-y-3">
          <div className="relative mx-auto h-56 w-full max-w-xs" role="img" aria-label={`Owned ${pct(slices[0]!.value)}, unvested ${pct(slices[1]!.value)}, total ${fmtCurrency(total.value)}`}>
            <ResponsiveContainer width="100%" height="100%">
              <PieChart>
                <Pie data={sum > 0 ? slices : [{ name: "None", value: 1, color: "var(--muted)" }]} dataKey="value" nameKey="name" innerRadius="76%" outerRadius="100%" paddingAngle={sum > 0 ? 2 : 0} cornerRadius={6} stroke="none" isAnimationActive={false}>
                  {(sum > 0 ? slices : [{ color: "var(--muted)" }]).map((s, i) => (
                    <Cell key={i} fill={s.color} />
                  ))}
                </Pie>
              </PieChart>
            </ResponsiveContainer>
            <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center">
              <div className="text-xl font-bold tabular-nums">{fmtCurrency(total.value)}</div>
              <div className="text-muted-foreground text-xs">{fmtShares(total.shares)} shares</div>
            </div>
          </div>
          <ul className="flex flex-wrap justify-center gap-x-6 gap-y-1 text-sm">
            {slices.map((s) => (
              <li key={s.name} className="flex items-center gap-2">
                <span className="inline-block size-2.5 rounded-full" style={{ backgroundColor: s.color }} aria-hidden="true" />
                <span>{s.name}</span>
                <span className="text-muted-foreground">{pct(s.value)}</span>
              </li>
            ))}
          </ul>
          {total.value == null ? <Notice kind="warning">A price is missing for at least one symbol, so totals are not valued. Add a manual price in Settings.</Notice> : null}
          {position.excludedAfterLeave > 0 ? (
            <p className="text-muted-foreground text-center text-xs">
              Excludes {position.excludedAfterLeave} vest{position.excludedAfterLeave === 1 ? "" : "s"} after leave date.
            </p>
          ) : null}
          {position.awaitingCount > 0 ? (
            <p className="text-muted-foreground text-center text-xs">
              {position.awaitingCount} vest{position.awaitingCount === 1 ? " is" : "s are"} waiting for your input and not counted yet.
            </p>
          ) : null}
        </div>
        {side}
      </div>
    </div>
  );
}

function PositionTable({ position: p }: { position: EquityPosition }) {
  const Row = ({ label, line, strong, indent }: { label: string; line: { shares: number; value: number | null }; strong?: boolean; indent?: boolean }) => (
    <TableRow>
      <TableCell className={`${strong ? "font-semibold" : "text-muted-foreground"} ${indent ? "ps-8" : ""}`}>{label}</TableCell>
      <TableCell className={`text-end tabular-nums ${strong ? "font-semibold" : ""}`}>{fmtShares(line.shares)}</TableCell>
      <TableCell className={`text-end tabular-nums ${strong ? "font-semibold" : ""}`}>{fmtCurrency(line.value)}</TableCell>
    </TableRow>
  );
  return (
    <Table aria-label="Equity breakdown">
      <TableHeader>
        <TableRow>
          <TableHead>Breakdown</TableHead>
          <TableHead className="text-end">Quantity</TableHead>
          <TableHead className="text-end">Value</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        <Row label="Total owned" line={p.owned} strong />
        <Row label="ESPP shares" line={p.esppOwned} indent />
        <Row label="Vested award shares" line={p.rsuOwned} indent />
        <Row label="Total unvested" line={p.unvested} strong />
        <Row label="Unvested RSUs" line={p.unvested} indent />
      </TableBody>
    </Table>
  );
}

function NextVestCard({ next }: { next: ReturnType<typeof nextVest> }) {
  return (
    <Card>
      <CardContent className="space-y-3 pt-6">
        <CardHeading kicker="Next vest" title={next ? fmtDate(next.date) : "Nothing scheduled"} />
        {next ? (
          <>
            <p className="text-muted-foreground text-sm">{next.daysAway === 0 ? "Today" : next.daysAway === 1 ? "Tomorrow" : `In ${next.daysAway} days`}</p>
            <dl className="grid grid-cols-2 gap-3">
              <div>
                <dt className="text-muted-foreground text-xs">Shares</dt>
                <dd className="text-2xl font-bold tabular-nums">{fmtShares(next.totalShares)}</dd>
              </div>
              <div>
                <dt className="text-muted-foreground text-xs">Estimated value</dt>
                <dd className="text-2xl font-bold tabular-nums">{fmtCurrency(next.totalValue)}</dd>
              </div>
            </dl>
            <ul className="divide-y text-sm">
              {next.lines.map((l) => (
                <li key={l.awardId} className="flex items-center justify-between gap-2 py-1.5">
                  <span className="min-w-0 truncate">
                    {l.symbol} <span className="text-muted-foreground">· Award ID {l.awardId}</span>
                  </span>
                  <span className="tabular-nums">
                    {fmtShares(l.shares)} sh · {fmtCurrency(l.value)}
                  </span>
                </li>
              ))}
            </ul>
          </>
        ) : (
          <p className="text-muted-foreground text-sm">No upcoming vests. Add an award on the Awards tab.</p>
        )}
      </CardContent>
    </Card>
  );
}

const PAST_RANGE_ITEMS = CHART_RANGES.map((r) => ({ value: r, label: r, "aria-label": r === "All" ? "All time" : `Past ${r}` }));
/** Letters and colours like Wealthfolio's activity markers (B buy, S sell, T transfer). */
const EVENT: Record<ValueEventKind, { label: string; letter: string; fill: string; text: string }> = {
  vest: { label: "RSU vest", letter: "V", fill: "var(--success)", text: "var(--success-foreground)" },
  purchase: { label: "ESPP purchase", letter: "P", fill: "var(--info)", text: "var(--info-foreground)" },
  sale: { label: "Sale", letter: "S", fill: "var(--destructive)", text: "var(--destructive-foreground)" },
  moved: { label: "Moved out", letter: "T", fill: "var(--primary)", text: "var(--primary-foreground)" },
};

/** Wealthfolio's history-chart marker: a faint halo, a filled circle and a bold letter. */
function EventMarker({ cx, cy, kind }: { cx?: number | string; cy?: number | string; kind: ValueEventKind }) {
  const e = EVENT[kind];
  return (
    <g style={{ pointerEvents: "none" }} transform={`translate(${cx ?? 0}, ${cy ?? 0})`}>
      <circle r={12} fill={e.fill} opacity={0.14} />
      <circle r={8} fill={e.fill} stroke="var(--background)" strokeWidth={1.5} />
      <text x={0} y={0} textAnchor="middle" dominantBaseline="central" fill={e.text} fontSize={10} fontWeight="bold">
        {e.letter}
      </text>
    </g>
  );
}

function EventLetter({ kind, small }: { kind: ValueEventKind; small?: boolean }) {
  const e = EVENT[kind];
  return (
    <span className={`inline-flex shrink-0 items-center justify-center rounded-full font-bold ${small ? "size-3.5 text-[8px]" : "size-4 text-[10px]"}`} style={{ backgroundColor: e.fill, color: e.text }} aria-hidden="true">
      {e.letter}
    </span>
  );
}

/** Value of the owned shares over time, like Wealthfolio's holding chart, with a dot on each vest, purchase and sale. */
function ValueHistoryCard({ points, unpriced, today }: { points: readonly ValuePoint[]; unpriced: readonly string[]; today: string }) {
  const [range, setRange] = useState<ChartRange>("1Y");
  const [markers, setMarkers] = useState(true);
  const shown = useMemo(() => {
    const from = rangeStart(range, today);
    return (from ? points.filter((p) => p.date >= from) : points) as ValuePoint[];
  }, [points, range, today]);
  const last = shown[shown.length - 1];
  const kinds = markers ? (Object.keys(EVENT) as ValueEventKind[]).filter((k) => shown.some((p) => p.events.some((e) => e.kind === k))) : [];
  return (
    <Card>
      <CardContent className="space-y-4 pt-6">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-1">
            <CardHeading kicker="Value over time" title="Owned shares" />
            <div className="text-2xl font-bold tabular-nums" aria-live="polite">
              {last ? fmtCurrency(last.value) : "No data in this range"}
            </div>
            <div className="text-muted-foreground text-xs">
              {last ? `${fmtShares(last.shares)} shares on ${fmtDate(last.date)}` : null}
              {unpriced.length ? `${last ? " · " : ""}leaves out ${unpriced.join(", ")} (no price history)` : null}
            </div>
          </div>
          <div className="flex flex-col items-end gap-2">
            <div className="flex items-center gap-2">
              <Button
                variant={markers ? "default" : "secondary"}
                size="icon-xs"
                className={`rounded-full ${markers ? "" : "bg-secondary/50"}`}
                onClick={() => setMarkers((m) => !m)}
                aria-pressed={markers}
                aria-label={markers ? "Hide event markers" : "Show event markers"}
                title={markers ? "Hide event markers" : "Show event markers"}
              >
                <Icons.History className="size-5" />
              </Button>
              <AnimatedToggleGroup<ChartRange> variant="default" size="sm" rounded="full" className="bg-muted/60 p-1" items={PAST_RANGE_ITEMS} value={range} onValueChange={setRange} aria-label="Chart range" />
            </div>
            {kinds.length ? (
              <ul className="text-muted-foreground flex flex-wrap justify-end gap-x-4 gap-y-1 text-xs">
                {kinds.map((k) => (
                  <li key={k} className="flex items-center gap-1.5">
                    <EventLetter kind={k} />
                    {EVENT[k].label}
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
        </div>
        {last ? (
          <div className="h-64 w-full" role="img" aria-label={`Owned value from ${fmtDate(shown[0]!.date)} to ${fmtDate(last.date)}, now ${fmtCurrency(last.value)}`}>
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={shown} margin={{ top: 12, right: 12, bottom: 12, left: 12 }}>
                <defs>
                  <linearGradient id="equity-owned-value-fill" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="5%" stopColor="var(--gain)" stopOpacity={0.2} />
                    <stop offset="95%" stopColor="var(--gain)" stopOpacity={0.1} />
                  </linearGradient>
                </defs>
                <XAxis hide dataKey="date" type="category" />
                <YAxis hide type="number" domain={["auto", "auto"]} />
                <Tooltip
                  content={({ active, payload }) => {
                    const p = active ? (payload?.[0]?.payload as ValuePoint | undefined) : undefined;
                    if (!p) return null;
                    return (
                      <div className="bg-popover text-popover-foreground grid gap-1 rounded-md border p-2 text-xs shadow-md">
                        <div className="text-muted-foreground">{fmtDate(p.date)}</div>
                        <div className="text-base font-bold tabular-nums">{fmtCurrency(p.value)}</div>
                        <div className="tabular-nums">{fmtShares(p.shares)} shares</div>
                        {p.events.length ? (
                          <ul className="grid gap-0.5 border-t pt-1">
                            {p.events.map((e, i) => (
                              <li key={i} className="flex items-center gap-1.5">
                                <EventLetter kind={e.kind} small />
                                <span>
                                  {EVENT[e.kind].label} {fmtDate(e.date)}
                                </span>
                                <span className="text-muted-foreground ms-auto ps-2 tabular-nums">
                                  {e.kind === "sale" || e.kind === "moved" ? "−" : "+"}
                                  {fmtShares(e.shares)} {e.symbol}
                                </span>
                              </li>
                            ))}
                          </ul>
                        ) : null}
                      </div>
                    );
                  }}
                />
                <Area type="monotone" dataKey="value" stroke="var(--gain)" fill="url(#equity-owned-value-fill)" fillOpacity={1} isAnimationActive={false} />
                {markers
                  ? shown.flatMap((p) =>
                      p.events.map((e, i) => <ReferenceDot key={`${p.date}-${i}`} x={p.date} y={p.value} r={10} shape={(props: { cx?: number | string; cy?: number | string }) => <EventMarker {...props} kind={e.kind} />} />),
                    )
                  : null}
              </AreaChart>
            </ResponsiveContainer>
          </div>
        ) : (
          <Notice>Nothing owned in this range.</Notice>
        )}
      </CardContent>
    </Card>
  );
}

const KIND: Record<UpcomingKind, { label: string; variant: "outline" | "secondary" | "success-subtle" }> = {
  vest: { label: "RSU vest", variant: "outline" },
  purchase: { label: "ESPP purchase", variant: "secondary" },
  qualifies: { label: "ESPP qualifies", variant: "success-subtle" },
};

/**
 * RSU vest income per calendar year: recorded (owned colour), estimated (unvested colour) and, after the leave
 * date, estimated vests that won't happen if you leave (shaded like the future-vesting chart), with a leave line.
 */
function VestIncomePanel({ years, thisYear, leave }: { years: readonly VestIncomeYear[]; thisYear: number; leave: string | null }) {
  const unpriced = years.reduce((a, y) => a + y.unpriced, 0);
  const current = years.find((y) => y.year === thisYear);
  const anyAfterLeave = years.some((y) => y.afterLeave > 0);
  const leaveYear = leave ? Number(leave.slice(0, 4)) : null;
  const showLeave = leaveYear != null && years.some((y) => y.year === leaveYear) && anyAfterLeave;
  const legend = [
    { key: "recorded", label: "Recorded", color: OWNED_COLOR },
    { key: "estimated", label: "Estimated", color: UNVESTED_COLOR },
    ...(anyAfterLeave ? [{ key: "afterLeave", label: "After leave date", color: LEAVE_FILL }] : []),
  ];
  return (
    <section className="space-y-3" aria-label="Vest income by year">
      <div className="flex items-start justify-between gap-3">
        <div className="text-base font-semibold tabular-nums">{current ? `${fmtCurrency0(current.recorded + current.estimated)} in ${thisYear}` : null}</div>
        <ul className="text-muted-foreground flex flex-wrap justify-end gap-x-4 gap-y-1 text-xs">
          {legend.map((l) => (
            <li key={l.key} className="flex items-center gap-1.5">
              <span className="inline-block size-2.5 rounded-full" style={{ backgroundColor: l.color }} aria-hidden="true" />
              {l.label}
            </li>
          ))}
        </ul>
      </div>
      <div
        className="h-56 w-full"
        role="img"
        aria-label={years.map((y) => `${y.year}: ${fmtCurrency0(y.recorded)} recorded, ${fmtCurrency0(y.estimated)} estimated${y.afterLeave ? `, ${fmtCurrency0(y.afterLeave)} after leave date` : ""}`).join("; ")}
      >
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={years as VestIncomeYear[]} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
            <CartesianGrid vertical={false} strokeDasharray="3 3" stroke="var(--border)" />
            <XAxis dataKey="year" tick={{ fontSize: 11, fill: "var(--muted-foreground)" }} tickLine={false} axisLine={false} />
            <YAxis tickFormatter={(v: number) => fmtCurrency0(v)} tick={valuesHidden() ? false : { fontSize: 11, fill: "var(--muted-foreground)" }} tickLine={false} axisLine={false} width={64} />
            <Tooltip
              cursor={{ fill: "var(--muted)", opacity: 0.4 }}
              content={({ active, payload }) => {
                const y = active ? (payload?.[0]?.payload as VestIncomeYear | undefined) : undefined;
                if (!y) return null;
                return (
                  <div className="bg-popover text-popover-foreground rounded-md border p-2 text-xs shadow-md">
                    <div className="font-medium">{y.year}</div>
                    <div className="tabular-nums">Recorded {fmtCurrency(y.recorded)}</div>
                    <div className="tabular-nums">Estimated {fmtCurrency(y.estimated)}</div>
                    {y.afterLeave ? <div className="tabular-nums">After leave date {fmtCurrency(y.afterLeave)}</div> : null}
                    <div className="text-muted-foreground">
                      {y.vests} vest{y.vests === 1 ? "" : "s"}
                      {y.unpriced ? `, ${y.unpriced} without a price` : ""}
                    </div>
                  </div>
                );
              }}
            />
            <Bar dataKey="recorded" stackId="income" fill={OWNED_COLOR} isAnimationActive={false} />
            <Bar dataKey="estimated" stackId="income" fill={UNVESTED_COLOR} isAnimationActive={false} />
            <Bar dataKey="afterLeave" stackId="income" fill={LEAVE_FILL} isAnimationActive={false} />
            {showLeave ? <ReferenceLine x={leaveYear!} stroke="var(--warning)" strokeWidth={3} label={{ value: "Leave date", position: "insideTopLeft", fill: "var(--warning)", fontSize: 12 }} /> : null}
          </BarChart>
        </ResponsiveContainer>
      </div>
      {unpriced ? (
        <p className="text-muted-foreground text-xs">
          {unpriced} vest{unpriced === 1 ? " has" : "s have"} no price and {unpriced === 1 ? "is" : "are"} not counted.
        </p>
      ) : null}
    </section>
  );
}

function ComingUpCard({ events }: { events: readonly UpcomingEvent[] }) {
  return (
    <Card className="flex-1">
      <CardContent className="space-y-3 pt-6">
        <CardHeading kicker="Coming up" title="After the next vest" />
        {events.length === 0 ? (
          <p className="text-muted-foreground text-sm">Nothing else scheduled.</p>
        ) : (
          <ul className="divide-y text-sm" aria-label="Upcoming equity events">
            {events.map((e) => (
              <li key={e.key} className="flex items-start justify-between gap-3 py-2">
                <div className="min-w-0 space-y-0.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-medium">{fmtDate(e.date)}</span>
                    <Badge variant={KIND[e.kind].variant}>{KIND[e.kind].label}</Badge>
                  </div>
                  <div className="text-muted-foreground truncate text-xs">
                    {e.symbol} · {e.kind === "vest" ? `Award ID ${e.ref}` : `Offering ${fmtDate(e.ref)}`} · in {e.daysAway} {e.daysAway === 1 ? "day" : "days"}
                  </div>
                </div>
                <div className="text-end tabular-nums">
                  <div>{fmtShares(e.shares)} sh</div>
                  <div className="text-muted-foreground text-xs">{fmtCurrency(e.value)}</div>
                </div>
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}

const MARK: Record<UpcomingKind, { label: string; color: string }> = {
  vest: { label: "RSU vest", color: UNVESTED_COLOR },
  purchase: { label: "ESPP purchase", color: OWNED_COLOR },
  qualifies: { label: "ESPP qualifies", color: "var(--success)" },
};
/** Estimated income after the leave date, shaded like the future-vesting chart's leave region. */
const LEAVE_FILL = "color-mix(in srgb, var(--warning) 35%, transparent)";
const WASH_FILL = "color-mix(in srgb, var(--warning) 22%, transparent)";

/** `wash`: show wash windows (US tax rules only). */
function TimelineCard({ timeline: t, today, wash }: { timeline: EventTimeline; today: string; wash: boolean }) {
  const span = Math.max(1, daysBetween(t.start, t.end));
  const at = (d: string) => `${(daysBetween(t.start, d) / span) * 100}%`;
  const months: string[] = [];
  for (let m = `${t.start.slice(0, 7)}-01`; m <= t.end; m = addMonths(m, 1)) if (m > t.start) months.push(m);
  const many = t.lanes.length > 1;
  const kinds = (Object.keys(MARK) as UpcomingKind[]).filter((k) => t.lanes.some((l) => l.marks.some((m) => m.kind === k)));
  return (
    <Card className="flex-1">
      <CardContent className="space-y-3 pt-6">
        <CardHeading
          kicker="Timeline"
          aside={
            <ul className="text-muted-foreground flex flex-wrap justify-end gap-x-4 gap-y-1 text-xs">
              {kinds.map((k) => (
                <li key={k} className="flex items-center gap-1.5">
                  <span className="inline-block size-2.5 rounded-full" style={{ backgroundColor: MARK[k].color }} aria-hidden="true" />
                  {MARK[k].label}
                </li>
              ))}
              {wash ? (
                <li className="flex items-center gap-1.5">
                  <span className="inline-block h-2.5 w-4 rounded-sm" style={{ backgroundColor: WASH_FILL }} aria-hidden="true" />
                  Wash window
                </li>
              ) : null}
            </ul>
          }
        />
        <div className="space-y-2">
          {t.lanes.map((lane) => (
            <div key={lane.symbol} className="space-y-1">
              {many ? <div className="text-muted-foreground text-xs font-medium">{lane.symbol}</div> : null}
              <div
                className="relative h-8"
                role="img"
                aria-label={`${lane.symbol} from ${fmtDate(t.start)} to ${fmtDate(t.end)}: ${lane.marks.map((m) => `${MARK[m.kind].label} ${fmtDate(m.date)}`).join(", ") || "no events"}.${wash ? ` ${washText(lane, today)}` : ""}`}
              >
                {lane.wash.map((w) => (
                  <div
                    key={w.from}
                    className="absolute inset-y-0 rounded-sm"
                    style={{ insetInlineStart: at(w.from), width: `calc(${at(w.to)} - ${at(w.from)})`, backgroundColor: WASH_FILL }}
                    title={`Wash window ${fmtDate(w.from)} – ${fmtDate(w.to)}`}
                  />
                ))}
                <div className="bg-border absolute inset-x-0 top-1/2 h-px" aria-hidden="true" />
                {lane.marks.map((m) => (
                  <span
                    key={m.key}
                    className="border-background absolute top-1/2 size-3 -translate-y-1/2 rounded-full border-2"
                    style={{ insetInlineStart: `calc(${at(m.date)} - 6px)`, backgroundColor: MARK[m.kind].color }}
                    title={`${fmtDate(m.date)} · ${MARK[m.kind].label} · ${fmtShares(m.shares)} sh`}
                  />
                ))}
                <div className="bg-foreground absolute -inset-y-1 w-0.5" style={{ insetInlineStart: `calc(${at(today)} - 1px)` }} title={`Today, ${fmtDate(today)}`} aria-hidden="true" />
              </div>
            </div>
          ))}
          <div className="text-muted-foreground relative h-4 text-xs" aria-hidden="true">
            <span className="text-foreground absolute font-medium" style={{ insetInlineStart: at(today) }}>
              Today
            </span>
            {months
              .filter((m) => Math.abs(daysBetween(today, m)) > 12 && daysBetween(m, t.end) > 12)
              .map((m) => (
                <span key={m} className="absolute" style={{ insetInlineStart: at(m) }}>
                  {fmtMonthName(m)}
                </span>
              ))}
          </div>
        </div>
        {wash ? (
          <ul className="space-y-0.5 text-sm">
            {t.lanes.map((lane) => (
              <li key={lane.symbol} className={lane.washNow ? "" : "text-muted-foreground"}>
                {many ? <span className="font-medium">{lane.symbol}: </span> : null}
                {washText(lane, today)}
              </li>
            ))}
          </ul>
        ) : null}
      </CardContent>
    </Card>
  );
}

function washText(lane: EventTimeline["lanes"][number], today: string): string {
  if (lane.washNow) {
    const days = daysBetween(today, lane.washNow.to) + 1;
    return `In a wash window until ${fmtDate(lane.washNow.to)} (${days} ${days === 1 ? "day" : "days"}): a sale at a loss may be a wash sale.`;
  }
  return lane.washNext ? `No wash window today. Next one opens ${fmtDate(lane.washNext.from)}.` : "No wash window today or ahead.";
}
