/**
 * Price adapter: symbol -> held instrument id -> quote history -> equity-core Quote[].
 * Holdings are searched across all accounts (case-insensitive symbol match); the instrument id is the
 * asset id for quotes.getHistory (Phase 0 P4: newest first, `timestamp` is an ISO datetime).
 * Pricing math stays in equity-core (resolveCurrentPrice / fmvForDate).
 */
import { resolveCurrentPrice, sortQuotes, type PriceCache, type PriceResolution, type Quote } from "equity-core";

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
  cache: { get(): Promise<PriceCache | null>; save(c: PriceCache): Promise<void> };
  now?: () => string;
  log?: (msg: string) => void;
}

export const NO_QUOTE_NOTICE = "Hold at least one share so a quote exists, or enter a manual price.";
const HISTORY_CACHE_CAP = 800;

export type RawStatus = "live" | "cache" | "missing";

/** What the host (or the cache) told us, before the manual price is considered. */
export interface RawSymbolData {
  symbol: string;
  assetId: string | null;
  /** Live or failure-fallback quotes; empty when status is "missing". */
  quotes: Quote[];
  status: RawStatus;
  /** A holdings/quotes call threw (e.g. recalculation pending), as opposed to "not held". */
  lookupFailed: boolean;
  cachedAt: string | null;
  /** Cached history kept as a last resort when the symbol is cleanly missing and no manual price exists. */
  cachedQuotes: Quote[];
  /** Currency of the quotes (live or cached), from the Wealthfolio holding; null when unknown. */
  currency: string | null;
  /** Instrument name from the Wealthfolio holding (live or cached); null when unknown. */
  name?: string | null;
}

export type PriceSource = "quote" | "cache" | "manual" | "none";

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

type CachedEntry = PriceCache["prices"][string] & { assetId?: string; history?: Quote[]; currency?: string; name?: string };

function cachedHistory(cache: PriceCache | null, symbol: string): { quotes: Quote[]; assetId: string | null; currency: string | null; name: string | null } | null {
  const e = cache?.prices?.[symbol] as CachedEntry | undefined;
  if (!e) return null;
  const quotes = Array.isArray(e.history) && e.history.length ? sortQuotes(e.history) : e.asOf ? sortQuotes([{ date: e.asOf, close: e.price }]) : [];
  return quotes.length ? { quotes, assetId: e.assetId ?? null, currency: typeof e.currency === "string" ? e.currency : null, name: typeof e.name === "string" ? e.name : null } : null;
}

/** Fetches raw data for each symbol, using live quotes where possible and the cache as fallback. */
export async function fetchRawPrices(deps: PriceDeps, symbols: readonly string[], tickers: Readonly<Record<string, readonly string[]>> = {}): Promise<Record<string, RawSymbolData>> {
  const syms = [...new Set(symbols.map(normSymbol).filter(Boolean))];
  const out: Record<string, RawSymbolData> = {};
  if (!syms.length) return out;
  // A symbol is looked up by its Wealthfolio tickers (current first), then by itself.
  const lookFor = (s: string) => [...(Object.entries(tickers).find(([k]) => normSymbol(k) === s)?.[1] ?? []).map(normSymbol), s];
  const { ids: byTicker, currencies: currencyByTicker, names: nameByTicker, failed: holdingsFailed } = await findInstrumentIds(deps, syms.flatMap(lookFor));
  const ids = new Map<string, string>();
  const currencies = new Map<string, string>();
  const names = new Map<string, string>();
  for (const s of syms) {
    const hit = lookFor(s).find((t) => byTicker.has(t));
    if (hit) ids.set(s, byTicker.get(hit)!);
    if (hit && currencyByTicker.has(hit)) currencies.set(s, currencyByTicker.get(hit)!);
    if (hit && nameByTicker.has(hit)) names.set(s, nameByTicker.get(hit)!);
  }
  let cache: PriceCache | null = null;
  try {
    cache = await deps.cache.get();
  } catch (e) {
    deps.log?.(`price cache unreadable: ${String(e)}`);
  }
  const cachedAt = cache?.fetchedAt ?? null;
  const fresh: Record<string, CachedEntry> = {};

  for (const symbol of syms) {
    const assetId = ids.get(symbol) ?? null;
    let quotes: Quote[] = [];
    let historyFailed = false;
    if (assetId) {
      try {
        quotes = mapHostQuotes(await deps.quotes.getHistory(assetId));
      } catch (e) {
        historyFailed = true;
        deps.log?.(`quotes.getHistory(${symbol}) failed: ${String(e)}`);
      }
    }
    if (quotes.length) {
      const currency = currencies.get(symbol) ?? null;
      const name = names.get(symbol) ?? null;
      out[symbol] = { symbol, assetId, quotes, status: "live", lookupFailed: false, cachedAt: null, cachedQuotes: [], currency, name };
      const last = quotes[quotes.length - 1]!;
      fresh[symbol] = { price: last.close, asOf: last.date, assetId: assetId!, history: quotes.slice(-HISTORY_CACHE_CAP), ...(currency ? { currency } : {}), ...(name ? { name } : {}) };
      continue;
    }
    const lookupFailed = historyFailed || (!assetId && holdingsFailed);
    const cached = cachedHistory(cache, symbol);
    // A failed lookup says nothing about whether the stock is held, so the cache is the best evidence.
    // A clean "not held / empty history" prefers the manual price (see resolveSymbolPrice).
    out[symbol] =
      cached && lookupFailed
        ? { symbol, assetId: assetId ?? cached.assetId, quotes: cached.quotes, status: "cache", lookupFailed, cachedAt, cachedQuotes: cached.quotes, currency: currencies.get(symbol) ?? cached.currency, name: names.get(symbol) ?? cached.name }
        : { symbol, assetId, quotes: [], status: "missing", lookupFailed, cachedAt, cachedQuotes: cached?.quotes ?? [], currency: currencies.get(symbol) ?? cached?.currency ?? null, name: names.get(symbol) ?? cached?.name ?? null };
  }

  if (Object.keys(fresh).length) {
    try {
      await deps.cache.save({
        fetchedAt: (deps.now ?? (() => new Date().toISOString()))(),
        prices: { ...(cache?.prices ?? {}), ...fresh },
      });
    } catch (e) {
      deps.log?.(`price cache not saved: ${String(e)}`); // disposable: must not break pricing
    }
  }
  return out;
}

const from = (at: string | null) => (at ? ` from ${at.slice(0, 10)}` : "");

/** Combines raw data with the manual per-symbol price into what the UI uses. */
export function resolveSymbolPrice(raw: RawSymbolData, manualPrice: number | null | undefined): SymbolPrice {
  const manual = manualPrice != null && Number.isFinite(manualPrice) && manualPrice >= 0 ? manualPrice : null;
  const base = { symbol: raw.symbol, assetId: raw.assetId, currency: raw.currency ?? null, name: raw.name ?? null };
  if (raw.status === "live") {
    return { ...base, quotes: raw.quotes, source: "quote", current: resolveCurrentPrice(raw.quotes, manual), notice: null };
  }
  if (raw.status === "cache") {
    return {
      ...base,
      quotes: raw.quotes,
      source: "cache",
      current: resolveCurrentPrice(raw.quotes, manual),
      notice: `${raw.symbol}: live quote lookup failed, using cached prices${from(raw.cachedAt)}.`,
    };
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
  if (raw.cachedQuotes.length) {
    return {
      ...base,
      quotes: raw.cachedQuotes,
      source: "cache",
      current: resolveCurrentPrice(raw.cachedQuotes, null),
      notice: `${raw.symbol}: no live quote, using cached prices${from(raw.cachedAt)}. ${NO_QUOTE_NOTICE}`,
    };
  }
  return {
    ...base,
    quotes: [],
    source: "none",
    current: { price: null, source: "none", asOf: null },
    notice: `${raw.symbol}: no quote found. ${NO_QUOTE_NOTICE}`,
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

/** One-shot convenience: fetch, then resolve against the manual prices. */
export async function loadPrices(deps: PriceDeps, symbols: readonly string[], manualPrices: Record<string, number>, tickers: Readonly<Record<string, readonly string[]>> = {}): Promise<PriceMap> {
  return resolveAll(await fetchRawPrices(deps, symbols, tickers), manualPrices);
}

/** Lookup helper tolerant of symbol case. */
export const priceFor = (prices: PriceMap, symbol: string): SymbolPrice | undefined => prices[normSymbol(symbol)];

/**
 * Wealthfolio's holding page for a symbol, whose chart shows its price history: only when the price comes from
 * Wealthfolio quotes (live or cached) for a known asset. A manual price or no price has no page.
 */
export function holdingRoute(sp: SymbolPrice | undefined): string | null {
  if (!sp?.assetId || (sp.source !== "quote" && sp.source !== "cache")) return null;
  return `/holdings/${encodeURIComponent(sp.assetId)}`;
}

/** Manual price for a symbol (case-insensitive key match), or null. */
export function manualFor(manual: Record<string, number>, symbol: string): number | null {
  const s = normSymbol(symbol);
  for (const [k, v] of Object.entries(manual)) if (normSymbol(k) === s && Number.isFinite(v)) return v;
  return null;
}
