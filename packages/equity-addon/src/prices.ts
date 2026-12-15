/**
 * Price adapter: symbol -> held instrument id -> quote history -> equity-core Quote[].
 * Holdings are searched across all accounts (case-insensitive symbol match); the instrument id is the
 * asset id for quotes.getHistory (Phase 0 P4: newest first, `timestamp` is an ISO datetime).
 * The last asset seen per symbol is stored (`eq:assets`), so quotes are still read when the symbol is
 * no longer held or holdings cannot be read (during a recalculation). Quotes themselves are not stored.
 * Pricing math stays in equity-core (resolveCurrentPrice / fmvForDate).
 */
import { resolveCurrentPrice, sortQuotes, type AssetRefs, type PriceResolution, type Quote } from "equity-core";

export interface AccountLite {
  id: string;
}
export interface HoldingLite {
  instrument?: { id: string; symbol: string; name?: string | null } | null;
  /** Currency of the holding's quotes. */
  localCurrency?: string | null;
}
export interface HostQuote {
  timestamp: string;
  close: number;
}

export interface PriceDeps {
  accounts: { getAll(): Promise<AccountLite[]> };
  portfolio: { getHoldings(accountId: string): Promise<HoldingLite[]> };
  quotes: { getHistory(assetId: string): Promise<HostQuote[]> };
  assetRefs: { get(): Promise<AssetRefs>; save(r: AssetRefs): Promise<void> };
  log?: (msg: string) => void;
}

export const NO_QUOTE_NOTICE = "Hold at least one share so a quote exists, or enter a manual price.";

/**
 * live: quotes of a held symbol (or of its stored asset while holdings cannot be read).
 * notHeld: the symbol is cleanly not held; quotes, if any, come from its stored asset.
 * missing: no quotes.
 */
export type RawStatus = "live" | "notHeld" | "missing";

/** What the host told us, before the manual price is considered. */
export interface RawSymbolData {
  symbol: string;
  assetId: string | null;
  /** Empty when status is "missing". */
  quotes: Quote[];
  status: RawStatus;
  /** A holdings/quotes call threw (e.g. recalculation pending), as opposed to "not held". */
  lookupFailed: boolean;
  /** Currency of the quotes, from the Wealthfolio holding; null when unknown. */
  currency: string | null;
  /** Instrument name from the Wealthfolio holding; null when unknown. */
  name?: string | null;
}

export type PriceSource = "quote" | "manual" | "none";

export interface SymbolPrice {
  symbol: string;
  quotes: Quote[];
  source: PriceSource;
  current: PriceResolution;
  notice: string | null;
  assetId: string | null;
  /** Currency of the quotes; null for a manual price or no price (Settings.manualCurrencies covers those). */
  currency: string | null;
  /** Instrument name from the Wealthfolio holding; null when unknown. */
  name: string | null;
}

export const normSymbol = (s: string): string => s.trim().toUpperCase();

/** Maps host quotes to equity-core quotes. Malformed rows are dropped by equity-core's sortQuotes. */
export function mapHostQuotes(rows: readonly HostQuote[]): Quote[] {
  const mapped: Quote[] = [];
  for (const r of rows) {
    if (r && typeof r.timestamp === "string") mapped.push({ date: r.timestamp.slice(0, 10), close: Number(r.close) });
  }
  return sortQuotes(mapped);
}

/** Scans every account's holdings once; returns instrument ids and quote currencies by upper-cased symbol. */
export async function findInstrumentIds(
  deps: Pick<PriceDeps, "accounts" | "portfolio" | "log">,
  symbols: readonly string[],
): Promise<{ ids: Map<string, string>; currencies: Map<string, string>; names: Map<string, string>; failed: boolean }> {
  const wanted = new Set(symbols.map(normSymbol));
  const ids = new Map<string, string>();
  const currencies = new Map<string, string>();
  const names = new Map<string, string>();
  let failed = false;
  let accounts: AccountLite[];
  try {
    accounts = await deps.accounts.getAll();
  } catch (e) {
    deps.log?.(`accounts.getAll failed: ${String(e)}`);
    return { ids, currencies, names, failed: true };
  }
  for (const a of accounts) {
    let holdings: HoldingLite[];
    try {
      holdings = await deps.portfolio.getHoldings(a.id);
    } catch (e) {
      failed = true; // can throw while a recalculation is pending
      deps.log?.(`portfolio.getHoldings(${a.id}) failed: ${String(e)}`);
      continue;
    }
    for (const h of holdings) {
      const inst = h.instrument;
      const sym = inst?.symbol ? normSymbol(inst.symbol) : "";
      if (inst && sym && wanted.has(sym) && !ids.has(sym)) {
        ids.set(sym, inst.id);
        if (h.localCurrency) currencies.set(sym, h.localCurrency.toUpperCase());
        if (inst.name?.trim()) names.set(sym, inst.name.trim());
      }
    }
  }
  return { ids, currencies, names, failed };
}

/** Fetches quotes for each symbol: by its holding, else by its stored asset. Stores newly seen assets. */
export async function fetchRawPrices(deps: PriceDeps, symbols: readonly string[], tickers: Readonly<Record<string, readonly string[]>> = {}): Promise<Record<string, RawSymbolData>> {
  const syms = [...new Set(symbols.map(normSymbol).filter(Boolean))];
  const out: Record<string, RawSymbolData> = {};
  if (!syms.length) return out;
  // A symbol is looked up by its Wealthfolio tickers (current first), then by itself.
  const lookFor = (s: string) => [...(Object.entries(tickers).find(([k]) => normSymbol(k) === s)?.[1] ?? []).map(normSymbol), s];
  const { ids: byTicker, currencies: currencyByTicker, names: nameByTicker, failed: holdingsFailed } = await findInstrumentIds(deps, syms.flatMap(lookFor));
  let stored: AssetRefs = {};
  try {
    stored = await deps.assetRefs.get();
  } catch (e) {
    deps.log?.(`stored assets unreadable: ${String(e)}`);
  }
  const refs: AssetRefs = { ...stored };

  for (const symbol of syms) {
    const hit = lookFor(symbol).find((t) => byTicker.has(t));
    if (hit) {
      const currency = currencyByTicker.get(hit);
      const name = nameByTicker.get(hit);
      refs[symbol] = { assetId: byTicker.get(hit)!, ...(currency ? { currency } : {}), ...(name ? { name } : {}) };
    }
    const ref = refs[symbol];
    let quotes: Quote[] = [];
    let historyFailed = false;
    if (ref) {
      try {
        quotes = mapHostQuotes(await deps.quotes.getHistory(ref.assetId));
      } catch (e) {
        historyFailed = true;
        deps.log?.(`quotes.getHistory(${symbol}) failed: ${String(e)}`);
      }
    }
    const status: RawStatus = !quotes.length ? "missing" : hit || holdingsFailed ? "live" : "notHeld";
    out[symbol] = {
      symbol,
      assetId: ref?.assetId ?? null,
      quotes,
      status,
      lookupFailed: historyFailed || (!hit && holdingsFailed),
      currency: ref?.currency ?? null,
      name: ref?.name ?? null,
    };
  }

  if (JSON.stringify(refs) !== JSON.stringify(stored)) {
    try {
      await deps.assetRefs.save(refs);
    } catch (e) {
      deps.log?.(`stored assets not saved: ${String(e)}`);
    }
  }
  return out;
}

/** Combines raw data with the manual per-symbol price into what the UI uses. */
export function resolveSymbolPrice(raw: RawSymbolData, manualPrice: number | null | undefined): SymbolPrice {
  const manual = manualPrice != null && Number.isFinite(manualPrice) && manualPrice >= 0 ? manualPrice : null;
  const base = { symbol: raw.symbol, assetId: raw.assetId, currency: raw.currency ?? null, name: raw.name ?? null };
  if (raw.status === "live") {
    return { ...base, quotes: raw.quotes, source: "quote", current: resolveCurrentPrice(raw.quotes, manual), notice: null };
  }
  if (manual !== null) {
    return {
      ...base,
      currency: null,
      quotes: [],
      source: "manual",
      current: resolveCurrentPrice([], manual),
      notice: `${raw.symbol}: no market quote, using your manual price. ${NO_QUOTE_NOTICE}`,
    };
  }
  if (raw.status === "notHeld") {
    const current = resolveCurrentPrice(raw.quotes, null);
    return {
      ...base,
      quotes: raw.quotes,
      source: "quote",
      current,
      notice: `${raw.symbol}: not held, using Wealthfolio quotes up to ${current.asOf ?? "?"}. ${NO_QUOTE_NOTICE}`,
    };
  }
  return {
    ...base,
    quotes: [],
    source: "none",
    current: { price: null, source: "none", asOf: null },
    notice: raw.lookupFailed ? `${raw.symbol}: Wealthfolio quotes could not be read. They are read again when Wealthfolio finishes updating.` : `${raw.symbol}: no quote found. ${NO_QUOTE_NOTICE}`,
  };
}

export type PriceMap = Record<string, SymbolPrice>;

export function resolveAll(raw: Record<string, RawSymbolData>, manualPrices: Record<string, number>): PriceMap {
  const manualUpper: Record<string, number> = {};
  for (const [k, v] of Object.entries(manualPrices)) manualUpper[normSymbol(k)] = v;
  const out: PriceMap = {};
  for (const [sym, r] of Object.entries(raw)) out[sym] = resolveSymbolPrice(r, manualUpper[sym]);
  return out;
}

/** Lookup helper tolerant of symbol case. */
export const priceFor = (prices: PriceMap, symbol: string): SymbolPrice | undefined => prices[normSymbol(symbol)];

/**
 * Wealthfolio's holding page for a symbol, whose chart shows its price history: only when the price comes from
 * Wealthfolio quotes for a known asset. A manual price or no price has no page.
 */
export function holdingRoute(sp: SymbolPrice | undefined): string | null {
  if (!sp?.assetId || sp.source !== "quote") return null;
  return `/holdings/${encodeURIComponent(sp.assetId)}`;
}

/** Manual price for a symbol (case-insensitive key match), or null. */
export function manualFor(manual: Record<string, number>, symbol: string): number | null {
  const s = normSymbol(symbol);
  for (const [k, v] of Object.entries(manual)) if (normSymbol(k) === s && Number.isFinite(v)) return v;
  return null;
}
