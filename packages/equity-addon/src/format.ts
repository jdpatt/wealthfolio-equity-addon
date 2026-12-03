const money = new Intl.NumberFormat("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const price = new Intl.NumberFormat("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 4 });
const shares = new Intl.NumberFormat("en-US", { maximumFractionDigits: 4 });

export const fmtMoney = (n: number | null | undefined): string => (n == null || !Number.isFinite(n) ? "n/a" : money.format(n));
export const fmtPrice = (n: number | null | undefined): string => (n == null || !Number.isFinite(n) ? "n/a" : price.format(n));
export const fmtShares = (n: number | null | undefined): string => (n == null || !Number.isFinite(n) ? "n/a" : shares.format(n));
export const fmtPct = (n: number): string => `${shares.format(n)}%`;
