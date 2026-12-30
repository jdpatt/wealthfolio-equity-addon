import { useState } from "react";
import { Button, Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@wealthfolio/ui";
import { compareStrings, DEFAULT_PLAN_ID, esppQualifyingDate, isIsoDate, type EquityPlan, type EsppOffering, type ISODate, type VestStatus } from "equity-core";
import { fmtDate, shown } from "../format";
import { computePurchasePrice, expectedPurchases, emptyEsppForm, formToOffering, newId, numText, offeringToForm, switchPlan, type EsppForm, type PlanDefaults } from "../viewModel";
import { ErrorList, Field, PlanField, SelectField, SwitchField, submitOnEnter, FormFooter, useSave, useTickerChange } from "./parts";

const STATUS_OPTIONS: readonly { value: VestStatus; label: string }[] = [
  { value: "forecast", label: "Expected (not yet purchased)" },
  { value: "confirmed", label: "Purchased" },
  { value: "skipped", label: "Skipped" },
];

/** Add (offering = null) or edit an ESPP offering together with its purchases. */
export function EsppDialog(p: { open: boolean; offering: EsppOffering | null; plans: readonly EquityPlan[]; defaultsOf: (planId: string) => PlanDefaults; usRules: boolean; today: ISODate; onClose: () => void; onSave: (o: EsppOffering, tickerWas?: string) => Promise<void> }) {
  return (
    <Dialog open={p.open} onOpenChange={(o) => !o && p.onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-3xl">{p.open ? <EsppFormBody {...p} /> : null}</DialogContent>
    </Dialog>
  );
}

function EsppFormBody({ offering, plans, defaultsOf, usRules, today, onClose, onSave }: { offering: EsppOffering | null; plans: readonly EquityPlan[]; defaultsOf: (planId: string) => PlanDefaults; usRules: boolean; today: ISODate; onClose: () => void; onSave: (o: EsppOffering, tickerWas?: string) => Promise<void> }) {
  const [form, setForm] = useState<EsppForm>(() => (offering ? offeringToForm(offering) : emptyEsppForm(defaultsOf(DEFAULT_PLAN_ID))));
  const [length, setLength] = useState("24");
  const [every, setEvery] = useState("6");
  const [note, setNote] = useState("");
  const generate = () => {
    const rows = expectedPurchases(form, { lengthMonths: Number(length), everyMonths: Number(every), today });
    setForm((f) => ({ ...f, purchases: [...f.purchases, ...rows].sort((a, b) => compareStrings(a.purchaseDate, b.purchaseDate)) }));
    setNote(rows.length ? `Added ${rows.length} expected purchase${rows.length === 1 ? "" : "s"}. Check shares and FMV.` : "Nothing to add: set an offering date, and the period must fit the length.");
  };
  const { errors, setErrors, busy, run } = useSave();
  const patch = (x: Partial<EsppForm>) => setForm((f) => ({ ...f, ...x }));
  const setRow = (i: number, x: Partial<EsppForm["purchases"][number]>) => setForm((f) => ({ ...f, purchases: f.purchases.map((r, j) => (j === i ? { ...r, ...x } : r)) }));

  const ticker = useTickerChange(offering?.symbol, form.symbol, (offering?.purchases ?? []).some((x) => x.activityIds?.length));

  const submit = async () => {
    const r = formToOffering(form, offering);
    setErrors(r.errors);
    const value = r.value;
    if (!value) return;
    await run(async () => {
      await onSave(value, ticker.tickerWas);
      onClose();
    });
  };

  return (
    <div role="form"
      className="space-y-4" onKeyDown={submitOnEnter(() => void submit())}>
      <DialogHeader>
        <DialogTitle>{offering ? "Edit ESPP offering" : "Add ESPP offering"}</DialogTitle>
        <DialogDescription>An offering and its purchases. The purchase price is computed from the subscription price, discount and lookback unless you enter it.</DialogDescription>
      </DialogHeader>

      <PlanField plans={plans} value={form.planId} onChange={(v) => setForm((f) => (offering ? { ...f, planId: v } : switchPlan(f, v, defaultsOf)))} />
      <div className="grid gap-3 sm:grid-cols-4">
        <Field label="Symbol" value={form.symbol} onChange={(v) => patch({ symbol: v })} placeholder="ACME" />
        <Field label="Offering date" type="date" value={form.offeringDate} onChange={(v) => patch({ offeringDate: v })} />
        <Field label="Subscription price" type="number" value={form.offeringFmv} onChange={(v) => patch({ offeringFmv: v })} />
        <Field label="Discount (%)" type="number" value={form.discountPct} onChange={(v) => patch({ discountPct: v })} />
      </div>
      {ticker.field}
      <SwitchField label="Lookback" checked={form.lookback} onChange={(v) => patch({ lookback: v })} hint="Discount applies to the lower of the subscription price and purchase FMV" />

      <section aria-labelledby="espp-purchases" className="space-y-3">
        <h3 id="espp-purchases" className="text-sm font-semibold">
          Purchases
        </h3>
        {form.purchases.length === 0 ? <p className="text-muted-foreground text-sm">No purchases yet. Add one for each purchase date in the offering.</p> : null}
        {form.purchases.map((r, i) => {
          const auto = computePurchasePrice(form, r);
          const q = usRules && isIsoDate(form.offeringDate) && isIsoDate(r.purchaseDate) ? esppQualifyingDate(form.offeringDate, r.purchaseDate) : null;
          return (
            <div key={r.id} className="space-y-3 rounded-lg border p-3">
              <div className="grid gap-3 sm:grid-cols-3">
                <Field label={`Purchase ${i + 1} date`} type="date" value={r.purchaseDate} onChange={(v) => setRow(i, { purchaseDate: v })} />
                <Field label={`Purchase ${i + 1} FMV`} hint="Share price on the purchase date" type="number" value={r.purchaseFmv} onChange={(v) => setRow(i, { purchaseFmv: v })} />
                <Field
                  label={`Purchase ${i + 1} purchase price`}
                  type="number"
                  value={r.price}
                  onChange={(v) => setRow(i, { price: v })}
                  hint={auto != null ? `Computed: ${shown.fmtPrice(auto)}` : "Blank = computed"}
                />
                <Field label={`Purchase ${i + 1} shares`} type="number" value={r.shares} onChange={(v) => setRow(i, { shares: v })} />
                <SelectField label={`Purchase ${i + 1} status`} value={r.status} options={STATUS_OPTIONS} onChange={(v) => setRow(i, { status: v })} className="sm:col-span-2" />
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-muted-foreground text-xs">{usRules ? `Qualifying date: ${q ? fmtDate(q) : "enter both dates"}` : ""}</span>
                <div className="flex gap-2">
                  <Button type="button" variant="outline" size="sm" onClick={() => auto != null && setRow(i, { price: numText(auto) })} disabled={auto == null}>
                    Use computed price
                  </Button>
                  <Button type="button" variant="ghost" size="sm" onClick={() => patch({ purchases: form.purchases.filter((_, j) => j !== i) })} aria-label={`Remove purchase ${i + 1}`}>
                    Remove
                  </Button>
                </div>
              </div>
            </div>
          );
        })}
        <div className="grid items-end gap-3 sm:grid-cols-3">
          <Field label="Offering length (months)" type="number" value={length} onChange={setLength} />
          <Field label="Purchase every (months)" type="number" value={every} onChange={setEvery} />
          <Button type="button" variant="outline" onClick={generate}>
            Generate expected purchases
          </Button>
        </div>
        {note ? <p className="text-muted-foreground text-xs">{note}</p> : null}
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => patch({ purchases: [...form.purchases, { id: newId("purchase"), purchaseDate: "", purchaseFmv: "", price: "", shares: "", status: "forecast" }] })}
        >
          Add purchase
        </Button>
      </section>

      <ErrorList errors={errors} />
      <FormFooter busy={busy} onCancel={onClose} onSave={() => void submit()} saveLabel="Save offering" />
    </div>
  );
}
