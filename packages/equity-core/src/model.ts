/**
 * Domain model (scope doc section 4/5). Conventions:
 *  - dates are ISO `YYYY-MM-DD` strings;
 *  - every `...Pct` field is a percent number (22 means 22%), never a fraction;
 *  - money/price are plain numbers; ALL rounding goes through roundTo/roundMoney/roundPrice below.
 */
import type { ISODate } from "./dates.js";
export type { ISODate } from "./dates.js";

// ---------------------------------------------------------------- rounding
/** Half away from zero, tolerant of binary float noise (1.005 -> 1.01). Never returns -0. */
export function roundTo(n: number, dp: number): number {
  if (!Number.isFinite(n)) return n;
  const f = 10 ** dp;
  const r = Math.floor(Math.abs(n) * f + 0.5 + 1e-9) / f;
  return n < 0 && r !== 0 ? -r : r === 0 ? 0 : r;
}
export const MONEY_DP = 2;
export const PRICE_DP = 4;
export const roundMoney = (n: number): number => roundTo(n, MONEY_DP);
export const roundPrice = (n: number): number => roundTo(n, PRICE_DP);
/** Share quantities from arithmetic (scaling, differences) keep 6 decimals, dropping float noise. */
export const QTY_DP = 6;
export const roundQty = (n: number): number => roundTo(n, QTY_DP);

export type RoundingRule = "nearest" | "floor" | "ceil";

/** Rounds a share quantity to a whole number per rule ("nearest" is half-up). */
export function roundShares(x: number, rule: RoundingRule): number {
  switch (rule) {
    case "floor":
      return Math.floor(x + 1e-9);
    case "ceil":
      return Math.ceil(x - 1e-9);
    case "nearest":
      return Math.floor(x + 0.5 + 1e-9);
  }
}

// ---------------------------------------------------------------- config

/**
 * RSU tax withheld at vest, as percents of the vest value, by bucket: income tax (US federal), regional
 * income tax (US state) and social contributions (US Social Security, Medicare and the like). Their sum is
 * the withholding election. Settings.withholdingLabels names the buckets for display.
 */
export interface WithholdingSplit {
  incomeTaxPct: number;
  regionalTaxPct: number;
  socialPct: number;
}

/** The withholding election: the sum of the buckets. */
export const withholdingTotalPct = (w: WithholdingSplit): number => roundTo(w.incomeTaxPct + w.regionalTaxPct + w.socialPct, 6);

/** The split in effect: each bucket the override sets, else the plan's. */
export const effectiveWithholding = (plan: WithholdingSplit, override?: Partial<WithholdingSplit>): WithholdingSplit => ({
  incomeTaxPct: override?.incomeTaxPct ?? plan.incomeTaxPct,
  regionalTaxPct: override?.regionalTaxPct ?? plan.regionalTaxPct,
  socialPct: override?.socialPct ?? plan.socialPct,
});

/** Withholding buckets, as named in Settings.withholdingLabels. */
export type WithholdingBucket = "incomeTax" | "regionalTax" | "social";

/** The buckets in display order, each with its percent field in WithholdingSplit. */
export const WITHHOLDING_BUCKETS: readonly { bucket: WithholdingBucket; key: keyof WithholdingSplit }[] = [
  { bucket: "incomeTax", key: "incomeTaxPct" },
  { bucket: "regionalTax", key: "regionalTaxPct" },
  { bucket: "social", key: "socialPct" },
];

/**
 * Which country's equity tax rules the addon applies. "us": ESPP qualifying dispositions, long-term dates
 * (more than a year) and possible wash sales (30 days). "none": none of them; ESPP sales split into the
 * purchase discount (income) and the rest (gain).
 */
export type TaxRules = "us" | "none";

/** Default names of the withholding buckets for each set of tax rules. */
export const DEFAULT_WITHHOLDING_LABELS: Record<TaxRules, Record<WithholdingBucket, string>> = {
  us: { incomeTax: "Federal", regionalTax: "State", social: "Other" },
  none: { incomeTax: "Income tax", regionalTax: "Regional", social: "Social" },
};

/** A bucket's name: the one set in Settings, else the default for the tax rules. */
export const withholdingLabel = (s: Pick<Settings, "taxRules" | "withholdingLabels">, b: WithholdingBucket): string =>
  s.withholdingLabels[b]?.trim() || DEFAULT_WITHHOLDING_LABELS[s.taxRules][b];

/**
 * One person's equity from one employer: the account its shares arrive in, its symbol, and its RSU withholding and ESPP defaults. Awards and offerings name it in `planId`.
 */
export interface EquityPlan {
  id: string;
  name: string;
  /** The employer's stock, as tracked here: what a new award or offering starts with. Blank: not set. */
  symbol: string;
  /** null: not chosen yet. */
  accountId: string | null;
  withholding: WithholdingSplit;
  /** Rounding of withheld shares. */
  roundingRule: RoundingRule;
  /**
   * How the employer pays RSU tax: keeps shares back ("withhold") or delivers every share and sells
   * some ("sell-to-cover"). Applied when a vest is recorded; each vest keeps the method it was recorded with.
   */
  rsuTaxMethod: "withhold" | "sell-to-cover";
  esppLookback: boolean; // default for new offerings
}

/** Id of the first plan, which always exists. Records in it carry no `planId`. */
export const DEFAULT_PLAN_ID = "default";

export interface Settings {
  /** Never empty; the first (`DEFAULT_PLAN_ID`) holds every record that names no other. */
  plans: EquityPlan[];
  /** Expected vests and purchases after this date are left out of every forecast, for all plans. */
  leaveDate: ISODate | null;
  /** Tax rules applied to sales and holding periods. */
  taxRules: TaxRules;
  /** Names for the withholding buckets; a blank or missing one uses the default for `taxRules`. */
  withholdingLabels: Partial<Record<WithholdingBucket, string>>;
  /** Stock splits applied to the addon's records (or undone), oldest first. */
  splits: StockSplit[];
  manualPrices: Record<string, number>; // by symbol
  /** Currency (ISO 4217) of a symbol's manual price; a held symbol uses its Wealthfolio holding's currency. */
  manualCurrencies: Record<string, string>; // by symbol
  /** Days around a vest date to look for the Wealthfolio transfer in or buy that recorded it. */
  linkWindowRsuDays: number;
  /** Same for ESPP purchases, whose deposits often arrive days later. */
  linkWindowEsppDays: number;
  /**
   * Per symbol, a held-shares difference the owner has seen ("<addon>|<wealthfolio>"); hidden from
   * review until either number changes. Accounts other than the first plan's use "<account id>:<symbol>".
   */
  reconcileAck: Record<string, string>;
}

export const DEFAULT_SETTINGS: Settings = {
  plans: [
    {
      id: DEFAULT_PLAN_ID,
      name: "Default Plan",
      symbol: "",
      accountId: null,
      withholding: { incomeTaxPct: 22, regionalTaxPct: 0, socialPct: 0 },
      roundingRule: "nearest",
      rsuTaxMethod: "withhold",
      esppLookback: true,
    },
  ],
  leaveDate: null,
  taxRules: "us",
  withholdingLabels: {},
  splits: [],
  manualPrices: {},
  manualCurrencies: {},
  linkWindowRsuDays: 3,
  linkWindowEsppDays: 10,
  reconcileAck: {},
};

/** A stock split: `ratio` new shares per old share (2 for 2-for-1, 0.5 for 1-for-2), effective on `date`. */
export interface StockSplit {
  symbol: string;
  date: ISODate;
  ratio: number;
  /** Unvested vests and expected purchases on or after the date were scaled too. */
  future?: boolean;
  /** Undone by the owner: not applied, and not applied again automatically. */
  undone?: true;
  /** The records were already in post-split shares: only Wealthfolio activities are scaled. */
  recordOnly?: true;
  /** The Wealthfolio SPLIT activity it came from; absent when recorded in the addon. */
  activityId?: string;
}

// ---------------------------------------------------------------- RSU
export type VestStatus = "forecast" | "awaiting-confirmation" | "confirmed" | "skipped";

export interface VestEvent {
  id: string;
  vestDate: ISODate;
  shares: number;
  status: VestStatus;
  estFmv: number;
  estSharesWithheld: number;
  estNetShares: number;
  actualShares?: number;
  actualFmv?: number;
  actualSharesWithheld?: number;
  /**
   * Sell to cover: all `actualShares` were delivered and the withheld shares were then sold for the tax
   * (instead of being kept back). The lot is the full shares; the sale is derived (`coverSales`). `price`
   * defaults to the vest FMV; `activityId` is the Wealthfolio SELL that recorded it, once linked.
   */
  sellToCover?: { price?: number; activityId?: string };
  /**
   * The withholding split recorded with the vest (set when it is confirmed). Absent on forecast vests and on
   * vests recorded before 0.6.0: those use the award's split in effect.
   */
  withholding?: WithholdingSplit;
  activityIds: string[];
  /** "Not yet" snooze: while `snoozedUntil > today` an awaiting vest is not prompted for. */
  snoozedUntil?: ISODate;
  /**
   * The owner chose not to track these shares in Wealthfolio (e.g. they went to an account Wealthfolio
   * does not follow), or to leave a skipped item skipped: never prompted to link, log or mark received.
   */
  notTracked?: true;
}

/** An award's name for display: its award number, else its id. */
export const awardLabel = (a: Pick<Award, "id" | "awardNumber">): string => a.awardNumber?.trim() || a.id;

export interface Award {
  id: string;
  /** Settings.plans entry; absent for the first plan. */
  planId?: string;
  /** Optional human-facing award number shown as "Award ID"; the UI falls back to `id`. */
  awardNumber?: string;
  symbol: string;
  grantDate: ISODate;
  totalShares: number;
  notes: string;
  /** Info only: what the vest FMV is based on (e.g. "closing price on vest date"). Not used in any calculation. */
  fmvBasis?: string;
  /** Per-award override of its plan's withholding; a bucket left out uses the plan's. */
  withholding?: Partial<WithholdingSplit>;
  vests: VestEvent[];
}

// ---------------------------------------------------------------- ESPP
export interface EsppPurchase {
  id: string;
  purchaseDate: ISODate;
  purchaseFmv: number;
  price: number; // per share paid
  shares: number;
  totalPaid: number;
  qualifyingDate: ISODate;
  status: VestStatus;
  /** Wealthfolio activities recording these shares (logged by the addon or linked). */
  activityIds?: string[];
  /**
   * The owner chose not to track these shares in Wealthfolio (e.g. they went to an account Wealthfolio
   * does not follow), or to leave a skipped item skipped: never prompted to link, log or mark received.
   */
  notTracked?: true;
}

export interface EsppOffering {
  id: string;
  /** Settings.plans entry; absent for the first plan. */
  planId?: string;
  symbol: string;
  offeringDate: ISODate;
  offeringFmv: number;
  discountPct: number;
  lookback: boolean;
  purchases: EsppPurchase[];
}

// ---------------------------------------------------------------- sales
export interface SaleEvent {
  id: string;
  sourceType: "rsu" | "espp";
  /** VestEvent.id for rsu, EsppPurchase.id for espp. */
  sourceId: string;
  sellDate: ISODate;
  shares: number;
  sellPrice: number;
  /** The Wealthfolio SELL or TRANSFER_OUT this came from. Absent for records entered by hand. */
  activityId?: string;
  /**
   * "moved": the shares left the equity account without a sale (a transfer out). No proceeds, so no
   * realized gain; they no longer count as owned here. Absent: a sale.
   */
  kind?: "moved";
  /** Hand-entered records: a short note, e.g. where the shares went. */
  note?: string;
  /**
   * Shares that were sold or moved before Wealthfolio tracked the account. No sale price is known, so
   * they reduce held shares but are left out of realized gain. `sellDate` is the lot's acquisition date.
   */
  beforeTracking?: true;
  /** Derived from a sell-to-cover vest (never stored): the withheld shares sold for the tax. */
  cover?: true;
}

// ---------------------------------------------------------------- tax interface (section 5)
export type TaxEventType = "rsu-vest" | "rsu-sale" | "espp-sale-qualifying" | "espp-sale-disqualifying";
export interface TaxEvent {
  type: TaxEventType;
  date: ISODate;
  ordinaryIncome: number;
  capitalGain: number;
  holdingPeriod: "short" | "long" | "none";
  withheld: number;
  /** RSU vest only: tax withheld by bucket (vest value x each bucket's percent). */
  withheldSplit?: { incomeTax: number; regionalTax: number; social: number };
}
