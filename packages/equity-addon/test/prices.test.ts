import { describe, expect, it } from "vitest";
import { DEFAULT_SETTINGS, type AssetRefs } from "equity-core";
import {
  holdingRoute,
  fetchRawPrices,
  findInstrumentIds,
  mapHostQuotes,
  NO_QUOTE_NOTICE,
  resolveAll,
  resolveSymbolPrice,
  type HoldingLite,
  type HostQuote,
  type PriceDeps,
} from "../src/prices";
import { PriceService } from "../src/runtime";
import { fmvFor } from "../src/viewModel";

/** Fetch, then resolve against the manual prices (the two steps the app runs). */
const loadPrices = async (deps: PriceDeps, symbols: readonly string[], manualPrices: Record<string, number>) =>
  resolveAll(await fetchRawPrices(deps, symbols), manualPrices);

const hq = (day: string, close: number): HostQuote => ({ timestamp: `${day}T00:00:00Z`, close });
const NEWEST_FIRST = [hq("2026-12-02", 364.51), hq("2026-12-01", 360), hq("2026-11-30", 350)];

interface World {
  holdings?: Record<string, HoldingLite[] | Error>;
  history?: Record<string, HostQuote[] | Error>;
  refs?: AssetRefs;
  accountsError?: Error;
}

function deps(w: World) {
  let saved: AssetRefs = w.refs ?? {};
  let saves = 0;
  const calls: string[] = [];
  const d: PriceDeps = {
    accounts: {
      getAll: async () => {
        if (w.accountsError) throw w.accountsError;
        return Object.keys(w.holdings ?? {}).map((id) => ({ id }));
      },
    },
    portfolio: {
      getHoldings: async (id) => {
        calls.push(`holdings:${id}`);
        const h = (w.holdings ?? {})[id];
        if (h instanceof Error) throw h;
        return h ?? [];
      },
    },
    quotes: {
      getHistory: async (assetId) => {
        calls.push(`history:${assetId}`);
        const h = (w.history ?? {})[assetId];
        if (h instanceof Error) throw h;
        return h ?? [];
      },
    },
    assetRefs: { get: async () => saved, save: async (r) => void ((saved = r), saves++) },
  };
  return { d, calls, saved: () => saved, saves: () => saves };
}

const held = (id: string, symbol: string): HoldingLite => ({ instrument: { id, symbol } });

describe("mapHostQuotes", () => {
  it("maps timestamp to date (first 10 chars) and sorts oldest first", () => {
    expect(mapHostQuotes(NEWEST_FIRST)).toEqual([
      { date: "2026-11-30", close: 350 },
      { date: "2026-12-01", close: 360 },
      { date: "2026-12-02", close: 364.51 },
    ]);
  });
  it("drops malformed rows", () => {
    expect(mapHostQuotes([{ timestamp: "garbage", close: 1 }, { timestamp: "2026-01-01T00:00:00Z", close: NaN }, hq("2026-01-02", 5)])).toEqual([{ date: "2026-01-02", close: 5 }]);
  });
});

describe("findInstrumentIds", () => {
  it("matches the symbol case-insensitively across accounts and returns instrument.id", async () => {
    const { d } = deps({ holdings: { a1: [held("i-cash", "USD")], a2: [held("uuid-vti", "vti")] } });
    const { ids, failed } = await findInstrumentIds(d, ["VTI"]);
    expect(ids.get("VTI")).toBe("uuid-vti");
    expect(failed).toBe(false);
  });
  it("returns each holding's quote currency and instrument name", async () => {
    const { d } = deps({ holdings: { a1: [{ instrument: { id: "uuid-vti", symbol: "VTI", name: "Vanguard Total Stock Market ETF" }, localCurrency: "usd" }] } });
    const r = await findInstrumentIds(d, ["VTI"]);
    expect([r.currencies.get("VTI"), r.names.get("VTI")]).toEqual(["USD", "Vanguard Total Stock Market ETF"]);
  });
  it("ignores holdings without an instrument", async () => {
    const { d } = deps({ holdings: { a1: [{ instrument: null }, {}] } });
    expect((await findInstrumentIds(d, ["VTI"])).ids.size).toBe(0);
  });
  it("keeps going when one account's getHoldings throws and reports failure", async () => {
    const { d } = deps({ holdings: { a1: new Error("recalculating"), a2: [held("id2", "VTI")] } });
    const r = await findInstrumentIds(d, ["vti"]);
    expect(r.ids.get("VTI")).toBe("id2");
    expect(r.failed).toBe(true);
  });
});

describe("loadPrices", () => {
  it("uses the held quote history and feeds equity-core (latest = newest)", async () => {
    const w = deps({ holdings: { a1: [held("uuid-vti", "VTI")] }, history: { "uuid-vti": NEWEST_FIRST } });
    const p = await loadPrices(w.d, ["vti"], {});
    const vti = p.VTI!;
    expect(vti.source).toBe("quote");
    expect(vti.current).toEqual({ price: 364.51, source: "quote", asOf: "2026-12-02" });
    expect(vti.notice).toBeNull();
    expect(vti.assetId).toBe("uuid-vti");
    // FMV for a past vest uses the close of the trading day before, through equity-core.
    const ctx = { today: "2026-12-02", prices: p, settings: DEFAULT_SETTINGS };
    expect(fmvFor("VTI", "2026-12-01", ctx)).toEqual({ fmv: 350, source: "history" });
    expect(fmvFor("VTI", "2026-11-29", ctx).fmv).toBeNull();
  });

  it("stores the asset seen for the symbol, and writes only when it changes", async () => {
    const w = deps({ holdings: { a1: [{ instrument: { id: "uuid-vti", symbol: "VTI", name: "Vanguard" }, localCurrency: "usd" }] }, history: { "uuid-vti": NEWEST_FIRST } });
    await loadPrices(w.d, ["VTI"], {});
    expect(w.saved()).toEqual({ VTI: { assetId: "uuid-vti", currency: "USD", name: "Vanguard" } });
    await loadPrices(w.d, ["VTI"], {});
    expect(w.saves()).toBe(1);
  });

  it("falls back to the manual price with a notice when the symbol is not held", async () => {
    const w = deps({ holdings: { a1: [held("x", "OTHER")] } });
    const p = await loadPrices(w.d, ["ACME"], { acme: 42.5 });
    expect(p.ACME!.source).toBe("manual");
    expect(p.ACME!.current).toEqual({ price: 42.5, source: "manual", asOf: null });
    expect(p.ACME!.notice).toContain(NO_QUOTE_NOTICE);
    expect(w.calls.some((c) => c.startsWith("history:"))).toBe(false);
  });

  it("falls back to manual when history is empty", async () => {
    const w = deps({ holdings: { a1: [held("id1", "ACME")] }, history: { id1: [] } });
    const p = await loadPrices(w.d, ["ACME"], { ACME: 10 });
    expect(p.ACME!.source).toBe("manual");
    expect(p.ACME!.notice).toMatch(/hold at least one share/i);
  });

  it("reports no price (and a notice) when there is no holding and no manual price", async () => {
    const w = deps({ holdings: { a1: [] } });
    const p = await loadPrices(w.d, ["ACME"], {});
    expect(p.ACME!.source).toBe("none");
    expect(p.ACME!.current.price).toBeNull();
    expect(p.ACME!.notice).toMatch(/hold at least one share/i);
  });

  it("reads quotes by the stored asset when getHoldings throws", async () => {
    const w = deps({ holdings: { a1: new Error("portfolio recalculation pending") }, history: { "uuid-vti": NEWEST_FIRST }, refs: { VTI: { assetId: "uuid-vti", currency: "USD" } } });
    const p = await loadPrices(w.d, ["VTI"], { VTI: 1 });
    expect(p.VTI!.source).toBe("quote");
    expect(p.VTI!.current.price).toBe(364.51);
    expect(p.VTI!.currency).toBe("USD");
    expect(p.VTI!.notice).toBeNull();
  });

  it("uses quotes of a stored asset no longer held, unless a manual price is set", async () => {
    const w = deps({ holdings: { a1: [] }, history: { "uuid-vti": NEWEST_FIRST }, refs: { VTI: { assetId: "uuid-vti" } } });
    const raw = await fetchRawPrices(w.d, ["VTI"]);
    expect(raw.VTI!.status).toBe("notHeld");
    const sp = resolveSymbolPrice(raw.VTI!, null);
    expect([sp.source, sp.current.price, sp.assetId]).toEqual(["quote", 364.51, "uuid-vti"]);
    expect(sp.notice).toContain("2026-12-02");
    expect(resolveSymbolPrice(raw.VTI!, 50).source).toBe("manual");
  });

  it("reports a failed read when getHistory throws", async () => {
    const w = deps({ holdings: { a1: [held("uuid-vti", "VTI")] }, history: { "uuid-vti": new Error("boom") } });
    const p = await loadPrices(w.d, ["VTI"], {});
    expect(p.VTI!.source).toBe("none");
    expect(p.VTI!.notice).toMatch(/could not be read/);
  });

  it("uses the manual price when getHoldings throws and no asset is stored", async () => {
    const w = deps({ holdings: { a1: new Error("pending") } });
    const p = await loadPrices(w.d, ["VTI"], { VTI: 300 });
    expect(p.VTI!.source).toBe("manual");
    expect(p.VTI!.current.price).toBe(300);
  });

  it("survives accounts.getAll throwing", async () => {
    const w = deps({ accountsError: new Error("nope") });
    const p = await loadPrices(w.d, ["VTI"], {});
    expect(p.VTI!.source).toBe("none");
  });

  it("does not let a failed save of the stored assets break pricing", async () => {
    const w = deps({ holdings: { a1: [held("id", "VTI")] }, history: { id: NEWEST_FIRST } });
    w.d.assetRefs.save = async () => {
      throw new Error("too large");
    };
    const p = await loadPrices(w.d, ["VTI"], {});
    expect(p.VTI!.source).toBe("quote");
  });

  it("finds the holding by the ticker Wealthfolio uses for the symbol", async () => {
    const w = deps({ holdings: { a1: [held("x1", "ACMEX")] }, history: { x1: NEWEST_FIRST } });
    const raw = await fetchRawPrices(w.d, ["ACME"], { ACME: ["ACMEX", "ACME"] });
    expect(raw.ACME!.assetId).toBe("x1");
    expect(raw.ACME!.status).toBe("live");
  });
});

describe("holdingRoute", () => {
  const sp = (source: "quote" | "manual" | "none", assetId: string | null) =>
    ({ symbol: "ACME", assetId, quotes: [], source, current: { price: 1, source: "quote", asOf: null }, notice: null }) as never;
  it("links a quoted price to its holding page", () => {
    expect(holdingRoute(sp("quote", "asset 1"))).toBe("/holdings/asset%201");
  });
  it("has no page for a manual price, no price or an unknown asset", () => {
    expect(holdingRoute(sp("manual", "a1"))).toBeNull();
    expect(holdingRoute(sp("none", "a1"))).toBeNull();
    expect(holdingRoute(sp("quote", null))).toBeNull();
    expect(holdingRoute(undefined)).toBeNull();
  });
});

describe("PriceService", () => {
  it("keeps a symbol's last quotes when a later lookup fails", async () => {
    const world: World = { holdings: { a1: [held("uuid-vti", "VTI")] }, history: { "uuid-vti": NEWEST_FIRST } };
    const svc = new PriceService(deps(world).d);
    expect((await svc.refresh(["VTI"], {})).VTI!.current.price).toBe(364.51);
    world.history = { "uuid-vti": new Error("pending") };
    expect((await svc.refresh(["VTI"], {})).VTI!.current.price).toBe(364.51);
  });
});
