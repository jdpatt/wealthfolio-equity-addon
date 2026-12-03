const money = new Intl.NumberFormat("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const price = new Intl.NumberFormat("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 4 });
const shares = new Intl.NumberFormat("en-US", { maximumFractionDigits: 4 });

export const fmtMoney = (n: number | null | undefined): string => (n == null || !Number.isFinite(n) ? "n/a" : money.format(n));
export const fmtPrice = (n: number | null | undefined): string => (n == null || !Number.isFinite(n) ? "n/a" : price.format(n));
export const fmtShares = (n: number | null | undefined): string => (n == null || !Number.isFinite(n) ? "n/a" : shares.format(n));
export const fmtPct = (n: number): string => `${shares.format(n)}%`;
const usd = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", minimumFractionDigits: 2, maximumFractionDigits: 2 });
const usd0 = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

/** Dollar amount ("$1,234.50"); the addon's tax model is US, so values are shown in USD. */
export const fmtCurrency = (n: number | null | undefined): string => (n == null || !Number.isFinite(n) ? "n/a" : usd.format(n));
export const fmtCurrency0 = (n: number | null | undefined): string => (n == null || !Number.isFinite(n) ? "n/a" : usd0.format(n));

/** "2027-03-15" -> "Mar 15, 2027" (no time zone conversion). */
export function fmtDate(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  return m ? `${MONTHS[Number(m[2]) - 1]!.slice(0, 3)} ${Number(m[3])}, ${m[1]}` : iso;
}

/** "2027-03" -> "March 2027". */
export function fmtMonth(key: string): string {
  const m = /^(\d{4})-(\d{2})/.exec(key);
  return m ? `${MONTHS[Number(m[2]) - 1]} ${m[1]}` : key;
}
