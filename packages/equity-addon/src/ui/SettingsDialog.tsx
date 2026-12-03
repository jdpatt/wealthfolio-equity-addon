import { useEffect, useState } from "react";
import { Button, Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, Tabs, TabsContent, TabsList, TabsTrigger } from "@wealthfolio/ui";
import { isIsoDate, type PriceMode, type RoundingRule, type Settings } from "equity-core";
import { describeError, parseNumber } from "../viewModel";
import { normSymbol } from "../prices";
import type { AccountOption, Runtime } from "../runtime";
import { DataPanel } from "./DataPanel";
import { ErrorList, Field, Notice, SelectField, SwitchField, submitOnEnter } from "./parts";
import type { Actions } from "./types";

interface ManualRow {
  symbol: string;
  price: string;
}

const NO_ACCOUNT = "__none";

export function SettingsDialog(p: { open: boolean; onClose: () => void; settings: Settings; actions: Actions; runtime: Runtime }) {
  return (
    <Dialog open={p.open} onOpenChange={(o) => !o && p.onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-3xl">{p.open ? <SettingsBody {...p} /> : null}</DialogContent>
    </Dialog>
  );
}

function SettingsBody({ settings: s, actions, runtime, onClose }: { settings: Settings; actions: Actions; runtime: Runtime; onClose: () => void }) {
  const [tab, setTab] = useState("general");
  const [leave, setLeave] = useState(s.leaveDate ?? "");
  const [election, setElection] = useState(String(s.withholdElectionPct));
  const [rounding, setRounding] = useState<RoundingRule>(s.roundingRule);
  const [mode, setMode] = useState<PriceMode>(s.priceMode);
  const [growth, setGrowth] = useState(String(s.priceGrowthPctPerYear));
  const [haircut, setHaircut] = useState(String(s.priceHaircutPct));
  const [manual, setManual] = useState<ManualRow[]>(Object.entries(s.manualPrices).map(([symbol, price]) => ({ symbol, price: String(price) })));
  const [lookback, setLookback] = useState(s.esppLookback);
  const [refund, setRefund] = useState(s.esppRefundOnLeave);
  const [accountId, setAccountId] = useState(s.defaultAccountId ?? NO_ACCOUNT);
  const [accounts, setAccounts] = useState<AccountOption[] | null>(null);
  const [accountErr, setAccountErr] = useState<string | null>(null);
  const [errors, setErrors] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);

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
    if (leave && !isIsoDate(leave)) errs.push("Leave date must be a valid date.");
    const el = parseNumber(election);
    if (el == null || el < 0 || el > 100) errs.push("Withholding election must be between 0 and 100.");
    const g = parseNumber(growth);
    if (g == null) errs.push("Annual growth must be a number.");
    const h = parseNumber(haircut);
    if (h == null || h < 0 || h > 100) errs.push("Haircut must be between 0 and 100.");
    const manualPrices: Record<string, number> = {};
    for (const r of manual) {
      if (!r.symbol.trim() && !r.price.trim()) continue;
      const price = parseNumber(r.price);
      if (!r.symbol.trim() || price == null || price < 0) errs.push(`Manual price for "${r.symbol || "(blank)"}" needs a symbol and a price of zero or more.`);
      else manualPrices[normSymbol(r.symbol)] = price;
    }
    setErrors(errs);
    if (errs.length) return;
    const next: Settings = {
      ...s,
      leaveDate: leave || null,
      withholdElectionPct: el!,
      roundingRule: rounding,
      priceMode: mode,
      priceGrowthPctPerYear: g!,
      priceHaircutPct: h!,
      manualPrices,
      defaultAccountId: accountId === NO_ACCOUNT ? null : accountId,
      esppLookback: lookback,
      esppRefundOnLeave: refund,
    };
    setBusy(true);
    try {
      await actions.saveSettings(next);
      onClose();
    } catch (e) {
      setErrors([describeError(e)]);
    } finally {
      setBusy(false);
    }
  };

  const accountOptions = [
    { value: NO_ACCOUNT, label: "None" },
    ...(accounts ?? (s.defaultAccountId ? [{ id: s.defaultAccountId, name: s.defaultAccountId, currency: "" }] : [])).map((a) => ({
      value: a.id,
      label: a.currency ? `${a.name} (${a.currency})` : a.name,
    })),
  ];

  return (
    <div role="form"
      className="space-y-4" onKeyDown={submitOnEnter(() => void save())}>
      <DialogHeader>
        <DialogTitle>Settings</DialogTitle>
        <DialogDescription>Assumptions for estimates, and your data. Nothing here changes Wealthfolio.</DialogDescription>
      </DialogHeader>

      <Tabs value={tab} onValueChange={(v) => setTab(String(v))}>
        <TabsList>
          <TabsTrigger value="general">General</TabsTrigger>
          <TabsTrigger value="data">Data</TabsTrigger>
        </TabsList>

        <TabsContent value="general" className="space-y-5 pt-4">
          <section className="space-y-3" aria-labelledby="set-leave">
            <h3 id="set-leave" className="text-sm font-semibold">
              Leave date
            </h3>
            <div className="flex items-end gap-2">
              <Field className="flex-1" label="Ignore vests and purchases after" type="date" value={leave} onChange={setLeave} hint="Applies to every forecast. Events on the leave date are included." />
              <Button type="button" variant="outline" onClick={() => setLeave("")} disabled={!leave}>
                Clear
              </Button>
            </div>
          </section>

          <section className="space-y-3" aria-labelledby="set-withhold">
            <h3 id="set-withhold" className="text-sm font-semibold">
              RSU withholding
            </h3>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Withholding election (%)" type="number" value={election} onChange={setElection} hint="Global default; each award can override it" />
              <SelectField
                label="Rounding of withheld shares"
                value={rounding}
                options={[
                  { value: "nearest", label: "Nearest whole share" },
                  { value: "floor", label: "Round down" },
                  { value: "ceil", label: "Round up" },
                ]}
                onChange={setRounding}
              />
            </div>
          </section>

          <section className="space-y-3" aria-labelledby="set-price">
            <h3 id="set-price" className="text-sm font-semibold">
              Future price assumption
            </h3>
            <div className="grid gap-3 sm:grid-cols-3">
              <SelectField
                label="Price mode"
                value={mode}
                options={[
                  { value: "flat", label: "Flat (current price)" },
                  { value: "growth", label: "Growth per year" },
                  { value: "haircut", label: "Haircut on current price" },
                ]}
                onChange={setMode}
              />
              <Field label="Annual growth (%)" type="number" value={growth} onChange={setGrowth} />
              <Field label="Haircut (%)" type="number" value={haircut} onChange={setHaircut} />
            </div>
          </section>

          <section className="space-y-3" aria-labelledby="set-manual">
            <div>
              <h3 id="set-manual" className="text-sm font-semibold">
                Manual prices
              </h3>
              <p className="text-muted-foreground text-xs">Used only when no market quote exists for the symbol.</p>
            </div>
            {manual.map((r, i) => (
              <div key={i} className="grid items-end gap-3 sm:grid-cols-3">
                <Field label={`Manual price ${i + 1} symbol`} value={r.symbol} onChange={(v) => setManual(manual.map((m, j) => (j === i ? { ...m, symbol: v } : m)))} />
                <Field label={`Manual price ${i + 1} value`} type="number" value={r.price} onChange={(v) => setManual(manual.map((m, j) => (j === i ? { ...m, price: v } : m)))} />
                <Button type="button" variant="ghost" onClick={() => setManual(manual.filter((_, j) => j !== i))} aria-label={`Remove manual price ${i + 1}`}>
                  Remove
                </Button>
              </div>
            ))}
            <Button type="button" variant="outline" size="sm" onClick={() => setManual([...manual, { symbol: "", price: "" }])}>
              Add manual price
            </Button>
          </section>

          <section className="space-y-3" aria-labelledby="set-espp">
            <h3 id="set-espp" className="text-sm font-semibold">
              ESPP defaults
            </h3>
            <SwitchField label="Lookback by default for new offerings" checked={lookback} onChange={setLookback} />
            <SwitchField label="Refund contributions on leave" checked={refund} onChange={setRefund} />
          </section>

          <section className="space-y-3" aria-labelledby="set-account">
            <h3 id="set-account" className="text-sm font-semibold">
              Default account
            </h3>
            {accountErr ? <Notice kind="warning">Could not read accounts: {accountErr}</Notice> : null}
            <SelectField label="Default account (stored only; nothing is written to it)" value={accountId} options={accountOptions} onChange={setAccountId} />
          </section>
        </TabsContent>

        <TabsContent value="data" className="pt-4">
          <DataPanel runtime={runtime} actions={actions} />
        </TabsContent>
      </Tabs>

      {tab !== "data" ? (
        <>
          <ErrorList errors={errors} />
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose} disabled={busy}>
              Cancel
            </Button>
            <Button type="button" onClick={() => { void save(); }} disabled={busy}>
              Save settings
            </Button>
          </DialogFooter>
        </>
      ) : null}
    </div>
  );
}
