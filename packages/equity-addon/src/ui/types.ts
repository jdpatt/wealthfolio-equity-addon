import type { ActivityPlanRow, CoverLink, StockSplit, Link, Award, EsppOffering, ISODate, SaleEvent, Settings } from "equity-core";
import type { HostAccount, LogResult } from "../activities";
import type { PriceMap } from "../prices";
import type { Runtime } from "../runtime";
import type { PricingCtx } from "../viewModel";
import type { Sync } from "./sync";

export interface Data {
  awards: Award[];
  offerings: EsppOffering[];
  settings: Settings;
  /** Sales linked to lots (each from a Wealthfolio SELL). */
  sales: SaleEvent[];
}

/** Mutations. Each rejects with the underlying error; callers show it with describeError(). */
export interface Actions {
  /** `tickerWas`: the stock's old symbol, renamed in every record and setting. */
  saveAward(a: Award, tickerWas?: string): Promise<void>;
  deleteAward(id: string): Promise<void>;
  saveOffering(o: EsppOffering, tickerWas?: string): Promise<void>;
  deleteOffering(id: string): Promise<void>;
  saveSettings(s: Settings): Promise<void>;
  /** Replaces one vest inside an award (confirm, snooze, skip). */
  replaceVest(awardId: string, vestId: string, next: Award["vests"][number]): Promise<void>;
  replacePurchase(offeringId: string, purchaseId: string, next: EsppOffering["purchases"][number]): Promise<void>;
  /**
   * Addon-only lot bookkeeping in one save: add or remove links to Wealthfolio activities and upsert
   * sale records. Changes nothing in Wealthfolio.
   */
  applyLotChanges(c: { link?: readonly Link[]; unlink?: readonly Link[]; sales?: readonly SaleEvent[]; covers?: readonly CoverLink[] }): Promise<void>;
  /** Writes the plan to Wealthfolio (owner click, after a confirmation) and links what was written. */
  logToWealthfolio(account: HostAccount, plan: readonly ActivityPlanRow[]): Promise<LogResult[]>;
  /** Writes one SELL from a lot (owner click, after a confirmation) and maps it to that lot. Returns the activity id. */
  sellInWealthfolio(account: HostAccount, row: ActivityPlanRow): Promise<string>;
  /** Applies a stock split to the addon's records (only remembers it with `recordOnly`). Addon only. */
  applySplit(split: StockSplit): Promise<void>;
  /** Reverses an applied split and keeps it as undone. */
  undoSplit(split: StockSplit): Promise<void>;
  /** Reverses a split (unless undone or record-only) and drops it, e.g. when Wealthfolio's split was deleted. */
  forgetSplit(split: StockSplit): Promise<void>;
  /** Marks the vests/purchases behind lot keys as not tracked in Wealthfolio (or tracked again). Addon-only. */
  setNotTracked(keys: readonly string[], on: boolean): Promise<void>;
  removeSale(sale: SaleEvent): Promise<void>;
  unmapSale(activityId: string, sellDate: ISODate): Promise<void>;
  /** Re-reads everything from storage (after import or repair). */
  reload(): Promise<void>;
  refreshPrices(): Promise<void>;
}

/** Dialog openers owned by the page shell, so header buttons and row menus share one set of dialogs. */
export interface Openers {
  editAward(a: Award | null): void;
  deleteAward(a: Award): void;
  editOffering(o: EsppOffering | null): void;
  deleteOffering(o: EsppOffering): void;
}

export interface TabProps {
  data: Data;
  pricing: PricingCtx;
  open: Openers;
  /** Wealthfolio links, logging and sale mapping. */
  sync: Sync;
}

/** The Overview also charts price history and links to holdings. */
export interface OverviewProps extends TabProps {
  prices: PriceMap;
  today: ISODate;
  runtime: Runtime;
}
