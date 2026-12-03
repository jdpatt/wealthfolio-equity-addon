import { useState } from "react";
import type { Award } from "equity-core";
import { fmtShares } from "../format";
import {
  awardToForm,
  describeError,
  emptyAwardForm,
  formToAward,
  generateSchedule,
  newId,
  parseNumber,
  scheduleDifference,
  type AwardForm,
} from "../viewModel";
import { Btn, Errors, Message, S, SelectInput, TextInput } from "./kit";
import type { TabProps } from "./types";

export function AwardsTab({ data, pricing, actions }: TabProps) {
  const [form, setForm] = useState<AwardForm | null>(null);
  const [errors, setErrors] = useState<string[]>([]);
  const [msg, setMsg] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const existing = form?.id ? data.awards.find((a) => a.id === form.id) ?? null : null;

  const save = async () => {
    if (!form) return;
    const r = formToAward(form, existing, pricing);
    setErrors(r.errors);
    if (!r.value) return;
    setBusy(true);
    try {
      await actions.saveAward(r.value);
      setForm(null);
      setMsg(`Saved award ${r.value.symbol}.`);
    } catch (e) {
      setErrors([describeError(e)]);
    } finally {
      setBusy(false);
    }
  };

  const remove = async (a: Award) => {
    setBusy(true);
    try {
      await actions.deleteAward(a.id);
      setConfirmDelete(null);
      setMsg(`Deleted award ${a.symbol}.`);
    } catch (e) {
      setErrors([describeError(e)]);
    } finally {
      setBusy(false);
    }
  };

  if (form) return <AwardEditor form={form} setForm={setForm} errors={errors} busy={busy} onSave={save} onCancel={() => { setForm(null); setErrors([]); }} existing={existing} globalElection={pricing.settings.withholdElectionPct} />;

  return (
    <div>
      <div style={S.row}>
        <Btn primary onClick={() => { setForm(emptyAwardForm()); setErrors([]); setMsg(null); }}>
          Add award
        </Btn>
      </div>
      {msg ? <Message kind="ok">{msg}</Message> : null}
      <Errors errors={errors} />
      {data.awards.length === 0 ? <Message kind="note">No awards yet. Add one, or import data on the Data tab.</Message> : null}
      {data.awards.map((a) => {
        const counts = a.vests.reduce<Record<string, number>>((m, v) => ((m[v.status] = (m[v.status] ?? 0) + 1), m), {});
        return (
          <div key={a.id} style={S.card}>
            <div style={S.row}>
              <strong>{a.symbol}</strong>
              <span>granted {a.grantDate}</span>
              <span>{fmtShares(a.totalShares)} shares</span>
              <span style={S.muted}>
                election {a.withholdElectionPct != null ? `${a.withholdElectionPct}% (override)` : `${pricing.settings.withholdElectionPct}% (global)`}
              </span>
            </div>
            {a.notes ? <div style={S.muted}>{a.notes}</div> : null}
            <div style={S.muted}>
              {a.vests.length} vests: {Object.entries(counts).map(([k, n]) => `${n} ${k}`).join(", ") || "none"}
            </div>
            <div style={S.row}>
              <Btn onClick={() => { setForm(awardToForm(a)); setErrors([]); setMsg(null); }}>Edit</Btn>
              {confirmDelete === a.id ? (
                <>
                  <span>Delete this award and all {a.vests.length} vests? This cannot be undone.</span>
                  <Btn onClick={() => void remove(a)} disabled={busy}>
                    Yes, delete
                  </Btn>
                  <Btn onClick={() => setConfirmDelete(null)}>Keep</Btn>
                </>
              ) : (
                <Btn onClick={() => setConfirmDelete(a.id)}>Delete</Btn>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}

function AwardEditor(p: {
  form: AwardForm;
  setForm: (f: AwardForm) => void;
  errors: string[];
  busy: boolean;
  onSave: () => void;
  onCancel: () => void;
  existing: Award | null;
  globalElection: number;
}) {
  const { form, setForm } = p;
  const [gen, setGen] = useState({ first: "", count: "8", months: "3" });
  const [genErr, setGenErr] = useState<string | null>(null);
  const patch = (x: Partial<AwardForm>) => setForm({ ...form, ...x });
  const diff = scheduleDifference(form);
  const lockedIds = new Set((p.existing?.vests ?? []).filter((v) => v.status === "confirmed" || v.status === "skipped").map((v) => v.id));
  const statusOf = (id: string) => p.existing?.vests.find((v) => v.id === id)?.status ?? "new";

  const generate = () => {
    setGenErr(null);
    try {
      const total = parseNumber(form.totalShares);
      const count = parseNumber(gen.count);
      const months = parseNumber(gen.months);
      if (total == null || total <= 0) throw new RangeError("Enter the award's total shares first.");
      if (!gen.first) throw new RangeError("Enter the first vest date.");
      const prefix = form.id ?? newId("award");
      const rows = generateSchedule({ totalShares: total, firstVestDate: gen.first, count: count ?? 0, monthsBetween: months ?? 0, idPrefix: prefix });
      // Keep confirmed or skipped vests as they are; replace the rest with the generated schedule.
      const kept = form.rows.filter((r) => lockedIds.has(r.id));
      const keptShares = kept.reduce((a, r) => a + (parseNumber(r.shares) ?? 0), 0);
      const newRows = rows.map((r) => ({ id: kept.some((k) => k.id === r.id) ? newId(prefix) : r.id, vestDate: r.vestDate, shares: String(r.shares) }));
      if (keptShares > 0) setGenErr(`Kept ${kept.length} confirmed or skipped vest(s) (${fmtShares(keptShares)} shares); the generated rows still cover the full total, so check the difference below.`);
      patch({ id: form.id, rows: [...kept, ...newRows] });
    } catch (e) {
      setGenErr(e instanceof Error ? e.message : String(e));
    }
  };

  const setRow = (i: number, x: Partial<AwardForm["rows"][number]>) => patch({ rows: form.rows.map((r, j) => (j === i ? { ...r, ...x } : r)) });

  return (
    <form onSubmit={(e) => { e.preventDefault(); p.onSave(); }}>
      <h2 style={S.h2}>{form.id ? "Edit award" : "New award"}</h2>
      <div style={S.row}>
        <TextInput label="Symbol" value={form.symbol} onChange={(v) => patch({ symbol: v })} width={110} placeholder="ACME" />
        <TextInput label="Grant date" type="date" value={form.grantDate} onChange={(v) => patch({ grantDate: v })} width={160} />
        <TextInput label="Total shares" type="number" step="any" value={form.totalShares} onChange={(v) => patch({ totalShares: v })} width={130} />
        <TextInput
          label="Withholding election override (%)"
          type="number"
          step="any"
          value={form.election}
          onChange={(v) => patch({ election: v })}
          width={230}
          hint={`Blank uses the global ${p.globalElection}%`}
        />
      </div>
      <div style={S.row}>
        <TextInput label="Notes" value={form.notes} onChange={(v) => patch({ notes: v })} width={420} />
      </div>

      <h3 style={S.h3}>Schedule helper</h3>
      <div style={S.row}>
        <TextInput label="First vest date" type="date" value={gen.first} onChange={(v) => setGen({ ...gen, first: v })} width={160} />
        <TextInput label="Number of vests" type="number" value={gen.count} onChange={(v) => setGen({ ...gen, count: v })} width={130} />
        <SelectInput
          label="Months between vests"
          value={gen.months}
          options={[1, 2, 3, 4, 6, 12].map((m) => ({ value: String(m), label: String(m) }))}
          onChange={(v) => setGen({ ...gen, months: v })}
          width={170}
        />
        <Btn onClick={generate}>Generate vest rows</Btn>
      </div>
      <div style={S.muted}>Splits the total evenly into whole shares; any remainder goes on the last vest.</div>
      {genErr ? <Message kind="notice">{genErr}</Message> : null}

      <h3 style={S.h3}>Vest events</h3>
      {form.rows.length === 0 ? <Message kind="note">No vest rows yet. Generate a schedule or add rows by hand.</Message> : null}
      {form.rows.map((r, i) => (
        <div key={r.id} style={S.row}>
          <TextInput label={`Vest ${i + 1} date`} type="date" value={r.vestDate} onChange={(v) => setRow(i, { vestDate: v })} width={160} />
          <TextInput label={`Vest ${i + 1} shares`} type="number" step="any" value={r.shares} onChange={(v) => setRow(i, { shares: v })} width={120} />
          <span style={{ ...S.muted, minWidth: 110 }}>{statusOf(r.id)}</span>
          <Btn onClick={() => patch({ rows: form.rows.filter((_, j) => j !== i) })} title={`Remove vest ${i + 1}`}>
            Remove vest {i + 1}
          </Btn>
        </div>
      ))}
      <div style={S.row}>
        <Btn onClick={() => patch({ rows: [...form.rows, { id: `${form.id ?? "new"}-v${Date.now().toString(36)}${form.rows.length}`, vestDate: "", shares: "" }] })}>Add vest row</Btn>
      </div>
      {diff != null && form.rows.length > 0 && diff !== 0 ? (
        <Message kind="notice">
          Vest rows total {fmtShares(parseNumber(form.totalShares)! + diff)} shares, {fmtShares(Math.abs(diff))} {diff > 0 ? "more" : "fewer"} than the award total.
        </Message>
      ) : null}

      <Errors errors={p.errors} />
      <div style={S.row}>
        <Btn primary type="submit" onClick={() => {}} disabled={p.busy}>
          Save award
        </Btn>
        <Btn onClick={p.onCancel} disabled={p.busy}>
          Cancel
        </Btn>
      </div>
    </form>
  );
}
