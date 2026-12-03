import { useState } from "react";
import { confirmVest, skipVest, type Award, type VestEvent } from "equity-core";
import { fmtMoney, fmtPrice, fmtShares } from "../format";
import {
  describeError,
  needsInput,
  parseNumber,
  snoozeVest,
  snoozedCount,
  upcoming,
  vestRow,
  SNOOZE_DAYS,
  type PricingCtx,
} from "../viewModel";
import { Btn, Errors, Message, S, TextInput } from "./kit";
import type { Actions, TabProps } from "./types";

export function OverviewTab({ data, pricing, today, actions }: TabProps) {
  const awaiting = needsInput(data.awards, today);
  const snoozed = snoozedCount(data.awards, today);
  const view = upcoming(data.awards, pricing);
  const [status, setStatus] = useState<string | null>(null);
  const leave = data.settings.leaveDate;

  return (
    <div>
      {status ? <Message kind="error">{status}</Message> : null}
      <h2 style={S.h2}>Needs your input{awaiting.length ? ` (${awaiting.length})` : ""}</h2>
      {awaiting.length === 0 ? (
        <Message kind="note">Nothing to confirm right now.{snoozed ? ` ${snoozed} snoozed vest${snoozed === 1 ? "" : "s"} will come back later.` : ""}</Message>
      ) : (
        <>
          <Message kind="note">
            These vest dates have passed. Record what actually happened, snooze for {SNOOZE_DAYS} days, or skip a vest you handle elsewhere. Logging the vest to
            Wealthfolio as an activity comes in a later version; for now this only updates the addon&apos;s own records.
          </Message>
          {awaiting.map(({ award, vest }) => (
            <AwaitingCard key={`${award.id}:${vest.id}`} award={award} vest={vest} pricing={pricing} actions={actions} today={today} onError={setStatus} />
          ))}
          {snoozed ? <div style={S.muted}>{snoozed} more snoozed.</div> : null}
        </>
      )}

      <h2 style={S.h2}>Upcoming vests</h2>
      {view.rows.length === 0 ? (
        <Message kind="note">No upcoming vests. Add an award on the Awards tab or import data on the Data tab.</Message>
      ) : (
        <div style={{ overflowX: "auto" }}>
          <table style={S.table}>
            <caption style={{ textAlign: "left", ...S.muted }}>Estimates use current prices and your settings. Greyed rows fall after your leave date.</caption>
            <thead>
              <tr>
                {["Date", "Award", "Shares", "Est. FMV", "Est. value", "Est. withheld", "Est. net shares", "Est. net cash"].map((h, i) => (
                  <th key={h} scope="col" style={{ ...S.th, ...(i >= 2 ? S.num : {}) }}>
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {view.rows.map((r) => (
                <tr key={`${r.award.id}:${r.vest.id}`} style={r.afterLeave ? S.muted : undefined}>
                  <td style={S.td}>
                    {r.vest.vestDate}
                    {r.afterLeave ? <span> (after leave)</span> : null}
                  </td>
                  <td style={S.td}>
                    {r.award.symbol} <span style={S.muted}>granted {r.award.grantDate}</span>
                  </td>
                  <td style={{ ...S.td, ...S.num }}>{fmtShares(r.shares)}</td>
                  <td style={{ ...S.td, ...S.num }}>{fmtPrice(r.fmv)}</td>
                  <td style={{ ...S.td, ...S.num }}>{fmtMoney(r.value)}</td>
                  <td style={{ ...S.td, ...S.num }}>{fmtShares(r.withheld)}</td>
                  <td style={{ ...S.td, ...S.num }}>{fmtShares(r.netShares)}</td>
                  <td style={{ ...S.td, ...S.num }}>{fmtMoney(r.netCash)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <h2 style={S.h2}>Next 12 months (through {view.windowEnd})</h2>
      <div style={S.card}>
        <div style={S.row}>
          <Stat label="Vests counted" value={String(view.totals.count)} />
          <Stat label="Gross value" value={fmtMoney(view.totals.gross)} />
          <Stat label="Shares withheld" value={fmtShares(view.totals.withheldShares)} />
          <Stat label="Net shares" value={fmtShares(view.totals.netShares)} />
          <Stat label="Net cash value" value={fmtMoney(view.totals.netCash)} />
        </div>
        <div style={S.muted}>
          {leave ? `Leave date ${leave}: ` : "No leave date set: "}excludes {view.excludedCount} event{view.excludedCount === 1 ? "" : "s"} after leave date.
        </div>
      </div>
    </div>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div style={{ minWidth: 120 }}>
      <div style={{ fontSize: 12, ...S.muted }}>{label}</div>
      <div style={{ fontSize: 18, fontWeight: 600 }}>{value}</div>
    </div>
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
    <div style={S.cardWarn} aria-label={`Vest on ${vest.vestDate} for ${award.symbol}`}>
      <div style={S.row}>
        <strong>
          {award.symbol} vest on {vest.vestDate}
        </strong>
        <span style={S.muted}>(granted {award.grantDate})</span>
      </div>
      <div style={S.row}>
        <Stat label="Forecast shares" value={fmtShares(vest.shares)} />
        <Stat label="Est. net shares" value={fmtShares(row.netShares)} />
        <Stat label="FMV (close on or before vest date)" value={fmtPrice(row.fmv)} />
        <Stat label="Est. withheld shares" value={fmtShares(row.withheld)} />
      </div>
      {row.fmv == null ? <Message kind="notice">No price is available for this date. Enter the FMV yourself.</Message> : null}
      {open ? (
        <>
          <div style={S.row}>
            <TextInput label="Actual shares" type="number" value={shares} onChange={setShares} width={130} step="any" />
            <TextInput label="FMV per share" type="number" value={fmv} onChange={setFmv} width={130} step="any" />
            <TextInput label="Shares withheld" type="number" value={withheld} onChange={setWithheld} width={130} step="any" />
          </div>
          <Errors errors={errors} />
          <div style={S.row}>
            <Btn primary onClick={record} disabled={busy}>
              Save actuals
            </Btn>
            <Btn onClick={() => setOpen(false)} disabled={busy}>
              Cancel
            </Btn>
          </div>
        </>
      ) : (
        <div style={S.row}>
          <Btn primary onClick={() => setOpen(true)} disabled={busy}>
            Record actuals
          </Btn>
          <Btn onClick={() => void run(() => p.actions.replaceVest(award.id, vest.id, snoozeVest(vest, p.today)))} disabled={busy} title={`Hide this prompt for ${SNOOZE_DAYS} days`}>
            Not yet
          </Btn>
          <Btn onClick={() => void run(() => p.actions.replaceVest(award.id, vest.id, skipVest(vest)))} disabled={busy} title="Mark as handled elsewhere (no record kept)">
            Skip
          </Btn>
        </div>
      )}
    </div>
  );
}
