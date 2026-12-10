import { useState } from "react";
import { Button, Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@wealthfolio/ui";
import type { Award } from "equity-core";
import { shown } from "../format";
import {
  awardToForm,
  describeError,
  emptyAwardForm,
  formToAward,
  generateSchedule,
  VEST_FREQUENCIES,
  describeSchedule,
  newId,
  parseNumber,
  percentPerVest,
  vestsForPercent,
  withholdingBuckets,
  scheduleDifference,
  type AwardForm,
  type PricingCtx,
} from "../viewModel";
import { ErrorList, Field, Notice, SelectField, submitOnEnter } from "./parts";

/** Add (award = null) or edit an award, with the schedule helper. Remount per open so form state resets. */
export function AwardDialog(p: { open: boolean; award: Award | null; pricing: PricingCtx; onClose: () => void; onSave: (a: Award) => Promise<void> }) {
  return (
    <Dialog open={p.open} onOpenChange={(o) => !o && p.onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-3xl">
        {p.open ? <AwardFormBody {...p} /> : null}
      </DialogContent>
    </Dialog>
  );
}

function AwardFormBody({ award, pricing, onClose, onSave }: { award: Award | null; pricing: PricingCtx; onClose: () => void; onSave: (a: Award) => Promise<void> }) {
  const [form, setForm] = useState<AwardForm>(() => (award ? awardToForm(award) : emptyAwardForm()));
  const [errors, setErrors] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [gen, setGen] = useState({ first: "", count: "16", pct: "6.25", months: "3" });
  const [genErr, setGenErr] = useState<string | null>(null);
  const patch = (x: Partial<AwardForm>) => setForm((f) => ({ ...f, ...x }));
  const diff = scheduleDifference(form);
  const lockedIds = new Set((award?.vests ?? []).filter((v) => v.status === "confirmed" || v.status === "skipped").map((v) => v.id));
  const statusOf = (id: string) => award?.vests.find((v) => v.id === id)?.status ?? "new";

  const generate = () => {
    setGenErr(null);
    try {
      const total = parseNumber(form.totalShares);
      const count = parseNumber(gen.count);
      const months = parseNumber(gen.months);
      if (total == null || total <= 0) throw new RangeError("Enter the award's total shares first.");
      if (!gen.first) throw new RangeError("Enter the first vest date.");
      if (!gen.count) throw new RangeError("Enter the number of vests, or a percent per vest that divides 100 evenly (6.25, 12.5, 25).");
      const prefix = form.id ?? newId("award");
      const rows = generateSchedule({ totalShares: total, firstVestDate: gen.first, count: count ?? 0, monthsBetween: months ?? 0, idPrefix: prefix });
      // Keep confirmed or skipped vests as they are; replace the rest with the generated schedule.
      const kept = form.rows.filter((r) => lockedIds.has(r.id));
      const keptShares = kept.reduce((a, r) => a + (parseNumber(r.shares) ?? 0), 0);
      const newRows = rows.map((r) => ({ id: kept.some((k) => k.id === r.id) ? newId(prefix) : r.id, vestDate: r.vestDate, shares: String(r.shares) }));
      if (keptShares > 0)
        setGenErr(`Kept ${kept.length} confirmed or skipped vest(s) (${shown.fmtShares(keptShares)} shares); the generated rows still cover the full total, so check the difference below.`);
      patch({ rows: [...kept, ...newRows] });
    } catch (e) {
      setGenErr(e instanceof Error ? e.message : String(e));
    }
  };

  const setRow = (i: number, x: Partial<AwardForm["rows"][number]>) => setForm((f) => ({ ...f, rows: f.rows.map((r, j) => (j === i ? { ...r, ...x } : r)) }));

  const submit = async () => {
    const r = formToAward(form, award, pricing);
    setErrors(r.errors);
    if (!r.value) return;
    setBusy(true);
    try {
      await onSave(r.value);
      onClose();
    } catch (e) {
      setErrors([describeError(e)]);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div role="form"
      className="space-y-4" onKeyDown={submitOnEnter(() => void submit())}>
      <DialogHeader>
        <DialogTitle>{award ? "Edit award" : "Add award"}</DialogTitle>
        <DialogDescription>An RSU grant and its vesting schedule. Estimates use the current price and your settings.</DialogDescription>
      </DialogHeader>

      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Award ID (optional)" value={form.awardNumber} onChange={(v) => patch({ awardNumber: v })} placeholder="A-1001" hint="Shown as Award ID; blank uses an internal id" />
        <Field label="Symbol" value={form.symbol} onChange={(v) => patch({ symbol: v })} placeholder="ACME" />
        <Field label="Award date" type="date" value={form.grantDate} onChange={(v) => patch({ grantDate: v })} />
        <Field label="Total shares" type="number" value={form.totalShares} onChange={(v) => patch({ totalShares: v })} />
        <Field label="Notes" value={form.notes} onChange={(v) => patch({ notes: v })} />
        <Field
          label="FMV basis (optional)"
          value={form.fmvBasis}
          onChange={(v) => patch({ fmvBasis: v })}
          placeholder="Closing price on vest date"
          hint="Info only: what your plan's vest price is based on"
        />
      </div>

      <fieldset className="space-y-2">
        <legend className="text-sm font-semibold">Withholding override (%)</legend>
        <div className="grid gap-3 sm:grid-cols-3">
          {withholdingBuckets(pricing.settings).map((b) => (
            <Field
              key={b.key}
              label={b.name}
              type="number"
              value={form.withholding[b.key]}
              onChange={(v) => patch({ withholding: { ...form.withholding, [b.key]: v } })}
              hint={`Blank uses the global ${pricing.settings.withholding[b.key]}%`}
            />
          ))}
        </div>
      </fieldset>

      <section aria-labelledby="schedule-helper" className="space-y-3 rounded-lg border p-3">
        <div>
          <h3 id="schedule-helper" className="text-sm font-semibold">
            Schedule helper
          </h3>
          <p className="text-muted-foreground text-xs">
            Splits the total evenly into whole shares; any remainder goes on the last vest. Enter the number of vests or the percent per vest; the other follows.
          </p>
        </div>
        <div className="grid items-end gap-3 sm:grid-cols-4">
          <Field label="First vest date" type="date" value={gen.first} onChange={(v) => setGen({ ...gen, first: v })} />
          <SelectField
            label="Frequency"
            value={gen.months}
            options={VEST_FREQUENCIES.map((f) => ({ value: String(f.months), label: f.label }))}
            onChange={(v) => setGen({ ...gen, months: v })}
          />
          <Field label="Number of vests" type="number" value={gen.count} onChange={(v) => setGen({ ...gen, count: v, pct: percentPerVest(v) })} />
          <Field label="% per vest" type="number" value={gen.pct} onChange={(v) => setGen({ ...gen, pct: v, count: vestsForPercent(v) })} />
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <Button type="button" variant="outline" onClick={generate}>
            Generate vest rows
          </Button>
          <span className="text-muted-foreground text-xs">
            {describeSchedule(gen.count, Number(gen.months)) || (gen.pct ? "Percent per vest must divide 100 evenly (6.25, 12.5, 25)." : "")}
          </span>
        </div>
        {genErr ? <Notice kind="warning">{genErr}</Notice> : null}
      </section>

      <section aria-labelledby="vest-events" className="space-y-2">
        <h3 id="vest-events" className="text-sm font-semibold">
          Vest events
        </h3>
        {form.rows.length === 0 ? <p className="text-muted-foreground text-sm">No vest rows yet. Generate a schedule or add rows by hand.</p> : null}
        {form.rows.length > 0 ? (
          <div className="max-h-72 space-y-2 overflow-y-auto rounded-md border p-2" tabIndex={0} aria-label="Vest rows">
            {form.rows.map((r, i) => (
              <div key={r.id} className="grid items-end gap-3 sm:grid-cols-4">
                <Field label={`Vest ${i + 1} date`} type="date" value={r.vestDate} onChange={(v) => setRow(i, { vestDate: v })} />
                <Field label={`Vest ${i + 1} shares`} type="number" value={r.shares} onChange={(v) => setRow(i, { shares: v })} />
                <span className="text-muted-foreground pb-2 text-xs">{statusOf(r.id)}</span>
                <Button type="button" variant="ghost" onClick={() => patch({ rows: form.rows.filter((_, j) => j !== i) })} aria-label={`Remove vest ${i + 1}`}>
                  Remove
                </Button>
              </div>
            ))}
          </div>
        ) : null}
        <Button type="button" variant="outline" size="sm" onClick={() => patch({ rows: [...form.rows, { id: `${form.id ?? "new"}-v${Date.now().toString(36)}${form.rows.length}`, vestDate: "", shares: "" }] })}>
          Add vest row
        </Button>
        {diff != null && form.rows.length > 0 && diff !== 0 ? (
          <Notice kind="warning">
            Vest rows total {shown.fmtShares(parseNumber(form.totalShares)! + diff)} shares, {shown.fmtShares(Math.abs(diff))} {diff > 0 ? "more" : "fewer"} than the award total.
          </Notice>
        ) : null}
      </section>

      <ErrorList errors={errors} />
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onClose} disabled={busy}>
          Cancel
        </Button>
        <Button type="button" onClick={() => { void submit(); }} disabled={busy}>
          Save award
        </Button>
      </DialogFooter>
    </div>
  );
}
