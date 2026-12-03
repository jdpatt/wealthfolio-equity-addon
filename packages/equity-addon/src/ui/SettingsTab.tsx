import { useEffect, useState } from "react";
import { DEFAULT_ESPP_RATES, DEFAULT_TAX_RATES, type EsppRates, type PriceMode, type RoundingRule, type Settings, type TaxRates } from "equity-core";
import { describeError, parseNumber } from "../viewModel";
import { normSymbol } from "../prices";
import type { AccountOption } from "../runtime";
import { Btn, Check, Errors, Message, S, SelectInput, TextInput } from "./kit";
import type { TabProps } from "./types";

interface ManualRow {
  symbol: string;
  price: string;
}

const TAX_LABELS: Record<keyof TaxRates, string> = {
  federalSupplementalPct: "Federal supplemental rate (%)",
  federalHighPct: "Federal rate above threshold (%)",
  federalHighThreshold: "Federal high-rate threshold",
  socialSecurityPct: "Social Security rate (%)",
  socialSecurityWageBase: "Social Security wage base",
  medicarePct: "Medicare rate (%)",
  additionalMedicarePct: "Additional Medicare rate (%)",
  additionalMedicareThreshold: "Additional Medicare threshold",
  statePct: "State rate (%)",
};
const ESPP_LABELS: Record<keyof EsppRates, string> = {
  ordinaryPct: "Ordinary income rate (%)",
  shortTermCapGainPct: "Short-term capital gain rate (%)",
  longTermCapGainPct: "Long-term capital gain rate (%)",
};

export function SettingsTab({ data, actions, runtime }: TabProps) {
  const s = data.settings;
  const [election, setElection] = useState(String(s.withholdElectionPct));
  const [rounding, setRounding] = useState<RoundingRule>(s.roundingRule);
  const [mode, setMode] = useState<PriceMode>(s.priceMode);
  const [growth, setGrowth] = useState(String(s.priceGrowthPctPerYear));
  const [haircut, setHaircut] = useState(String(s.priceHaircutPct));
  const [manual, setManual] = useState<ManualRow[]>(Object.entries(s.manualPrices).map(([symbol, p]) => ({ symbol, price: String(p) })));
  const [tax, setTax] = useState<Record<keyof TaxRates, string>>(() => Object.fromEntries(Object.entries(s.taxRates).map(([k, v]) => [k, String(v)])) as Record<keyof TaxRates, string>);
  const [espp, setEspp] = useState<Record<keyof EsppRates, string>>(() => Object.fromEntries(Object.entries(s.esppRates).map(([k, v]) => [k, String(v)])) as Record<keyof EsppRates, string>);
  const [lookback, setLookback] = useState(s.esppLookback);
  const [refund, setRefund] = useState(s.esppRefundOnLeave);
  const [accountId, setAccountId] = useState(s.defaultAccountId ?? "");
  const [accounts, setAccounts] = useState<AccountOption[] | null>(null);
  const [accountErr, setAccountErr] = useState<string | null>(null);
  const [errors, setErrors] = useState<string[]>([]);
  const [ok, setOk] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    runtime
      .listAccounts()
      .then((a) => live && setAccounts(a))
      .catch((e) => live && setAccountErr(describeError(e)));
    return () => {
      live = false;
    };
  }, [runtime]);

  const save = async () => {
    const errs: string[] = [];
    const el = parseNumber(election);
    if (el == null || el < 0 || el > 100) errs.push("Withholding election must be between 0 and 100.");
    const g = parseNumber(growth);
    if (g == null) errs.push("Annual growth must be a number.");
    const h = parseNumber(haircut);
    if (h == null || h < 0 || h > 100) errs.push("Haircut must be between 0 and 100.");
    const manualPrices: Record<string, number> = {};
    for (const r of manual) {
      if (!r.symbol.trim() && !r.price.trim()) continue;
      const p = parseNumber(r.price);
      if (!r.symbol.trim() || p == null || p < 0) errs.push(`Manual price for "${r.symbol || "(blank)"}" needs a symbol and a price of zero or more.`);
      else manualPrices[normSymbol(r.symbol)] = p;
    }
    const taxRates = { ...DEFAULT_TAX_RATES } as Record<string, number>;
    for (const k of Object.keys(DEFAULT_TAX_RATES) as (keyof TaxRates)[]) {
      const v = parseNumber(tax[k]);
      if (v == null || v < 0) errs.push(`${TAX_LABELS[k]} must be zero or more.`);
      else taxRates[k] = v;
    }
    const esppRates = { ...DEFAULT_ESPP_RATES } as Record<string, number>;
    for (const k of Object.keys(DEFAULT_ESPP_RATES) as (keyof EsppRates)[]) {
      const v = parseNumber(espp[k]);
      if (v == null || v < 0 || v > 100) errs.push(`${ESPP_LABELS[k]} must be between 0 and 100.`);
      else esppRates[k] = v;
    }
    setErrors(errs);
    setOk(null);
    if (errs.length) return;
    const next: Settings = {
      ...s,
      withholdElectionPct: el!,
      roundingRule: rounding,
      priceMode: mode,
      priceGrowthPctPerYear: g!,
      priceHaircutPct: h!,
      manualPrices,
      defaultAccountId: accountId || null,
      esppLookback: lookback,
      esppRefundOnLeave: refund,
      taxRates: taxRates as unknown as TaxRates,
      esppRates: esppRates as unknown as EsppRates,
    };
    try {
      await actions.saveSettings(next);
      setOk("Settings saved.");
    } catch (e) {
      setErrors([describeError(e)]);
    }
  };

  return (
    <form onSubmit={(e) => { e.preventDefault(); void save(); }}>
      <h2 style={S.h2}>RSU withholding</h2>
      <div style={S.row}>
        <TextInput label="Withholding election (%)" type="number" step="any" value={election} onChange={setElection} width={180} hint="Global default; each award can override it" />
        <SelectInput
          label="Rounding of withheld shares"
          value={rounding}
          options={[
            { value: "nearest", label: "Nearest whole share" },
            { value: "floor", label: "Round down" },
            { value: "ceil", label: "Round up" },
          ]}
          onChange={setRounding}
          width={220}
        />
      </div>

      <h2 style={S.h2}>Future price assumption</h2>
      <div style={S.row}>
        <SelectInput
          label="Price mode"
          value={mode}
          options={[
            { value: "flat", label: "Flat (current price)" },
            { value: "growth", label: "Growth per year" },
            { value: "haircut", label: "Haircut on current price" },
          ]}
          onChange={setMode}
          width={220}
        />
        <TextInput label="Annual growth (%)" type="number" step="any" value={growth} onChange={setGrowth} width={150} />
        <TextInput label="Haircut (%)" type="number" step="any" value={haircut} onChange={setHaircut} width={130} />
      </div>

      <h2 style={S.h2}>Manual prices</h2>
      <div style={S.muted}>Used only when no market quote exists for the symbol.</div>
      {manual.map((r, i) => (
        <div key={i} style={S.row}>
          <TextInput label={`Manual price ${i + 1} symbol`} value={r.symbol} onChange={(v) => setManual(manual.map((m, j) => (j === i ? { ...m, symbol: v } : m)))} width={140} />
          <TextInput label={`Manual price ${i + 1} value`} type="number" step="any" value={r.price} onChange={(v) => setManual(manual.map((m, j) => (j === i ? { ...m, price: v } : m)))} width={150} />
          <Btn onClick={() => setManual(manual.filter((_, j) => j !== i))}>Remove manual price {i + 1}</Btn>
        </div>
      ))}
      <div style={S.row}>
        <Btn onClick={() => setManual([...manual, { symbol: "", price: "" }])}>Add manual price</Btn>
      </div>

      <h2 style={S.h2}>Tax-stack rates (rough)</h2>
      <div style={S.row}>
        {(Object.keys(TAX_LABELS) as (keyof TaxRates)[]).map((k) => (
          <TextInput key={k} label={TAX_LABELS[k]} type="number" step="any" value={tax[k]} onChange={(v) => setTax({ ...tax, [k]: v })} width={210} />
        ))}
      </div>
      <h2 style={S.h2}>ESPP rates and defaults</h2>
      <div style={S.row}>
        {(Object.keys(ESPP_LABELS) as (keyof EsppRates)[]).map((k) => (
          <TextInput key={k} label={ESPP_LABELS[k]} type="number" step="any" value={espp[k]} onChange={(v) => setEspp({ ...espp, [k]: v })} width={230} />
        ))}
      </div>
      <div style={S.row}>
        <Check label="Lookback by default for new offerings" checked={lookback} onChange={setLookback} />
        <Check label="Refund contributions on leave" checked={refund} onChange={setRefund} />
      </div>

      <h2 style={S.h2}>Default account</h2>
      {accountErr ? <Message kind="notice">Could not read accounts: {accountErr}</Message> : null}
      <div style={S.row}>
        <SelectInput
          label="Default account (stored only; nothing is written to it)"
          value={accountId}
          options={[{ value: "", label: "None" }, ...(accounts ?? (s.defaultAccountId ? [{ id: s.defaultAccountId, name: s.defaultAccountId, currency: "" }] : [])).map((a) => ({ value: a.id, label: a.currency ? `${a.name} (${a.currency})` : a.name }))]}
          onChange={setAccountId}
          width={380}
        />
      </div>

      <Errors errors={errors} />
      {ok ? <Message kind="ok">{ok}</Message> : null}
      <div style={S.row}>
        <Btn primary type="submit" onClick={() => {}}>
          Save settings
        </Btn>
      </div>
    </form>
  );
}

