import { useEffect, useState } from "react";
import { Button, Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, Tabs, TabsContent, TabsList, TabsTrigger } from "@wealthfolio/ui";
import { DEFAULT_WITHHOLDING_LABELS, isIsoDate, withholdingTotalPct, type RoundingRule, type Settings, type StockSplit, type TaxRules, type WithholdingBucket } from "equity-core";
import { describeError, parseNumber, parseWithholding, withholdingBuckets, withholdingText, type WithholdingText } from "../viewModel";
import { normSymbol } from "../prices";
import { writableAccounts } from "../activities";
import { fmtDate, validCurrency } from "../format";
import { splitLabel } from "../lotsView";
import type { AccountOption, Runtime } from "../runtime";
import { DataPanel, type TaxSnapshotFn } from "./DataPanel";
import { ErrorList, Field, Notice, SelectField, SwitchField, submitOnEnter } from "./parts";
import type { Actions } from "./types";

interface ManualRow {
  symbol: string;
  price: string;
  currency: string;
}

const LABEL_BUCKETS: readonly WithholdingBucket[] = ["incomeTax", "regionalTax", "social"];

const NO_ACCOUNT = "__none";

/** The total of the bucket fields as typed, or a dash while one isn't a number. */
export function electionText(t: WithholdingText): string {
  const n = [t.incomeTaxPct, t.regionalTaxPct, t.socialPct].map(parseNumber);
  return n.some((x) => x == null) ? "-" : `${withholdingTotalPct({ incomeTaxPct: n[0]!, regionalTaxPct: n[1]!, socialPct: n[2]! })}%`;
}

export function SettingsDialog(p: { open: boolean; onClose: () => void; settings: Settings; actions: Actions; runtime: Runtime; symbols: readonly string[]; onApplySplit: (split: StockSplit) => void; taxSnapshot: TaxSnapshotFn }) {
  return (
    <Dialog open={p.open} onOpenChange={(o) => !o && p.onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-3xl">{p.open ? <SettingsBody {...p} /> : null}</DialogContent>
    </Dialog>
  );
}

function SettingsBody({ settings: s, actions, runtime, onClose, onApplySplit, symbols, taxSnapshot }: { settings: Settings; actions: Actions; runtime: Runtime; onClose: () => void; symbols: readonly string[]; onApplySplit: (split: StockSplit) => void; taxSnapshot: TaxSnapshotFn }) {
  const [tab, setTab] = useState("general");
  const [leave, setLeave] = useState(s.leaveDate ?? "");
  const [withholding, setWithholding] = useState<WithholdingText>(() => withholdingText(s.withholding));
  const [taxRules, setTaxRules] = useState<TaxRules>(s.taxRules);
  const [labels, setLabels] = useState<Record<WithholdingBucket, string>>(() => ({ incomeTax: "", regionalTax: "", social: "", ...s.withholdingLabels }));
  const buckets = withholdingBuckets({ taxRules, withholdingLabels: labels });
  const [rounding, setRounding] = useState<RoundingRule>(s.roundingRule);
  const [taxMethod, setTaxMethod] = useState<Settings["rsuTaxMethod"]>(s.rsuTaxMethod ?? "withhold");
  const [manual, setManual] = useState<ManualRow[]>(Object.entries(s.manualPrices).map(([symbol, price]) => ({ symbol, price: String(price), currency: s.manualCurrencies[symbol] ?? "" })));
  const [lookback, setLookback] = useState(s.esppLookback);
  const [refund, setRefund] = useState(s.esppRefundOnLeave);
  const [accountId, setAccountId] = useState(s.defaultAccountId ?? NO_ACCOUNT);
  const [tickerText, setTickerText] = useState<Record<string, string>>(() => Object.fromEntries(symbols.map((sym) => [sym, (s.tickers?.[sym] ?? []).join(", ")])));
  const [rsuWindow, setRsuWindow] = useState(String(s.linkWindowRsuDays));
  const [esppWindow, setEsppWindow] = useState(String(s.linkWindowEsppDays));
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
    const wh = parseWithholding(withholding, buckets, false);
    errs.push(...wh.errors);
    const manualPrices: Record<string, number> = {};
    const manualCurrencies: Record<string, string> = {};
    for (const r of manual) {
      if (!r.symbol.trim() && !r.price.trim()) continue;
      const price = parseNumber(r.price);
      const currency = r.currency.trim() ? validCurrency(r.currency) : null;
      if (!r.symbol.trim() || price == null || price < 0) errs.push(`Manual price for "${r.symbol || "(blank)"}" needs a symbol and a price of zero or more.`);
      else if (r.currency.trim() && !currency) errs.push(`Manual price for ${normSymbol(r.symbol)}: currency must be a three-letter code such as USD or EUR.`);
      else {
        manualPrices[normSymbol(r.symbol)] = price;
        if (currency) manualCurrencies[normSymbol(r.symbol)] = currency;
      }
    }
    const withholdingLabels = Object.fromEntries(LABEL_BUCKETS.filter((b) => labels[b].trim()).map((b) => [b, labels[b].trim()]));
    const rw = parseNumber(rsuWindow);
    const ew = parseNumber(esppWindow);
    for (const [label, n] of [["RSU", rw], ["ESPP", ew]] as const) if (n == null || n < 0 || n > 60 || !Number.isInteger(n)) errs.push(`${label} match window must be a whole number of days from 0 to 60.`);
    const tickers: Record<string, string[]> = {};
    const owner = new Map<string, string>();
    for (const sym of symbols) {
      const list = [...new Set((tickerText[sym] ?? "").split(/[\s,;]+/).map(normSymbol).filter(Boolean))];
      // Only the symbol itself is the default; don't store it alone.
      if (list.length === 0 || (list.length === 1 && list[0] === sym)) continue;
      for (const t of list) {
        const other = owner.get(t) ?? (t !== sym && symbols.includes(t) ? t : undefined);
        if (other && other !== sym) errs.push(`Ticker ${t} can't belong to both ${other} and ${sym}.`);
        owner.set(t, sym);
      }
      tickers[sym] = list;
    }
    setErrors(errs);
    if (errs.length) return;
    const next: Settings = {
      ...s,
      leaveDate: leave || null,
      taxRules,
      withholding: wh.value!,
      withholdingLabels,
      roundingRule: rounding,
      rsuTaxMethod: taxMethod,
      manualPrices,
      manualCurrencies,
      defaultAccountId: accountId === NO_ACCOUNT ? null : accountId,
      esppLookback: lookback,
      esppRefundOnLeave: refund,
      tickers,
      linkWindowRsuDays: rw!,
      linkWindowEsppDays: ew!,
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

  const usable = accounts ? writableAccounts(accounts) : [];
  const stored = accounts?.find((a) => a.id === s.defaultAccountId);
  const storedUnusable = s.defaultAccountId != null && accounts != null && !usable.some((a) => a.id === s.defaultAccountId);
  const accountOptions = [
    { value: NO_ACCOUNT, label: "None" },
    ...usable.map((a) => ({ value: a.id, label: `${a.name} (${a.currency})` })),
    // Keep an unusable stored choice visible so saving doesn't silently drop it.
    ...(storedUnusable || (!accounts && s.defaultAccountId) ? [{ value: s.defaultAccountId!, label: stored ? `${stored.name} (not usable)` : s.defaultAccountId! }] : []),
  ];

  return (
    <div role="form"
      className="space-y-4" onKeyDown={submitOnEnter(() => void save())}>
      <DialogHeader>
        <DialogTitle>Settings</DialogTitle>
        <DialogDescription>Assumptions for estimates, your equity account, and your data. Nothing here changes Wealthfolio.</DialogDescription>
      </DialogHeader>

      <Tabs value={tab} onValueChange={(v) => setTab(String(v))}>
        <TabsList>
          <TabsTrigger value="general">General</TabsTrigger>
          <TabsTrigger value="data">Data</TabsTrigger>
        </TabsList>

        <TabsContent value="general" className="space-y-5 pt-4">
          <div className="space-y-5">
            <section className="space-y-3" aria-labelledby="set-account">
              <h3 id="set-account" className="text-sm font-semibold">
                Equity account
              </h3>
              {accountErr ? <Notice kind="warning">Could not read accounts: {accountErr}</Notice> : null}
              {storedUnusable ? (
                <Notice kind="warning">
                  {stored ? `${stored.name} is ${stored.trackingMode === "TRANSACTIONS" ? "archived or inactive" : "not in transactions mode"}` : "The saved account no longer exists"}, so nothing can be logged to it. Pick another account.
                </Notice>
              ) : null}
              <SelectField
                label="Account your vested and ESPP shares arrive in"
                value={accountId}
                options={accountOptions}
                onChange={setAccountId}
                hint="Only active accounts in transactions mode are listed. Shares are written there only when you click Log in the review list on the Overview tab."
              />
              {symbols.length ? (
                <div className="space-y-2">
                  {symbols.map((sym) => (
                    <Field
                      key={sym}
                      label={`${sym}: ticker in Wealthfolio`}
                      value={tickerText[sym] ?? ""}
                      onChange={(v) => setTickerText({ ...tickerText, [sym]: v })}
                      placeholder={sym}
                      hint="Only if Wealthfolio uses another ticker, e.g. with an exchange suffix or after a rename. Several: current first, then earlier ones. Log and Sell write the first."
                    />
                  ))}
                </div>
              ) : null}
            </section>

            <section className="space-y-3" aria-labelledby="set-manual">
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

          <section className="border-t pt-5 space-y-3" aria-labelledby="set-rules">
            <h3 id="set-rules" className="text-sm font-semibold">
              Tax rules
            </h3>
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
              {LABEL_BUCKETS.map((b, i) => (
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

          <section className="border-t pt-5 space-y-3" aria-labelledby="set-withhold">
            <h3 id="set-withhold" className="text-sm font-semibold">
              RSU withholding
            </h3>
            <div className="grid gap-3 sm:grid-cols-3">
              {buckets.map((b) => (
                <Field key={b.key} label={`${b.name} (%)`} type="number" value={withholding[b.key]} onChange={(v) => setWithholding({ ...withholding, [b.key]: v })} hint={b.hint} />
              ))}
            </div>
            <p className="text-muted-foreground text-xs">
              Election: {electionText(withholding)} of each vest. Global default; each award can override any of these. A vest keeps the split it was recorded with.
            </p>
            <div className="grid gap-3 sm:grid-cols-2">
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
              <SelectField
                label="How your employer pays the tax"
                value={taxMethod}
                options={[
                  { value: "withhold", label: "Withholds shares" },
                  { value: "sell-to-cover", label: "Sells shares to cover" },
                ]}
                onChange={setTaxMethod}
                hint="Used when you record a vest. Sell to cover: all shares are delivered and some are sold for the tax."
              />
            </div>
          </section>

          <section className="border-t pt-5 space-y-3" aria-labelledby="set-espp">
            <h3 id="set-espp" className="text-sm font-semibold">
              ESPP defaults
            </h3>
            <SwitchField label="Lookback by default for new offerings" checked={lookback} onChange={setLookback} />
            <SwitchField label="Refund contributions on leave" checked={refund} onChange={setRefund} />
          </section>

          <section className="border-t pt-5 space-y-3" aria-labelledby="set-leave">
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
                      onClick={() => {
                        setBusy(true);
                        actions
                          .undoSplit(sp)
                          .catch((e) => setErrors([describeError(e)]))
                          .finally(() => setBusy(false));
                      }}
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
          <DataPanel runtime={runtime} actions={actions} taxSnapshot={taxSnapshot} />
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
