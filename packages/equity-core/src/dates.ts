/** ISO `YYYY-MM-DD` date helpers (UTC, no time zones, no Date.now). */
export type ISODate = string;

const RE = /^(\d{4})-(\d{2})-(\d{2})$/;

export function isIsoDate(s: unknown): s is ISODate {
  if (typeof s !== "string") return false;
  const m = RE.exec(s);
  if (!m) return false;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const dt = new Date(Date.UTC(y, mo - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d;
}

function parse(s: ISODate): number {
  if (!isIsoDate(s)) throw new RangeError(`Invalid ISO date: ${String(s)}`);
  const m = RE.exec(s)!;
  return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
}

function fmt(ms: number): ISODate {
  return new Date(ms).toISOString().slice(0, 10);
}

/** Ascending order of strings: ISO dates compare correctly as strings, and so do ids and keys. */
export function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export const compareDates: (a: ISODate, b: ISODate) => number = compareStrings;

export function addDays(date: ISODate, n: number): ISODate {
  return fmt(parse(date) + n * 86_400_000);
}

const pad = (n: number) => String(n).padStart(2, "0");

/** Adds whole months, clamping to the end of a shorter month (Jan 31 + 1 = Feb 28/29). */
export function addMonths(date: ISODate, n: number): ISODate {
  parse(date);
  const total = Number(date.slice(0, 4)) * 12 + Number(date.slice(5, 7)) - 1 + n;
  const y = Math.floor(total / 12);
  const m = ((total % 12) + 12) % 12;
  const last = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  return `${String(y).padStart(4, "0")}-${pad(m + 1)}-${pad(Math.min(Number(date.slice(8, 10)), last))}`;
}

/** Adds whole years; Feb 29 clamps to Feb 28 in non-leap target years. */
export const addYears = (date: ISODate, n: number): ISODate => addMonths(date, 12 * n);

/**
 * True when `end` is strictly more than `years` whole years after `start` (IRS "more than" tests).
 * A Feb 29 start uses addYears' clamp, so its anniversary in a non-leap year is Feb 28.
 */
export function isMoreThanYearsAfter(start: ISODate, end: ISODate, years: number): boolean {
  return end > addYears(start, years);
}

/** Whole days from a to b (negative if b is before a). */
export function daysBetween(a: ISODate, b: ISODate): number {
  return Math.round((parse(b) - parse(a)) / 86_400_000);
}

export function yearOf(date: ISODate): number {
  parse(date);
  return Number(date.slice(0, 4));
}
