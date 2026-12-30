import { useEffect, useState } from "react";
import { Button, Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, Tabs, TabsContent, TabsList, TabsTrigger } from "@wealthfolio/ui";
import { DEFAULT_WITHHOLDING_LABELS, WITHHOLDING_BUCKETS, type EquityPlan, type RoundingRule, type Settings, type StockSplit, type TaxRules, type WithholdingBucket } from "equity-core";
import { describeError, formToSettings, newPlanRow, planTag, planToRow, withholdingBuckets, type ManualPriceRow, type PlanRow } from "../viewModel";
import { writableAccounts } from "../activities";
import { fmtDate } from "../format";
import { splitLabel } from "../lotsView";
import type { AccountOption, Runtime } from "../runtime";
import { DataPanel, type TaxSnapshotFn } from "./DataPanel";
import { ErrorList, Field, Notice, SelectField, SwitchField, submitOnEnter, FormFooter, useSave } from "./parts";
import type { Actions } from "./types";

const NO_ACCOUNT = "__none";
const ROUNDING_OPTIONS: { value: RoundingRule; label: string }[] = [
  { value: "nearest", label: "Nearest whole share" },
  { value: "floor", label: "Round down" },
  { value: "ceil", label: "Round up" },
];
const TAX_METHOD_OPTIONS: { value: EquityPlan["rsuTaxMethod"]; label: string }[] = [
  { value: "withhold", label: "Withholds shares" },
  { value: "sell-to-cover", label: "Sells shares to cover" },
];

export function SettingsDialog(p: { open: boolean; onClose: () => void; settings: Settings; actions: Actions; runtime: Runtime; planSymbols: Readonly<Record<string, readonly string[]>>; onApplySplit: (split: StockSplit) => void; taxSnapshot: TaxSnapshotFn }) {
  return (
    <Dialog open={p.open} onOpenChange={(o) => !o && p.onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-3xl">{p.open ? <SettingsBody {...p} /> : null}</DialogContent>
    </Dialog>
  );
}

function SettingsBody({ settings: s, actions, runtime, onClose, onApplySplit, planSymbols, taxSnapshot }: { settings: Settings; actions: Actions; runtime: Runtime; onClose: () => void; planSymbols: Readonly<Record<string, readonly string[]>>; onApplySplit: (split: StockSplit) => void; taxSnapshot: TaxSnapshotFn }) {
  const [tab, setTab] = useState("general");
  const [leave, setLeave] = useState(s.leaveDate ?? "");
  const [taxRules, setTaxRules] = useState<TaxRules>(s.taxRules);
  const [labels, setLabels] = useState<Record<WithholdingBucket, string>>(() => ({ incomeTax: "", regionalTax: "", social: "", ...s.withholdingLabels }));
  const buckets = withholdingBuckets({ taxRules, withholdingLabels: labels });
  const [manual, setManual] = useState<ManualPriceRow[]>(Object.entries(s.manualPrices).map(([symbol, price]) => ({ symbol, price: String(price), currency: s.manualCurrencies[symbol] ?? "" })));
  const [plans, setPlans] = useState<PlanRow[]>(() => s.plans.map(planToRow));
  const setPlan = (i: number, x: Partial<PlanRow>) => setPlans(plans.map((p, j) => (j === i ? { ...p, ...x } : p)));
  const [rsuWindow, setRsuWindow] = useState(String(s.linkWindowRsuDays));
  const [esppWindow, setEsppWindow] = useState(String(s.linkWindowEsppDays));
  const [accounts, setAccounts] = useState<AccountOption[] | null>(null);
  const [accountErr, setAccountErr] = useState<string | null>(null);
  const { errors, setErrors, busy, run } = useSave();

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
    const r = formToSettings(
      { leave, taxRules, labels, manual, plans, rsuWindow, esppWindow },
      s,
    );
    setErrors(r.errors);
    const next = r.value;
    if (!next) return;
    await run(async () => {
      await actions.saveSettings(next);
      onClose();
    });
  };

  const usable = accounts ? writableAccounts(accounts) : [];
  /** `current`: the stored choice, kept visible when it is not usable so saving doesn't silently drop it. */
  const accountOptions = (current: string | null) => [
    { value: NO_ACCOUNT, label: "None" },
    ...usable.map((a) => ({ value: a.id, label: `${a.name} (${a.currency})` })),
    ...(current != null && !usable.some((a) => a.id === current) ? [{ value: current, label: accounts?.some((a) => a.id === current) ? `${accounts.find((a) => a.id === current)!.name} (not usable)` : current }] : []),
  ];
  const accountWarning = (id: string | null): string | null => {
    if (id == null || !accounts || usable.some((a) => a.id === id)) return null;
    const a = accounts.find((x) => x.id === id);
    const why = a ? `${a.name} is ${a.trackingMode === "TRANSACTIONS" ? "archived or inactive" : "not in transactions mode"}` : "The saved account no longer exists";
    return `${why}, so nothing can be logged to it. Pick another account.`;
  };

  return (
    <div role="form"
      className="space-y-4" onKeyDown={submitOnEnter(() => void save())}>
      <DialogHeader>
        <DialogTitle>Settings</DialogTitle>
        <DialogDescription>Assumptions for estimates, your plans, and your data. Nothing here changes Wealthfolio.</DialogDescription>
      </DialogHeader>

      <Tabs value={tab} onValueChange={(v) => setTab(String(v))}>
        <TabsList>
          <TabsTrigger value="general">General</TabsTrigger>
          <TabsTrigger value="data">Data</TabsTrigger>
        </TabsList>

        <TabsContent value="general" className="space-y-5 pt-4">
          <div className="space-y-5">
            <section className="space-y-3" aria-labelledby="set-plans">
              <div>
                <h3 id="set-plans" className="text-sm font-semibold">
                  Plans
                </h3>
                <p className="text-muted-foreground text-xs">
                  Where vested and ESPP shares arrive, and what new awards, vests and offerings start from. Add a plan for a second person or employer, then choose it on its awards and ESPP offerings. Only active accounts in transactions mode are listed; shares are written there only when
                  you click Log in the review list on the Overview tab.
                </p>
              </div>
              {accountErr ? <Notice kind="warning">Could not read accounts: {accountErr}</Notice> : null}
              {plans.map((p, i) => {
                const own = planSymbols[p.id] ?? [];
                const warning = accountWarning(p.accountId);
                return (
                  <div key={p.id} role="group" aria-label={p.name || planTag(i)} className="space-y-3 rounded-lg border p-3">
                    <div className="grid gap-3 sm:grid-cols-3">
                      <Field label="Name" value={p.name} onChange={(v) => setPlan(i, { name: v })} />
                      <Field label="Symbol" value={p.symbol} onChange={(v) => setPlan(i, { symbol: v })} placeholder={own[0] ?? "ACME"} hint="The employer's stock. New awards and ESPP offerings start with it." />
                      <SelectField
                        label="Account"
                        value={p.accountId ?? NO_ACCOUNT}
                        options={accountOptions(s.plans.find((x) => x.id === p.id)?.accountId ?? null)}
                        onChange={(v) => setPlan(i, { accountId: v === NO_ACCOUNT ? null : v })}
                      />
                    </div>
                    {warning ? <Notice kind="warning">{warning}</Notice> : null}
                    <h4 className="text-sm font-medium">RSU withholding</h4>
                    <div className="grid gap-3 sm:grid-cols-3">
                      {buckets.map((b) => (
                        <Field key={b.key} label={`${b.name} (%)`} type="number" value={p.withholding[b.key]} onChange={(v) => setPlan(i, { withholding: { ...p.withholding, [b.key]: v } })} hint={b.hint} />
                      ))}
                    </div>
                    <div className="grid gap-3 sm:grid-cols-2">
                      <SelectField label="Rounding of withheld shares" value={p.rounding} options={ROUNDING_OPTIONS} onChange={(v) => setPlan(i, { rounding: v })} />
                      <SelectField
                        label="How the employer pays the tax"
                        value={p.taxMethod}
                        options={TAX_METHOD_OPTIONS}
                        onChange={(v) => setPlan(i, { taxMethod: v })}
                        hint="Used when you record a vest. Sell to cover: all shares are delivered and some are sold for the tax."
                      />
                    </div>
                    <h4 className="text-sm font-medium">ESPP defaults</h4>
                    <SwitchField label="Lookback by default for new offerings" checked={p.lookback} onChange={(v) => setPlan(i, { lookback: v })} />
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-muted-foreground text-xs">
                        {i > 0 && own.length ? "In use: to remove it, move its awards and offerings to another plan first." : ""}
                      </span>
                      <div className="flex gap-2">
                        {i > 0 ? (
                          <Button type="button" variant="outline" size="sm" className="border-destructive/50 text-destructive hover:bg-destructive-subtle hover:text-destructive-subtle-foreground" disabled={own.length > 0} onClick={() => setPlans(plans.filter((_, j) => j !== i))} aria-label={`Remove plan ${i + 1}`}>
                            Remove
                          </Button>
                        ) : null}
                      </div>
                    </div>
                  </div>
                );
              })}
              <Button type="button" variant="outline" size="sm" onClick={() => setPlans([...plans, newPlanRow(plans)])}>
                Add plan
              </Button>
            </section>

            <section className="border-t pt-5 space-y-3" aria-labelledby="set-rules">
              <h3 id="set-rules" className="text-sm font-semibold">
                Household tax rules
              </h3>
              <p className="text-muted-foreground text-xs">Apply to every plan. The bucket names label the withholding percentages in each plan.</p>
              <SelectField
                label="Equity tax rules"
                value={taxRules}
                options={[
                  { value: "us", label: "United States" },
                  { value: "none", label: "Other (no country rules)" },
                ]}
                onChange={(v) => setTaxRules(v as TaxRules)}
                hint="United States: ESPP qualifying dates, long-term dates and possible wash sales. Other: none of these; an ESPP sale's income is its purchase discount."
              />
              <div className="grid gap-3 sm:grid-cols-3">
                {WITHHOLDING_BUCKETS.map(({ bucket: b }, i) => (
                  <Field
                    key={b}
                    label={`Withholding bucket ${i + 1} name`}
                    value={labels[b]}
                    onChange={(v) => setLabels({ ...labels, [b]: v })}
                    placeholder={DEFAULT_WITHHOLDING_LABELS[taxRules][b]}
                    hint={i === 0 ? "Blank uses the name shown" : undefined}
                  />
                ))}
              </div>
            </section>

            <section className="border-t pt-5 space-y-3" aria-labelledby="set-exclude">
              <h3 id="set-exclude" className="text-sm font-semibold">
                Exclude after
              </h3>
              <div className="flex items-end gap-2">
                <Field className="flex-1" label="Exclude vests and purchases after" type="date" value={leave} onChange={setLeave} hint="For example, the day you plan to leave. Applies to every plan and forecast; events on the date are included." />
                <Button type="button" variant="outline" onClick={() => setLeave("")} disabled={!leave}>
                  Clear
                </Button>
              </div>
            </section>

            <section className="border-t pt-5 space-y-3" aria-labelledby="set-manual">
              <div>
                <h3 id="set-manual" className="text-sm font-semibold">
                  Manual prices
                </h3>
                <p className="text-muted-foreground text-xs">Used only when no market quote exists for the symbol. A quoted symbol uses its Wealthfolio holding's currency.</p>
              </div>
              {manual.map((r, i) => (
                <div key={i} className="grid items-end gap-3 sm:grid-cols-4">
                  <Field label={`Manual price ${i + 1} symbol`} value={r.symbol} onChange={(v) => setManual(manual.map((m, j) => (j === i ? { ...m, symbol: v } : m)))} />
                  <Field label={`Manual price ${i + 1} value`} type="number" value={r.price} onChange={(v) => setManual(manual.map((m, j) => (j === i ? { ...m, price: v } : m)))} />
                  <Field label={`Manual price ${i + 1} currency`} value={r.currency} onChange={(v) => setManual(manual.map((m, j) => (j === i ? { ...m, currency: v } : m)))} placeholder="USD" />
                  <Button type="button" variant="ghost" onClick={() => setManual(manual.filter((_, j) => j !== i))} aria-label={`Remove manual price ${i + 1}`}>
                    Remove
                  </Button>
                </div>
              ))}
              <Button type="button" variant="outline" size="sm" onClick={() => setManual([...manual, { symbol: "", price: "", currency: "" }])}>
                Add manual price
              </Button>
            </section>

            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Match RSU deposits within (days)" type="number" value={rsuWindow} onChange={setRsuWindow} hint="Days either side of the vest date to look for its deposit" />
              <Field label="Match ESPP deposits within (days)" type="number" value={esppWindow} onChange={setEsppWindow} hint="Days either side of the purchase date" />
            </div>
          </div>

          {(s.splits ?? []).length ? (
            <section className="border-t pt-5 space-y-2" aria-labelledby="set-splits">
              <h3 id="set-splits" className="text-sm font-semibold">
                Stock splits
              </h3>
              <ul className="space-y-1 text-sm">
                {s.splits.map((sp) => (
                  <li key={`${sp.symbol}|${sp.date}`} className="flex items-center justify-between gap-3">
                    <span className="tabular-nums">
                      {sp.symbol} {splitLabel(sp.ratio)} on {fmtDate(sp.date)}
                      {sp.undone ? " (undone)" : sp.recordOnly ? " (records were already post-split)" : sp.future ? " (unvested restated too)" : ""}
                    </span>
                    {sp.undone ? (
                      <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => onApplySplit(sp)}>
                        Apply again...
                      </Button>
                    ) : (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={busy}
                      onClick={() => void run(() => actions.undoSplit(sp))}
                    >
                      Undo
                    </Button>
                    )}
                  </li>
                ))}
              </ul>
              <p className="text-muted-foreground text-xs">
                Splits found in Wealthfolio are applied, or only noted when your records already match its post-split holding. Undo restates the records back and stops that; Apply again lets you choose whether unvested vests are
                restated. Record a split Wealthfolio doesn't have from the ⋮ menu.
              </p>
            </section>
          ) : null}
        </TabsContent>

        <TabsContent value="data" className="pt-4">
          {/* The fields here still hold the settings from before an import: saving them would undo it. */}
          <DataPanel onImported={onClose} runtime={runtime} actions={actions} taxSnapshot={taxSnapshot} />
        </TabsContent>
      </Tabs>

      {tab !== "data" ? (
        <>
          <ErrorList errors={errors} />
          <FormFooter busy={busy} onCancel={onClose} onSave={() => void save()} saveLabel="Save settings" />
        </>
      ) : null}
    </div>
  );
}
