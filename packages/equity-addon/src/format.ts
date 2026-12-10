/**
 * Display formatting: numbers, money, dates and months in the host's formatting locale, and amounts in the
 * addon's display currency (the currency of the tracked symbols). App calls `setFormat` at the top of each
 * render, before any child formats a value, with the locale from Wealthfolio's formatting settings; until
 * then (and in tests) it is en-US and USD.
 */

interface Formatters {
  money: Intl.NumberFormat;
  price: Intl.NumberFormat;
  shares: Intl.NumberFormat;
  currency: Intl.NumberFormat;
  currency0: Intl.NumberFormat;
  date: Intl.DateTimeFormat;
  monthShort: Intl.DateTimeFormat;
  monthName: Intl.DateTimeFormat;
}

const DEFAULT_LOCALE = "en-US";
const DEFAULT_CURRENCY = "USD";

function build(locale: string, currency: string): Formatters {
  return {
    money: new Intl.NumberFormat(locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 }),
    price: new Intl.NumberFormat(locale, { minimumFractionDigits: 2, maximumFractionDigits: 4 }),
    shares: new Intl.NumberFormat(locale, { maximumFractionDigits: 4 }),
    currency: new Intl.NumberFormat(locale, { style: "currency", currency, minimumFractionDigits: 2, maximumFractionDigits: 2 }),
    currency0: new Intl.NumberFormat(locale, { style: "currency", currency, maximumFractionDigits: 0 }),
    // Dates are calendar days: format them in UTC so no time zone shifts the day.
    date: new Intl.DateTimeFormat(locale, { year: "numeric", month: "short", day: "numeric", timeZone: "UTC" }),
    monthShort: new Intl.DateTimeFormat(locale, { year: "2-digit", month: "short", timeZone: "UTC" }),
    monthName: new Intl.DateTimeFormat(locale, { month: "short", timeZone: "UTC" }),
  };
}

let current = { locale: DEFAULT_LOCALE, currency: DEFAULT_CURRENCY };
let f = build(DEFAULT_LOCALE, DEFAULT_CURRENCY);
let hidden = false;

/** What a hidden amount, price or share count shows, as in Wealthfolio. */
export const HIDDEN = "••••";

/**
 * Hides amounts, prices and share counts on screen (the eye toggle). App calls it next to `setFormat`, before any
 * child renders. Dialogs use `shown` instead, and form inputs are not formatted here.
 */
export function setHidden(on: boolean): void {
  hidden = on;
}

export const valuesHidden = (): boolean => hidden;

/** An ISO 4217 code Intl accepts, upper-cased; else null. */
export function validCurrency(code: string | null | undefined): string | null {
  const c = code?.trim().toUpperCase();
  if (!c || !/^[A-Z]{3}$/.test(c)) return null;
  try {
    new Intl.NumberFormat(DEFAULT_LOCALE, { style: "currency", currency: c });
    return c;
  } catch {
    return null;
  }
}

/** Sets the locale and display currency. An unusable locale or currency falls back to en-US or USD. */
export function setFormat(locale: string | null | undefined, currency: string | null | undefined): void {
  const cur = validCurrency(currency) ?? DEFAULT_CURRENCY;
  let loc = DEFAULT_LOCALE;
  try {
    loc = locale ? (Intl.NumberFormat.supportedLocalesOf(locale)[0] ?? DEFAULT_LOCALE) : DEFAULT_LOCALE;
  } catch {
    // Not a BCP 47 tag.
  }
  if (loc === current.locale && cur === current.currency) return;
  current = { locale: loc, currency: cur };
  f = build(loc, cur);
}

/** The display currency amounts are formatted in. */
export const displayCurrency = (): string => current.currency;

const ok = (n: number | null | undefined): n is number => n != null && Number.isFinite(n);

const rawMoney = (n: number | null | undefined): string => (ok(n) ? f.money.format(n) : "n/a");
const rawPrice = (n: number | null | undefined): string => (ok(n) ? f.price.format(n) : "n/a");
const rawShares = (n: number | null | undefined): string => (ok(n) ? f.shares.format(n) : "n/a");
const rawCurrency = (n: number | null | undefined): string => (ok(n) ? f.currency.format(n) : "n/a");
const rawCurrency0 = (n: number | null | undefined): string => (ok(n) ? f.currency0.format(n) : "n/a");
const maskable =
  (fmt: (n: number | null | undefined) => string) =>
  (n: number | null | undefined): string =>
    hidden ? HIDDEN : fmt(n);

export const fmtMoney = maskable(rawMoney);
export const fmtPrice = maskable(rawPrice);
export const fmtShares = maskable(rawShares);
/** A plain count (never hidden). */
export const fmtCount = (n: number): string => f.shares.format(n);
export const fmtPct = (n: number): string => `${f.shares.format(n)}%`;

/** Amount in the display currency ("$1,234.50", "1.234,50 €"). */
export const fmtCurrency = maskable(rawCurrency);
export const fmtCurrency0 = maskable(rawCurrency0);

/**
 * The same formatters, never hidden: for dialogs, where values are confirmed or edited and must be visible even
 * with the eye toggle on.
 */
export const shown = { fmtMoney: rawMoney, fmtPrice: rawPrice, fmtShares: rawShares, fmtCurrency: rawCurrency, fmtCurrency0: rawCurrency0 };

const RE = /^(\d{4})-(\d{2})(?:-(\d{2}))?/;
const utc = (m: RegExpExecArray) => new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3] ?? 1)));

/** "2027-03-15" -> "Mar 15, 2027" in en-US, "15. März 2027" in de (no time zone conversion). */
export function fmtDate(iso: string): string {
  const m = RE.exec(iso);
  return m && m[3] ? f.date.format(utc(m)) : iso;
}

/** "2027-03" -> "Mar 27" in en-US, for chart axes. */
export function fmtMonthShort(key: string): string {
  const m = RE.exec(key);
  return m ? f.monthShort.format(utc(m)) : key;
}

/** "2027-03" or "2027-03-01" -> "Mar" in en-US, for timeline ticks. */
export function fmtMonthName(key: string): string {
  const m = RE.exec(key);
  return m ? f.monthName.format(utc(m)) : key;
}
