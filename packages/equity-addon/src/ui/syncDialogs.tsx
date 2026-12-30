/**
 * The forms behind the review list and the lot menus: recording vests and purchases, splits, sales, picking
 * lots for a sale and linking deliveries. Each saves through the `onSave` it is given; `useSync` owns them.
 */
import { useState } from "react";
import { Button, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@wealthfolio/ui";
import {
  awardLabel,
  roundQty,
  checkAllocation,
  daysBetween,
  handSale,
  sellPlan,
  suggestAllocation,
  type AccountActivity,
  type ActivityPlanRow,
  type Allocation,
  type Award,
  type BeforeHistory,
  type EsppPurchase,
  type ISODate,
  type Lot,
  planOf,
  type SaleEvent,
  type StockSplit,
  type VestEvent,
} from "equity-core";
import { fmtDate, shown } from "../format";
import { LOT_LABEL, lotName, outWord, splitLabel, type DuePurchase, type LotsView } from "../lotsView";
import { paidPrice, parseNumber, recordPurchase, recordVest, vestRow, withholdingBuckets, withholdingFor, withholdingText, type PricingCtx, type WithholdingText } from "../viewModel";
import { describeActivity } from "./lotStatus";
import { ErrorList, Field, Notice, SelectField, SwitchField, submitOnEnter, FormFooter, useSave, ItemDialog } from "./parts";

/** What a link is made for: one lot, or every lot of a delivery. */
export interface LinkTarget {
  keys: string[];
  symbol: string;
  date: ISODate;
  shares: number;
  title: string;
  /** Activities already linked (not offered again). */
  exclude: readonly string[];
}

/** `total - part` as text, or "" while either is not a number. */
function sharesLeft(total: string, part: string): string {
  const t = parseNumber(total);
  const p = parseNumber(part);
  return t == null || p == null ? "" : String(roundQty(t - p));
}

export function RecordVestBody(p: { award: Award; vest: VestEvent; pricing: PricingCtx; onClose: () => void; onSave: (next: VestEvent) => Promise<void> }) {
  const { award, vest } = p;
  const row = vestRow(award, vest, p.pricing);
  const [shares, setShares] = useState(String(vest.shares));
  const [fmv, setFmv] = useState(row.fmv == null ? "" : String(row.fmv));
  const [withheld, setWithheld] = useState(String(row.withheld));
  // Withheld and deposited add up to the actual shares: the one typed last sets the other.
  const [deposited, setDeposited] = useState(sharesLeft(String(vest.shares), String(row.withheld)));
  const [typed, setTyped] = useState<"withheld" | "deposited">("withheld");
  const changeShares = (v: string) => {
    setShares(v);
    if (typed === "withheld") setDeposited(sharesLeft(v, withheld));
    else setWithheld(sharesLeft(v, deposited));
  };
  const changeWithheld = (v: string) => {
    setWithheld(v);
    setDeposited(sharesLeft(shares, v));
    setTyped("withheld");
  };
  const changeDeposited = (v: string) => {
    setDeposited(v);
    setWithheld(sharesLeft(shares, v));
    setTyped("deposited");
  };
  // The tax method comes from the award's plan; a vest recorded the other way is converted when saved here.
  const { rsuTaxMethod } = planOf(award, p.pricing.settings);
  const cover = rsuTaxMethod === "sell-to-cover";
  const converts = vest.status === "confirmed" && (vest.sellToCover != null) !== cover;
  const [coverPrice, setCoverPrice] = useState(vest.sellToCover?.price != null ? String(vest.sellToCover.price) : "");
  const [withholding, setWithholding] = useState<WithholdingText>(() => withholdingText(vest.withholding ?? withholdingFor(award, p.pricing.settings)));
  const { errors, setErrors, busy, run } = useSave();

  const save = async () => {
    const r = recordVest(vest, { shares, fmv, withheld, coverPrice, withholding }, p.pricing.settings, rsuTaxMethod);
    setErrors(r.errors);
    const confirmed = r.value;
    if (confirmed) await run(() => p.onSave(confirmed));
  };

  return (
    <div role="form" className="space-y-4" onKeyDown={submitOnEnter(() => void save())}>
      <DialogHeader>
        <DialogTitle>
          Record the {award.symbol} vest on {fmtDate(vest.vestDate)}
        </DialogTitle>
        <DialogDescription>
          Award ID {awardLabel(award)}. Forecast {shown.fmtShares(vest.shares)} shares, about {shown.fmtShares(row.withheld)} withheld for tax. Enter what your
          broker shows. This updates only the addon; adding the shares to Wealthfolio is the next step in the review list.
        </DialogDescription>
      </DialogHeader>
      {row.fmv == null ? <Notice kind="warning">No price is available for this date. Enter the FMV yourself.</Notice> : null}
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Actual shares" type="number" value={shares} onChange={changeShares} />
        <Field label="FMV per share" type="number" value={fmv} onChange={setFmv} hint={row.fmvSource === "history" ? "Close the trading day before the vest" : undefined} />
        <Field label={cover ? "Shares sold to cover" : "Shares withheld"} type="number" value={withheld} onChange={changeWithheld} />
        <Field label={cover ? "Shares kept" : "Shares deposited"} type="number" value={deposited} onChange={changeDeposited} hint={cover ? "Actual shares minus shares sold" : "Actual shares minus shares withheld"} />
      </div>
      <p className="text-muted-foreground text-xs">
        {cover
          ? "Sell to cover (Settings): all shares were delivered and the shares sold to cover were sold for the tax. Log adds the delivery and that sale."
          : "Shares withheld (Settings): the withheld shares were kept back for the tax. Log adds the net shares."}
      </p>
      {converts ? (
        <Notice kind="warning">This vest was recorded as {cover ? "shares withheld" : "sell to cover"}. Saving records it as {cover ? "sell to cover" : "shares withheld"}, as Settings says now.</Notice>
      ) : null}
      {cover ? <Field label="Sale price per share" type="number" value={coverPrice} onChange={setCoverPrice} placeholder={fmv} hint="Empty uses the FMV" /> : null}
      <fieldset className="space-y-2">
        <legend className="text-sm font-semibold">Tax withheld (% of the vest value)</legend>
        <div className="grid gap-3 sm:grid-cols-3">
          {withholdingBuckets(p.pricing.settings).map((b) => (
            <Field key={b.key} label={b.name} type="number" value={withholding[b.key]} onChange={(v) => setWithholding({ ...withholding, [b.key]: v })} hint={b.hint} />
          ))}
        </div>
        <p className="text-muted-foreground text-xs">From your settings; change them if your vest statement shows other rates. Kept with this vest.</p>
      </fieldset>
      <ErrorList errors={errors} />
      <FormFooter busy={busy} onCancel={p.onClose} onSave={() => void save()} saveLabel="Save actuals" />
    </div>
  );
}

/**
 * Lots acquired before the equity account's first activity: the owner says how many shares of each were
 * still in the account then (they make up the opening position); the rest were sold or moved before.
 */
export function BeforeHistoryBody(p: {
  b: BeforeHistory & { settled: boolean };
  /** Per lot: shares not marked as sold or moved before tracking (the saved answer, for editing). */
  startHeld: ReadonlyMap<string, number>;
  onClose: () => void;
  onSave: (h: Map<string, number>) => Promise<void>;
}) {
  const { b } = p;
  const [qty, setQty] = useState<Record<string, string>>(() => (b.settled ? Object.fromEntries(b.lots.map((l) => [l.key, String(p.startHeld.get(l.key) ?? 0)])) : {}));
  const { errors, setErrors, busy, run } = useSave();
  const total = b.lots.reduce((a, l) => a + (parseNumber(qty[l.key] ?? "") ?? 0), 0);

  const save = async () => {
    const m = new Map<string, number>();
    for (const l of b.lots) {
      const n = parseNumber(qty[l.key] ?? "");
      if (n == null && (qty[l.key] ?? "").trim()) return setErrors([`Shares for ${l.acquired} must be a number.`]);
      if (n) m.set(l.key, n);
    }
    setErrors([]);
    await run(() => p.onSave(m));
  };

  return (
    <div role="form" className="space-y-4" onKeyDown={submitOnEnter(() => void save())}>
      <DialogHeader>
        <DialogTitle>
          {b.symbol} vests and purchases from before {fmtDate(b.start)}
        </DialogTitle>
        <DialogDescription>
          {b.opening.length
            ? `Wealthfolio's history for this account starts with ${b.opening.map((o) => `${shown.fmtShares(o.quantity)} shares on ${fmtDate(o.date)}${o.comment ? ` ("${o.comment}")` : ""}`).join(" and ")}. Enter how many shares of each that included; leave the others empty. Everything else counts as sold or moved before then.`
            : "None of these were in the account when its history starts. Save to count them as sold or moved before then."}
        </DialogDescription>
      </DialogHeader>
      <div className="grid gap-3 sm:grid-cols-3">
        {b.lots.map((l) => (
          <Field
            key={l.key}
            label={`${LOT_LABEL[l.type].short} ${fmtDate(l.acquired)}`}
            type="number"
            value={qty[l.key] ?? ""}
            onChange={(v) => setQty({ ...qty, [l.key]: v })}
            hint={`${shown.fmtShares(l.shares)} received`}
          />
        ))}
      </div>
      <div className={`text-sm tabular-nums ${Math.abs(total - b.openingShares) < 1e-6 ? "text-success" : "text-muted-foreground"}`}>
        {shown.fmtShares(total)} of {shown.fmtShares(b.openingShares)} shares
      </div>
      <ErrorList errors={errors} />
      <FormFooter busy={busy} onCancel={p.onClose} onSave={() => void save()} saveLabel="Save" />
    </div>
  );
}

/** An expected ESPP purchase whose date passed: the owner enters what was actually bought. */
export function RecordPurchaseBody(p: { due: DuePurchase; onClose: () => void; onSave: (next: EsppPurchase) => Promise<void> }) {
  const { offering, purchase } = p.due;
  const [shares, setShares] = useState(String(purchase.shares || ""));
  const [fmv, setFmv] = useState(purchase.purchaseFmv > 0 ? String(purchase.purchaseFmv) : "");
  const [price, setPrice] = useState("");
  const { errors, setErrors, busy, run } = useSave();
  const computed = paidPrice(offering, parseNumber(fmv));

  const save = async () => {
    const r = recordPurchase(offering, purchase, { shares, fmv, price });
    setErrors(r.errors);
    const next = r.value;
    if (next) await run(() => p.onSave(next));
  };

  return (
    <div role="form" className="space-y-4" onKeyDown={submitOnEnter(() => void save())}>
      <DialogHeader>
        <DialogTitle>
          Record the {offering.symbol} ESPP purchase on {fmtDate(purchase.purchaseDate)}
        </DialogTitle>
        <DialogDescription>
          Offering {fmtDate(offering.offeringDate)}, {offering.discountPct}% discount{offering.lookback ? " with lookback" : ""}. Enter what your broker shows. This updates only the addon; adding the
          shares to Wealthfolio is the next step in the review list.
        </DialogDescription>
      </DialogHeader>
      <div className="grid gap-3 sm:grid-cols-3">
        <Field label="Shares bought" type="number" value={shares} onChange={setShares} />
        <Field label="Purchase FMV" type="number" value={fmv} onChange={setFmv} />
        <Field label="Price paid per share" type="number" value={price} onChange={setPrice} placeholder={computed == null ? "" : String(computed)} hint={computed == null ? undefined : `Empty uses ${shown.fmtPrice(computed)}`} />
      </div>
      <ErrorList errors={errors} />
      <FormFooter busy={busy} onCancel={p.onClose} onSave={() => void save()} saveLabel="Save purchase" />
    </div>
  );
}

/** Records a stock split: rewrites the addon's records from before it, after the owner confirms. */
export function SplitBody(p: { draft: StockSplit | null; symbols: readonly string[]; onClose: () => void; onSave: (split: StockSplit) => Promise<void> }) {
  const [symbol, setSymbol] = useState(p.draft?.symbol ?? p.symbols[0] ?? "");
  const [date, setDate] = useState(p.draft?.date ?? "");
  const [ratio, setRatio] = useState(p.draft ? String(p.draft.ratio) : "");
  const [future, setFuture] = useState(p.draft?.future ?? true);
  const { errors, setErrors, busy, run } = useSave();
  const r = parseNumber(ratio);

  const save = async () => {
    const errs: string[] = [];
    if (!symbol) errs.push("Choose a symbol.");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) errs.push("Enter the date the split took effect.");
    if (r == null || !(r > 0) || r === 1) errs.push("Ratio must be more than zero and not 1: new shares per old share, e.g. 2 for 2-for-1 or 0.25 for 1-for-4.");
    setErrors(errs);
    if (errs.length) return;
    await run(() => p.onSave({ symbol, date, ratio: r!, future }));
  };

  return (
    <div role="form" className="space-y-4" onKeyDown={submitOnEnter(() => void save())}>
      <DialogHeader>
        <DialogTitle>{p.draft ? `Apply the ${p.draft.symbol} stock split` : "Record a stock split"}</DialogTitle>
        <DialogDescription>
          {p.draft ? "" : "For a split Wealthfolio doesn't have; splits in the equity account are handled automatically when its holding shows how. "}Vests, purchases and sales before the date are restated in today's shares: shares x ratio, prices / ratio. Values
          and gains don't change. This changes only the addon; Wealthfolio applies its own split activity.
        </DialogDescription>
      </DialogHeader>
      <div className="grid gap-3 sm:grid-cols-3">
        <SelectField label="Symbol" value={symbol} options={p.symbols.map((s) => ({ value: s, label: s }))} onChange={setSymbol} />
        <Field label="Effective date" type="date" value={date} onChange={setDate} />
        <Field label="New shares per old share" type="number" value={ratio} onChange={setRatio} hint={r && r > 0 && r !== 1 ? splitLabel(r) : "2 for 2-for-1"} />
      </div>
      <SwitchField
        label="Also restate unvested vests and expected purchases on or after the date"
        checked={future}
        onChange={setFuture}
        hint="On if they were entered before the split. Off if you already updated them to the new share counts. Recorded vests and purchases after the date are never changed."
      />
      <ErrorList errors={errors} />
      <FormFooter busy={busy} onCancel={p.onClose} onSave={() => void save()} saveLabel="Apply split" />
    </div>
  );
}

/** Sells shares of one lot: writes a SELL with its lot note to the equity account, after the owner confirms. */
export function SellBody(p: { lot: Lot; held: number; price: number | null; today: ISODate; account: string; onClose: () => void; onSave: (row: ActivityPlanRow) => Promise<void> }) {
  const { lot } = p;
  const [date, setDate] = useState(p.today);
  const [shares, setShares] = useState(String(p.held));
  const [price, setPrice] = useState(p.price == null ? "" : String(p.price));
  const [fee, setFee] = useState("0");
  const [row, setRow] = useState<ActivityPlanRow | null>(null);
  const { errors, setErrors, busy, run } = useSave();

  const review = () => {
    const s = parseNumber(shares);
    const pr = parseNumber(price);
    const f = fee.trim() ? parseNumber(fee) : 0;
    if (s == null || pr == null || f == null) return setErrors(["Shares, price and fee must be numbers."]);
    const r = sellPlan(lot, p.held, { date, shares: s, price: pr, fee: f, nonce: Date.now().toString(36) });
    if (typeof r === "string") return setErrors([r]);
    setErrors([]);
    setRow(r);
  };
  const confirm = async () => {
    if (!row) return;
    await run(() => p.onSave(row));
  };

  if (row) {
    return (
      <div className="space-y-4">
        <DialogHeader>
          <DialogTitle>Sell in Wealthfolio?</DialogTitle>
          <DialogDescription>
            Adds a sale to {p.account}: {shown.fmtShares(row.quantity)} {row.symbol} on {fmtDate(row.date)} at {shown.fmtPrice(row.unitPrice)}
            {row.fee ? `, fee ${shown.fmtCurrency(row.fee)}` : ""}, proceeds {shown.fmtCurrency(row.amount ?? 0)}. This records the sale; it does not place an order. Your holdings
            and cash in Wealthfolio change. The comment carries the lot note {row.comment}.
          </DialogDescription>
        </DialogHeader>
        <ErrorList errors={errors} />
        <FormFooter busy={busy} onCancel={() => setRow(null)} onSave={() => void confirm()} saveLabel={busy ? "Writing..." : "Sell"} cancelLabel="Back" />
      </div>
    );
  }

  return (
    <div role="form" className="space-y-4" onKeyDown={submitOnEnter(review)}>
      <DialogHeader>
        <DialogTitle>
          Sell from the {fmtDate(lot.acquired)} {lotName(lot)}
        </DialogTitle>
        <DialogDescription>
          {shown.fmtShares(p.held)} {lot.symbol} held, cost {shown.fmtPrice(lot.cost)} per share. Sell all or part. You confirm before anything is written.
        </DialogDescription>
      </DialogHeader>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Date" type="date" value={date} onChange={setDate} />
        <Field label="Shares" type="number" value={shares} onChange={setShares} hint={`Up to ${shown.fmtShares(p.held)}`} />
        <Field label="Price per share" type="number" value={price} onChange={setPrice} hint={p.price == null ? undefined : `Current ${shown.fmtPrice(p.price)}`} />
        <Field label="Fee" type="number" value={fee} onChange={setFee} />
      </div>
      <ErrorList errors={errors} />
      <FormFooter onCancel={p.onClose} onSave={review} saveLabel="Review sale" />
    </div>
  );
}

/** A sale or move that Wealthfolio doesn't record, e.g. shares that went to an account it doesn't follow. */
export function HandSaleBody(p: { lot: Lot; held: number; today: ISODate; onClose: () => void; onSave: (sale: SaleEvent) => Promise<void> }) {
  const { lot } = p;
  const [moved, setMoved] = useState(false);
  const [date, setDate] = useState(p.today);
  const [shares, setShares] = useState(String(p.held));
  const [price, setPrice] = useState("");
  const [note, setNote] = useState("");
  const { errors, setErrors, busy, run } = useSave();

  const save = async () => {
    const s = parseNumber(shares);
    const pr = moved ? null : parseNumber(price);
    const errs: string[] = [];
    if (s == null) errs.push("Shares must be a number.");
    else if (s > p.held + 1e-9) errs.push(`Only ${shown.fmtShares(p.held)} shares of this lot are held.`);
    if (!moved && pr == null) errs.push("Enter the sale price per share.");
    const r = errs.length ? null : handSale(lot, { date, shares: s!, price: pr, note: note.trim() || undefined });
    if (typeof r === "string") errs.push(r);
    setErrors(errs);
    if (errs.length || !r || typeof r === "string") return;
    await run(() => p.onSave(r));
  };

  return (
    <div role="form" className="space-y-4" onKeyDown={submitOnEnter(() => void save())}>
      <DialogHeader>
        <DialogTitle>
          Record a {moved ? "move" : "sale"} of the {fmtDate(lot.acquired)} {lotName(lot)}
        </DialogTitle>
        <DialogDescription>
          For shares that left outside the equity account, so Wealthfolio has no activity for it. {shown.fmtShares(p.held)} {lot.symbol} held. This changes only the addon.
        </DialogDescription>
      </DialogHeader>
      <SwitchField label="Moved out, not sold" checked={moved} onChange={setMoved} hint="No proceeds and no gain or loss; the shares stop counting as owned here." />
      <div className="grid gap-3 sm:grid-cols-3">
        <Field label="Date" type="date" value={date} onChange={setDate} />
        <Field label="Shares" type="number" value={shares} onChange={setShares} />
        {moved ? null : <Field label="Sale price per share" type="number" value={price} onChange={setPrice} />}
      </div>
      <Field label="Note (optional)" value={note} onChange={setNote} placeholder="e.g. transferred to another broker" />
      <ErrorList errors={errors} />
      <FormFooter busy={busy} onCancel={p.onClose} onSave={() => void save()} saveLabel="Save" />
    </div>
  );
}

export function PickLotsBody({ sale, view, onClose, onSave }: { sale: AccountActivity; view: LotsView; onClose: () => void; onSave: (sale: AccountActivity, allocations: Allocation[], writeNote: boolean) => Promise<void> }) {
  const choices = view.lots.filter((l) => l.symbol === sale.symbol && l.acquired <= sale.date && (view.held.get(l.key) ?? 0) > 0);
  const [qty, setQty] = useState<Record<string, string>>(() => Object.fromEntries(suggestAllocation(sale, view.lots, view.held).map((a) => [a.lotKey, String(a.shares)])));
  const [writeNote, setWriteNote] = useState(false);
  const { errors, setErrors, busy, run } = useSave();

  const save = async () => {
    const allocations: Allocation[] = [];
    for (const l of choices) {
      const raw = qty[l.key]?.trim();
      if (!raw) continue;
      const n = parseNumber(raw);
      if (n == null) return setErrors([`Shares for ${l.acquired} must be a number.`]);
      if (n > 0) allocations.push({ lotKey: l.key, shares: n });
    }
    const err = checkAllocation(sale, allocations, view.lots, view.held);
    setErrors(err ? [err] : []);
    if (err) return;
    await run(() => onSave(sale, allocations, writeNote));
  };

  return (
    <div role="form" className="space-y-4" onKeyDown={submitOnEnter(() => void save())}>
      <DialogHeader>
        <DialogTitle>
          Pick lots for the {fmtDate(sale.date)} {outWord(sale.type === "TRANSFER_OUT")}
        </DialogTitle>
        <DialogDescription>
          {sale.type === "TRANSFER_OUT"
            ? `${shown.fmtShares(sale.quantity)} ${sale.symbol} moved out of the account. Enter the shares taken from each vest or purchase. They stop counting as owned here, with no gain or loss.`
            : `${shown.fmtShares(sale.quantity)} ${sale.symbol} sold at ${shown.fmtPrice(sale.unitPrice)}. Enter the shares taken from each vest or purchase, as chosen at your broker.`}
        </DialogDescription>
      </DialogHeader>
      {choices.length === 0 ? <Notice kind="warning">No held shares of {sale.symbol} were acquired on or before this sale.</Notice> : null}
      <div className="grid gap-3 sm:grid-cols-2">
        {choices.map((l) => (
          <Field
            key={l.key}
            label={`${LOT_LABEL[l.type].short} ${fmtDate(l.acquired)}`}
            type="number"
            value={qty[l.key] ?? ""}
            onChange={(v) => setQty({ ...qty, [l.key]: v })}
            hint={`${shown.fmtShares(view.held.get(l.key) ?? 0)} held · cost ${shown.fmtPrice(l.cost)}`}
          />
        ))}
      </div>
      <SwitchField label="Also add the lot note to the activity's comment in Wealthfolio" checked={writeNote} onChange={setWriteNote} hint="Changes only the comment of that activity. Off by default." />
      <ErrorList errors={errors} />
      <FormFooter busy={busy} saveDisabled={choices.length === 0} onCancel={onClose} onSave={() => void save()} saveLabel="Save mapping" />
    </div>
  );
}

interface LinkDialogProps {
  activities: readonly AccountActivity[];
  /** Every symbol the records use. */
  symbols: readonly string[];
  onClose: () => void;
  onLink: (t: LinkTarget, a: AccountActivity) => void;
}

/**
 * Links a lot or delivery to any transfer in or buy of its symbol, nearest date first, e.g. an "Opening
 * position" that holds several lots, or a deposit that arrived days later. Activities under a ticker no record
 * uses can be shown too, for a stock whose ticker changed.
 */
export function LinkDialog({ target, ...rest }: LinkDialogProps & { target: LinkTarget | null }) {
  return (
    <ItemDialog item={target} onClose={rest.onClose} wide>
      {(target) => <LinkBody target={target} {...rest} />}
    </ItemDialog>
  );
}

function LinkBody({ target, activities, symbols, onClose, onLink }: LinkDialogProps & { target: LinkTarget }) {
  const [all, setAll] = useState(false);
  const received = activities
    .filter((a) => a.symbol && (a.type === "TRANSFER_IN" || a.type === "BUY") && !target.exclude.includes(a.id))
    .sort((a, b) => Math.abs(daysBetween(target.date, a.date)) - Math.abs(daysBetween(target.date, b.date)));
  const same = received.filter((a) => a.symbol === target.symbol);
  const others = received.filter((a) => a.symbol !== target.symbol && !symbols.includes(a.symbol));
  const choices = all ? [...same, ...others] : same;
  return (
    <div className="space-y-4">
      <DialogHeader>
        <DialogTitle>Link the {target.title}</DialogTitle>
        <DialogDescription>
          {shown.fmtShares(target.shares)} {target.symbol} received. Pick the Wealthfolio activity that records these shares, nearest date first. One activity can cover
          several, such as an opening position. Nothing changes in Wealthfolio.
        </DialogDescription>
      </DialogHeader>
      {same.length === 0 ? <Notice kind="warning">No transfers in or buys of {target.symbol} in the equity account.</Notice> : null}
      <ul className="space-y-2">
        {choices.map((a) => (
          <li key={a.id} className="flex items-center justify-between gap-3 text-sm">
            <span className="tabular-nums">
              {a.symbol === target.symbol ? "" : `${a.symbol}: `}
              {describeActivity(a, true)}
            </span>
            <Button size="sm" variant="outline" onClick={() => onLink(target, a)}>
              Link
            </Button>
          </li>
        ))}
      </ul>
      {others.length && !all ? (
        <div className="space-y-1">
          <Button type="button" size="sm" variant="outline" onClick={() => setAll(true)}>
            Show other tickers
          </Button>
          <p className="text-muted-foreground text-xs">For a stock whose ticker changed. After you link one, everything under its old ticker counts as {target.symbol}.</p>
        </div>
      ) : null}
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onClose}>
          Cancel
        </Button>
      </DialogFooter>
    </div>
  );
}
