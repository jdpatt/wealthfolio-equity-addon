import { useMemo, useState } from "react";
import { Cell, Pie, PieChart, ResponsiveContainer } from "recharts";
import { confirmVest, skipVest, type Award, type VestEvent } from "equity-core";
import { Badge, Button, Card, CardContent, Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@wealthfolio/ui";
import { fmtCurrency, fmtDate, fmtPrice, fmtShares } from "../format";
import {
  describeError,
  equityPosition,
  needsInput,
  nextVest,
  parseNumber,
  snoozeVest,
  snoozedCount,
  vestRow,
  SNOOZE_DAYS,
  type EquityPosition,
  type PricingCtx,
  unvestedRows,
  upcomingEvents,
  type UpcomingEvent,
  type UpcomingKind,
} from "../viewModel";
import { FutureVesting } from "./AwardsTab";
import { CardHeading, ErrorList, Field, Notice, submitOnEnter } from "./parts";
import type { Actions, TabProps } from "./types";

const OWNED_COLOR = "var(--chart-1)";
const UNVESTED_COLOR = "var(--chart-2)";

export function OverviewTab({ data, pricing, today, actions }: TabProps) {
  const awaiting = needsInput(data.awards, today);
  const snoozed = snoozedCount(data.awards, today);
  const position = equityPosition(data.awards, data.offerings, pricing);
  const next = nextVest(data.awards, pricing);
  const [status, setStatus] = useState<string | null>(null);
  const empty = data.awards.length === 0 && data.offerings.length === 0;
  const unvested = useMemo(() => unvestedRows(data.awards, pricing), [data.awards, pricing]);
  const upcoming = useMemo(() => upcomingEvents(data.awards, data.offerings, pricing), [data.awards, data.offerings, pricing]);

  return (
    <div className="space-y-4">
      {status ? <Notice kind="error">{status}</Notice> : null}
      {awaiting.length > 0 ? (
        <section aria-labelledby="needs-input-heading" className="space-y-3">
          <div className="flex items-baseline justify-between gap-3">
            <h2 id="needs-input-heading" className="text-base font-semibold">
              Needs your input ({awaiting.length})
            </h2>
            {snoozed ? <span className="text-muted-foreground text-xs">{snoozed} more snoozed</span> : null}
          </div>
          <p className="text-muted-foreground text-sm">
            These vest dates have passed. Record what actually happened, snooze for {SNOOZE_DAYS} days, or skip a vest you handle elsewhere. Logging the vest
            to Wealthfolio as an activity comes in a later version; for now this only updates the addon&apos;s own records.
          </p>
          <div className="grid gap-3 lg:grid-cols-2">
            {awaiting.map(({ award, vest }) => (
              <AwaitingCard key={`${award.id}:${vest.id}`} award={award} vest={vest} pricing={pricing} actions={actions} today={today} onError={setStatus} />
            ))}
          </div>
        </section>
      ) : snoozed ? (
        <Notice>
          {snoozed} snoozed vest{snoozed === 1 ? "" : "s"} will come back later.
        </Notice>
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
          <div className="grid items-start gap-4 lg:grid-cols-3">
            <Card className="lg:col-span-2">
              <CardContent className="space-y-4 pt-6">
                <EquityToday position={position} />
                <PositionTable position={position} />
              </CardContent>
            </Card>
            <div className="space-y-4">
              <NextVestCard next={next} />
              <ComingUpCard events={upcoming} />
            </div>
          </div>
          {data.awards.length > 0 ? (
            <FutureVesting rows={unvested.rows} today={today} excluded={unvested.excludedCount} leave={data.settings.leaveDate} />
          ) : null}
        </>
      )}
    </div>
  );
}

function EquityToday({ position }: { position: EquityPosition }) {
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
            {position.prices.map((p) => (
              <Badge key={p.symbol} variant="outline" title={`Current price of ${p.symbol}`}>
                {p.symbol} · {p.price == null ? "no price" : fmtPrice(p.price)}
              </Badge>
            ))}
          </div>
        }
      />
      <div className="relative mx-auto h-56 w-full max-w-xs" role="img" aria-label={`Owned ${pct(slices[0]!.value)}, unvested ${pct(slices[1]!.value)}, total ${fmtCurrency(total.value)}`}>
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

function AwaitingCard(p: {
  award: Award;
  vest: VestEvent;
  pricing: PricingCtx;
  actions: Actions;
  today: string;
  onError: (msg: string | null) => void;
}) {
  const { award, vest } = p;
  const row = vestRow(award, vest, p.pricing);
  const [open, setOpen] = useState(false);
  const [shares, setShares] = useState(String(vest.shares));
  const [fmv, setFmv] = useState(row.fmv == null ? "" : String(row.fmv));
  const [withheld, setWithheld] = useState(String(row.withheld));
  const [errors, setErrors] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    p.onError(null);
    try {
      await fn();
    } catch (e) {
      p.onError(describeError(e));
    } finally {
      setBusy(false);
    }
  };

  const record = () => {
    const s = parseNumber(shares);
    const f = parseNumber(fmv);
    const w = parseNumber(withheld);
    const errs: string[] = [];
    if (s == null || s < 0) errs.push("Actual shares must be zero or more.");
    if (f == null || f < 0) errs.push("FMV must be zero or more.");
    if (w == null || w < 0) errs.push("Withheld shares must be zero or more.");
    if (s != null && w != null && w > s) errs.push("Withheld shares cannot exceed actual shares.");
    setErrors(errs);
    if (errs.length) return;
    void run(async () => {
      const confirmed = confirmVest(vest, { shares: s!, fmv: f!, sharesWithheld: w! });
      delete confirmed.snoozedUntil;
      await p.actions.replaceVest(award.id, vest.id, confirmed);
    });
  };

  return (
    <Card role="group" aria-label={`Vest on ${vest.vestDate} for ${award.symbol}`}>
      <CardContent className="space-y-3 pt-6">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <div className="font-semibold">
              {award.symbol} vest on {fmtDate(vest.vestDate)}
            </div>
            <div className="text-muted-foreground text-xs">
              Award ID {award.awardNumber?.trim() || award.id} · granted {fmtDate(award.grantDate)}
            </div>
          </div>
          <Badge variant="warning-subtle">Needs input</Badge>
        </div>
        <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-sm sm:grid-cols-4">
          <Stat label="Forecast shares" value={fmtShares(vest.shares)} />
          <Stat label="Est. net shares" value={fmtShares(row.netShares)} />
          <Stat label="FMV (close on or before vest date)" value={fmtPrice(row.fmv)} />
          <Stat label="Est. withheld shares" value={fmtShares(row.withheld)} />
        </dl>
        {row.fmv == null ? <Notice kind="warning">No price is available for this date. Enter the FMV yourself.</Notice> : null}
        {open ? (
          <div role="form"
            className="space-y-3" onKeyDown={submitOnEnter(() => record())}>
            <div className="grid gap-3 sm:grid-cols-3">
              <Field label="Actual shares" type="number" value={shares} onChange={setShares} />
              <Field label="FMV per share" type="number" value={fmv} onChange={setFmv} />
              <Field label="Shares withheld" type="number" value={withheld} onChange={setWithheld} />
            </div>
            <ErrorList errors={errors} />
            <div className="flex gap-2">
              <Button type="button" onClick={() => { record(); }} disabled={busy}>
                Save actuals
              </Button>
              <Button type="button" variant="outline" onClick={() => setOpen(false)} disabled={busy}>
                Cancel
              </Button>
            </div>
          </div>
        ) : (
          <div className="flex flex-wrap gap-2">
            <Button onClick={() => setOpen(true)} disabled={busy}>
              Record actuals
            </Button>
            <Button variant="outline" onClick={() => void run(() => p.actions.replaceVest(award.id, vest.id, snoozeVest(vest, p.today)))} disabled={busy} title={`Hide this prompt for ${SNOOZE_DAYS} days`}>
              Not yet
            </Button>
            <Button variant="ghost" onClick={() => void run(() => p.actions.replaceVest(award.id, vest.id, skipVest(vest)))} disabled={busy} title="Mark as handled elsewhere (no record kept)">
              Skip
            </Button>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="text-muted-foreground text-xs">{label}</dt>
      <dd className="font-semibold tabular-nums">{value}</dd>
    </div>
  );
}

const KIND: Record<UpcomingKind, { label: string; variant: "outline" | "secondary" | "success-subtle" }> = {
  vest: { label: "RSU vest", variant: "outline" },
  purchase: { label: "ESPP purchase", variant: "secondary" },
  qualifies: { label: "ESPP qualifies", variant: "success-subtle" },
};

function ComingUpCard({ events }: { events: readonly UpcomingEvent[] }) {
  return (
    <Card>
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
