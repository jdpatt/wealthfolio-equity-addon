import type { Award, EsppOffering, ISODate, Settings } from "equity-core";
import type { PriceMap } from "../prices";
import type { Runtime } from "../runtime";
import type { PricingCtx } from "../viewModel";

export interface Data {
  awards: Award[];
  offerings: EsppOffering[];
  settings: Settings;
}

/** Mutations. Each rejects with the underlying error; callers show it with describeError(). */
export interface Actions {
  saveAward(a: Award): Promise<void>;
  deleteAward(id: string): Promise<void>;
  saveOffering(o: EsppOffering): Promise<void>;
  deleteOffering(id: string): Promise<void>;
  saveSettings(s: Settings): Promise<void>;
  /** Replaces one vest inside an award (confirm, snooze, skip). */
  replaceVest(awardId: string, vestId: string, next: Award["vests"][number]): Promise<void>;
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
  prices: PriceMap;
  pricing: PricingCtx;
  today: ISODate;
  actions: Actions;
  runtime: Runtime;
  open: Openers;
}
