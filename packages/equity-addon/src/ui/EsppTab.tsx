import { useState } from "react";
import { esppQualifyingDate, sellNowVsWait, type EsppOffering, type EsppPurchase, type VestStatus } from "equity-core";
import { fmtMoney, fmtPrice, fmtShares } from "../format";
import {
  computePurchasePrice,
  currentPriceFor,
  describeError,
  emptyEsppForm,
  formToOffering,
  lotFor,
  newId,
  numText,
  offeringToForm,
  parseNumber,
  type EsppForm,
  type PricingCtx,
} from "../viewModel";
import { Btn, Check, Errors, Message, S, SelectInput, TextInput } from "./kit";
import type { TabProps } from "./types";

const STATUS_OPTIONS: readonly { value: VestStatus; label: string }[] = [
  { value: "forecast", label: "Expected (not yet purchased)" },
  { value: "confirmed", label: "Purchased" },
  { value: "skipped", label: "Skipped" },
];

export function EsppTab({ data, pricing, today, actions }: TabProps) {
  const [form, setForm] = useState<EsppForm | null>(null);
  const [errors, setErrors] = useState<string[]>([]);
  const [msg, setMsg] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const existing = form?.id ? data.offerings.find((o) => o.id === form.id) ?? null : null;

  const save = async () => {
    if (!form) return;
    const r = formToOffering(form, existing);
    setErrors(r.errors);
    if (!r.value) return;
    setBusy(true);
    try {
      await actions.saveOffering(r.value);
      setForm(null);
      setMsg(`Saved offering ${r.value.symbol} (${r.value.offeringDate}).`);
    } catch (e) {
      setErrors([describeError(e)]);
    } finally {
      setBusy(false);
    }
  };

  const remove = async (o: EsppOffering) => {
    setBusy(true);
    try {
      await actions.deleteOffering(o.id);
      setConfirmDelete(null);
      setMsg(`Deleted offering ${o.symbol}.`);
    } catch (e) {
      setErrors([describeError(e)]);
    } finally {
      setBusy(false);
    }
  };

  if (form) {
    return <OfferingEditor form={form} setForm={setForm} errors={errors} busy={busy} onSave={save} onCancel={() => { setForm(null); setErrors([]); }} />;
  }

  return (
    <div>
      <div style={S.row}>
        <Btn primary onClick={() => { setForm(emptyEsppForm(data.settings.esppLookback)); setErrors([]); setMsg(null); }}>
          Add offering
        </Btn>
      </div>
      {msg ? <Message kind="ok">{msg}</Message> : null}
      <Errors errors={errors} />
      {data.offerings.length === 0 ? <Message kind="note">No ESPP offerings yet. Add one, or import data on the Data tab.</Message> : null}
      {data.offerings.map((o) => (
        <div key={o.id} style={S.card}>
          <div style={S.row}>
            <strong>{o.symbol}</strong>
            <span>offering {o.offeringDate}</span>
            <span>offering FMV {fmtPrice(o.offeringFmv)}</span>
            <span>{o.discountPct}% discount</span>
            <span>{o.lookback ? "lookback" : "no lookback"}</span>
          </div>
          <div style={{ overflowX: "auto" }}>
            <table style={S.table}>
              <thead>
                <tr>
                  {["Purchase date", "Status", "Shares", "FMV", "Price paid", "Total paid", "Qualifying date"].map((h, i) => (
                    <th key={h} scope="col" style={{ ...S.th, ...(i >= 2 && i <= 5 ? S.num : {}) }}>
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {o.purchases.map((pu) => (
                  <tr key={pu.id}>
                    <td style={S.td}>{pu.purchaseDate}</td>
                    <td style={S.td}>{pu.status === "confirmed" ? "purchased" : pu.status}</td>
                    <td style={{ ...S.td, ...S.num }}>{fmtShares(pu.shares)}</td>
                    <td style={{ ...S.td, ...S.num }}>{fmtPrice(pu.purchaseFmv)}</td>
                    <td style={{ ...S.td, ...S.num }}>{fmtPrice(pu.price)}</td>
                    <td style={{ ...S.td, ...S.num }}>{fmtMoney(pu.totalPaid)}</td>
                    <td style={S.td}>
                      {esppQualifyingDate(o.offeringDate, pu.purchaseDate)}
                      {today >= esppQualifyingDate(o.offeringDate, pu.purchaseDate) ? " (qualifying now)" : ""}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div style={S.row}>
            <Btn onClick={() => { setForm(offeringToForm(o)); setErrors([]); setMsg(null); }}>Edit</Btn>
            {confirmDelete === o.id ? (
              <>
                <span>Delete this offering and its {o.purchases.length} purchases? This cannot be undone.</span>
                <Btn onClick={() => void remove(o)} disabled={busy}>
                  Yes, delete
                </Btn>
                <Btn onClick={() => setConfirmDelete(null)}>Keep</Btn>
              </>
            ) : (
              <Btn onClick={() => setConfirmDelete(o.id)}>Delete</Btn>
            )}
          </div>
        </div>
      ))}
      {data.offerings.length ? <SellPanel offerings={data.offerings} pricing={pricing} today={today} /> : null}
    </div>
  );
}

function OfferingEditor(p: {
  form: EsppForm;
  setForm: (f: EsppForm) => void;
  errors: string[];
  busy: boolean;
  onSave: () => void;
  onCancel: () => void;
}) {
  const { form, setForm } = p;
  const patch = (x: Partial<EsppForm>) => setForm({ ...form, ...x });
  const setRow = (i: number, x: Partial<EsppForm["purchases"][number]>) => patch({ purchases: form.purchases.map((r, j) => (j === i ? { ...r, ...x } : r)) });
  return (
    <form onSubmit={(e) => { e.preventDefault(); p.onSave(); }}>
      <h2 style={S.h2}>{form.id ? "Edit offering" : "New offering"}</h2>
      <div style={S.row}>
        <TextInput label="Symbol" value={form.symbol} onChange={(v) => patch({ symbol: v })} width={110} placeholder="ACME" />
        <TextInput label="Offering date" type="date" value={form.offeringDate} onChange={(v) => patch({ offeringDate: v })} width={160} />
        <TextInput label="Offering FMV" type="number" step="any" value={form.offeringFmv} onChange={(v) => patch({ offeringFmv: v })} width={130} />
        <TextInput label="Discount (%)" type="number" step="any" value={form.discountPct} onChange={(v) => patch({ discountPct: v })} width={120} />
        <Check label="Lookback" checked={form.lookback} onChange={(v) => patch({ lookback: v })} />
      </div>

      <h3 style={S.h3}>Purchases</h3>
      {form.purchases.length === 0 ? <Message kind="note">No purchases yet. Add one for each purchase date in the offering.</Message> : null}
      {form.purchases.map((r, i) => {
        const auto = computePurchasePrice(form, r);
        const q = form.offeringDate && r.purchaseDate && /^\d{4}-\d{2}-\d{2}$/.test(form.offeringDate) && /^\d{4}-\d{2}-\d{2}$/.test(r.purchaseDate) ? esppQualifyingDate(form.offeringDate, r.purchaseDate) : null;
        return (
          <div key={r.id} style={S.card}>
            <div style={S.row}>
              <TextInput label={`Purchase ${i + 1} date`} type="date" value={r.purchaseDate} onChange={(v) => setRow(i, { purchaseDate: v })} width={160} />
              <TextInput label={`Purchase ${i + 1} FMV`} type="number" step="any" value={r.purchaseFmv} onChange={(v) => setRow(i, { purchaseFmv: v })} width={130} />
              <TextInput
                label={`Purchase ${i + 1} price paid`}
                type="number"
                step="any"
                value={r.price}
                onChange={(v) => setRow(i, { price: v })}
                width={150}
                hint={auto != null ? `Computed: ${fmtPrice(auto)}` : "Blank = computed"}
              />
              <TextInput label={`Purchase ${i + 1} shares`} type="number" step="any" value={r.shares} onChange={(v) => setRow(i, { shares: v })} width={120} />
              <SelectInput label={`Purchase ${i + 1} status`} value={r.status} options={STATUS_OPTIONS} onChange={(v) => setRow(i, { status: v })} width={230} />
            </div>
            <div style={S.row}>
              <span style={S.muted}>Qualifying date: {q ?? "enter both dates"}</span>
              <Btn onClick={() => auto != null && setRow(i, { price: numText(auto) })} disabled={auto == null}>
                Use computed price for purchase {i + 1}
              </Btn>
              <Btn onClick={() => patch({ purchases: form.purchases.filter((_, j) => j !== i) })}>Remove purchase {i + 1}</Btn>
            </div>
          </div>
        );
      })}
      <div style={S.row}>
        <Btn onClick={() => patch({ purchases: [...form.purchases, { id: newId("purchase"), purchaseDate: "", purchaseFmv: "", price: "", shares: "", status: "forecast" }] })}>Add purchase</Btn>
      </div>
      <Errors errors={p.errors} />
      <div style={S.row}>
        <Btn primary type="submit" onClick={() => {}} disabled={p.busy}>
          Save offering
        </Btn>
        <Btn onClick={p.onCancel} disabled={p.busy}>
          Cancel
        </Btn>
      </div>
    </form>
  );
}

function SellPanel({ offerings, pricing, today }: { offerings: EsppOffering[]; pricing: PricingCtx; today: string }) {
  const choices = offerings.flatMap((o) => o.purchases.map((pu) => ({ o, pu, key: `${o.id}|${pu.id}` })));
  const [sel, setSel] = useState(choices[0]?.key ?? "");
  const [assumed, setAssumed] = useState("");
  const [currentOverride, setCurrentOverride] = useState("");
  const chosen = choices.find((c) => c.key === sel) ?? choices[0];
  if (!chosen) return null;
  return <SellPanelBody key={chosen.key} o={chosen.o} pu={chosen.pu} choices={choices} sel={chosen.key} setSel={setSel} assumed={assumed} setAssumed={setAssumed} currentOverride={currentOverride} setCurrentOverride={setCurrentOverride} pricing={pricing} today={today} />;
}

function SellPanelBody(p: {
  o: EsppOffering;
  pu: EsppPurchase;
  choices: { o: EsppOffering; pu: EsppPurchase; key: string }[];
  sel: string;
  setSel: (s: string) => void;
  assumed: string;
  setAssumed: (s: string) => void;
  currentOverride: string;
  setCurrentOverride: (s: string) => void;
  pricing: PricingCtx;
  today: string;
}) {
  const auto = currentPriceFor(p.o.symbol, p.pricing);
  const current = parseNumber(p.currentOverride) ?? auto;
  const assumed = parseNumber(p.assumed) ?? current;
  const result =
    current != null && assumed != null
      ? sellNowVsWait({ lot: lotFor(p.o, p.pu), today: p.today, currentPrice: current, assumedPriceAtQualifying: assumed, rates: p.pricing.settings.esppRates })
      : null;
  return (
    <div style={S.card}>
      <h2 style={{ ...S.h2, marginTop: 0 }}>Sell now vs wait</h2>
      <div style={S.row}>
        <SelectInput
          label="Purchase lot"
          value={p.sel}
          options={p.choices.map((c) => ({ value: c.key, label: `${c.o.symbol} bought ${c.pu.purchaseDate} (${fmtShares(c.pu.shares)} sh)` }))}
          onChange={p.setSel}
          width={300}
        />
        <TextInput
          label="Current price"
          type="number"
          step="any"
          value={p.currentOverride || (auto != null ? String(auto) : "")}
          onChange={p.setCurrentOverride}
          width={140}
          hint={auto != null ? "Auto-filled from quotes or manual price" : "No price available, enter one"}
        />
        <TextInput
          label="Assumed price at qualifying date"
          type="number"
          step="any"
          value={p.assumed || (current != null ? String(current) : "")}
          onChange={p.setAssumed}
          width={220}
        />
      </div>
      {!result ? (
        <Message kind="notice">Enter a current price to compare. Hold at least one share so a quote exists, or add a manual price in Settings.</Message>
      ) : result.alreadyQualifying ? (
        <Message kind="note">
          This lot already qualifies (qualifying date {esppQualifyingDate(p.o.offeringDate, p.pu.purchaseDate)}). Selling now: after-tax proceeds {fmtMoney(result.sellNow.afterTaxProceeds)},
          estimated tax {fmtMoney(result.sellNow.tax)}.
        </Message>
      ) : (
        <div role="region" aria-label="Sell now versus wait result">
          <table style={S.table}>
            <thead>
              <tr>
                {["Scenario", "Date", "Price", "Qualifying", "Ordinary income", "Capital gain", "Est. tax", "After-tax proceeds"].map((h, i) => (
                  <th key={h} scope="col" style={{ ...S.th, ...(i >= 2 && i !== 3 ? S.num : {}) }}>
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {([["Sell now", result.sellNow], ["Wait", result.wait]] as const).map(([name, s]) => (
                <tr key={name}>
                  <td style={S.td}>{name}</td>
                  <td style={S.td}>{s.date}</td>
                  <td style={{ ...S.td, ...S.num }}>{fmtPrice(s.price)}</td>
                  <td style={S.td}>{s.qualifying ? "yes" : "no"}</td>
                  <td style={{ ...S.td, ...S.num }}>{fmtMoney(s.ordinaryIncome)}</td>
                  <td style={{ ...S.td, ...S.num }}>{fmtMoney(s.capitalGain)}</td>
                  <td style={{ ...S.td, ...S.num }}>{fmtMoney(s.tax)}</td>
                  <td style={{ ...S.td, ...S.num }}>{fmtMoney(s.afterTaxProceeds)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p>
            Waiting is {result.delta >= 0 ? "better" : "worse"} by <strong>{fmtMoney(Math.abs(result.delta))}</strong> at the assumed price.{" "}
            Break-even price at the qualifying date: <strong>{fmtPrice(result.breakEvenPrice)}</strong>
            {current != null && result.breakEvenPrice != null ? ` (current price ${fmtPrice(current)})` : ""}.
          </p>
          <div style={S.muted}>Rough: flat rates from Settings, no AMT, no withholding, purchase cost treated as sunk.</div>
        </div>
      )}
    </div>
  );
}
