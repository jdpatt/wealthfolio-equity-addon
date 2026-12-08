import { useMemo } from "react";
import { Cell, Pie, PieChart, ResponsiveContainer } from "recharts";
import { Badge, Card, CardContent, Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@wealthfolio/ui";
import { daysBetween } from "equity-core";
import { fmtCurrency, fmtDate, fmtPrice, fmtShares } from "../format";
import { holdingRoute, priceFor } from "../prices";
import {
  addMonths,
  type EventTimeline,
  eventTimeline,
  equityPosition,
  nextVest,
  snoozedCount,
  type EquityPosition,
  unvestedRows,
  upcomingEvents,
  type UpcomingEvent,
  type UpcomingKind,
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
                    position={position}
                    routeOf={(symbol) => holdingRoute(priceFor(prices, symbol))}
                    navigate={(route) => void runtime.navigate(route).catch((e) => runtime.log(`Could not open ${route}: ${String(e)}`))}
                  />
                  <PositionTable position={position} />
                </CardContent>
              </Card>
              {timeline.lanes.length > 0 ? <TimelineCard timeline={timeline} today={today} /> : null}
            </div>
            <div className="flex flex-col gap-4">
              <NextVestCard next={next} />
              <ComingUpCard events={upcoming} />
            </div>
          </div>
          {data.awards.length > 0 ? (
            <FutureVesting rows={unvested.rows} today={today} excluded={unvested.excludedCount} hidden={unvested.excludedRows} leave={data.settings.leaveDate} />
          ) : null}
        </>
      )}
    </div>
  );
}

function EquityToday({ position, routeOf, navigate }: { position: EquityPosition; routeOf: (symbol: string) => string | null; navigate: (route: string) => void }) {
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
        kicker="Equity today"
        aside={
          <div className="flex flex-wrap justify-end gap-1.5">
            {position.prices.map((p) => {
              const text = `${p.symbol} · ${p.price == null ? "no price" : fmtPrice(p.price)}`;
              const route = routeOf(p.symbol);
              return route ? (
                <button key={p.symbol} type="button" className="focus-visible:ring-ring rounded-md focus-visible:outline-none focus-visible:ring-2" title={`Open ${p.symbol} in Wealthfolio for its price chart`} onClick={() => navigate(route)}>
                  <Badge variant="outline" className="hover:bg-muted cursor-pointer">
                    {text}
                  </Badge>
                </button>
              ) : (
                <Badge key={p.symbol} variant="outline" title={`Current price of ${p.symbol}`}>
                  {text}
                </Badge>
              );
            })}
          </div>
        }
      />
      <div className="relative mx-auto h-48 w-full max-w-xs" role="img" aria-label={`Owned ${pct(slices[0]!.value)}, unvested ${pct(slices[1]!.value)}, total ${fmtCurrency(total.value)}`}>
        <ResponsiveContainer width="100%" height="100%">
          <PieChart>
            <Pie data={sum > 0 ? slices : [{ name: "None", value: 1, color: "var(--muted)" }]} dataKey="value" nameKey="name" innerRadius="68%" outerRadius="100%" paddingAngle={sum > 0 ? 2 : 0} cornerRadius={6} stroke="none" isAnimationActive={false}>
              {(sum > 0 ? slices : [{ color: "var(--muted)" }]).map((s, i) => (
                <Cell key={i} fill={s.color} />
              ))}
            </Pie>
          </PieChart>
        </ResponsiveContainer>
        <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center">
          <div className="text-xl font-bold">{fmtCurrency(total.value)}</div>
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

const KIND: Record<UpcomingKind, { label: string; variant: "outline" | "secondary" | "success-subtle" }> = {
  vest: { label: "RSU vest", variant: "outline" },
  purchase: { label: "ESPP purchase", variant: "secondary" },
  qualifies: { label: "ESPP qualifies", variant: "success-subtle" },
};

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
const WASH_FILL = "color-mix(in srgb, var(--warning) 22%, transparent)";

function TimelineCard({ timeline: t, today }: { timeline: EventTimeline; today: string }) {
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
              <li className="flex items-center gap-1.5">
                <span className="inline-block h-2.5 w-4 rounded-sm" style={{ backgroundColor: WASH_FILL }} aria-hidden="true" />
                Wash window
              </li>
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
                aria-label={`${lane.symbol} from ${fmtDate(t.start)} to ${fmtDate(t.end)}: ${lane.marks.map((m) => `${MARK[m.kind].label} ${fmtDate(m.date)}`).join(", ") || "no events"}. ${washText(lane, today)}`}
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
                  {fmtDate(m).slice(0, 3)}
                </span>
              ))}
          </div>
        </div>
        <ul className="space-y-0.5 text-sm">
          {t.lanes.map((lane) => (
            <li key={lane.symbol} className={lane.washNow ? "" : "text-muted-foreground"}>
              {many ? <span className="font-medium">{lane.symbol}: </span> : null}
              {washText(lane, today)}
            </li>
          ))}
        </ul>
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
