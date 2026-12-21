/** Everything the UI needs from the host, behind small interfaces so it can be faked. */
import type { EquityRepository, ISODate } from "equity-core";
import type { ActivitiesApi, HostAccount } from "./activities";
import { fetchRawPrices, resolveAll, type PriceDeps, type PriceMap, type RawSymbolData } from "./prices";
import { describeError } from "./viewModel";

export type AccountOption = HostAccount;

export interface Toasts {
  success(msg: string): void;
  error(msg: string): void;
  info(msg: string): void;
  warning(msg: string): void;
}

export interface Runtime {
  repo: EquityRepository;
  today(): ISODate;
  /** Set when boot could not read storage; the page shows it as an error state. */
  bootError: string | null;
  prices: PriceService;
  listAccounts(): Promise<AccountOption[]>;
  /** Host activities API (reads freely; writes only from owner clicks). */
  activities: ActivitiesApi;
  addonId: string;
  /** Relabels the sidebar item: "Equity (N)" while N > 0. */
  setAwaiting(n: number): void;
  log(msg: string): void;
  /** Wealthfolio's toasts, for the outcome of an action. Banners stay for what still needs the owner. */
  toast: Toasts;
  /** Shares per symbol held in an account, from Wealthfolio's holdings. Read-only. */
  holdings(accountId: string): Promise<{ symbol: string; quantity: number }[]>;
  /** Calls `fn` each time Wealthfolio finishes recalculating the portfolio (e.g. after an activity changes). */
  onPortfolioUpdated(fn: () => void): () => void;
  /** Opens a Wealthfolio route, e.g. `/accounts/<id>`. */
  navigate(route: string): Promise<void>;
  /**
   * The eye toggle, kept in the add-on's storage (Wealthfolio's own setting is not visible to add-ons). Read once
   * at enable, so the page opens already hidden: `get` is synchronous; `set` updates it, then saves.
   */
  hideValues: { get(): boolean; set(on: boolean): Promise<void> };
}

/** Holds the last raw price data so manual-price edits re-resolve without hitting the host again. */
export class PriceService {
  private raw: Record<string, RawSymbolData> = {};
  private snapshot: PriceMap = {};
  private listeners = new Set<(p: PriceMap) => void>();
  private disposed = false;

  constructor(private readonly deps: PriceDeps) {}

  get(): PriceMap {
    return this.snapshot;
  }

  async refresh(symbols: readonly string[], manualPrices: Record<string, number>, tickers: Readonly<Record<string, readonly string[]>> = {}): Promise<PriceMap> {
    const raw = await fetchRawPrices(this.deps, symbols, tickers);
    if (this.disposed) return this.snapshot;
    // A failed lookup keeps the symbol's last quotes until a later refresh (after Wealthfolio's update) reads them.
    for (const [s, r] of Object.entries(raw)) if (r.lookupFailed && !r.quotes.length && this.raw[s]?.quotes.length) raw[s] = this.raw[s]!;
    this.raw = raw;
    return this.publish(manualPrices);
  }

  /** Re-applies manual prices to the last fetched data. */
  reresolve(manualPrices: Record<string, number>): PriceMap {
    return this.publish(manualPrices);
  }

  private publish(manualPrices: Record<string, number>): PriceMap {
    this.snapshot = resolveAll(this.raw, manualPrices);
    for (const l of this.listeners) l(this.snapshot);
    return this.snapshot;
  }

  subscribe(fn: (p: PriceMap) => void): () => void {
    this.listeners.add(fn);
    return () => void this.listeners.delete(fn);
  }

  dispose(): void {
    this.disposed = true;
    this.listeners.clear();
  }
}

/** Symbols referenced by stored awards and offerings, plus any with a manual price. */
export async function collectSymbols(repo: EquityRepository): Promise<{ symbols: string[]; manual: Record<string, number>; tickers: Record<string, string[]> }> {
  const [awards, offerings, settings] = await Promise.all([repo.listAwards(), repo.listOfferings(), repo.getSettings()]);
  const set = new Set<string>();
  for (const a of awards) set.add(a.symbol);
  for (const o of offerings) set.add(o.symbol);
  for (const k of Object.keys(settings.manualPrices)) set.add(k);
  return { symbols: [...set], manual: settings.manualPrices, tickers: settings.tickers ?? {} };
}

/** Re-reads stored symbols and refreshes quotes. Never throws. */
export async function refreshPricesFromRepo(repo: EquityRepository, prices: PriceService, log: (m: string) => void): Promise<void> {
  try {
    const { symbols, manual, tickers } = await collectSymbols(repo);
    await prices.refresh(symbols, manual, tickers);
  } catch (e) {
    log(`price refresh failed: ${describeError(e)}`);
  }
}
