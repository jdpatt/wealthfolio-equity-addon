import { describe, expect, it } from "vitest";
import { DEFAULT_SETTINGS, EquityRepository, forecastVestEvent, Keys, renameSymbolInSettings, symbolsByTicker, type Award, type SaleEvent, type Settings, type VestEvent } from "../src/index.js";
import { MemoryKv } from "./kv.js";

// SYNTHETIC data: fictional issuer "OLD", renamed "NEW".
const award = (symbol: string, over: Partial<VestEvent> = {}): Award => ({
  id: "a",
  symbol,
  grantDate: "2024-01-01",
  totalShares: 10,
  notes: "",
  vests: [{ ...forecastVestEvent({ id: "v", vestDate: "2025-03-01", shares: 10 }, 50, 0, "nearest"), status: "confirmed", actualShares: 10, actualFmv: 50, actualSharesWithheld: 0, ...over }],
});
const sale = (activityId: string): SaleEvent => ({ id: "s", sourceType: "rsu", sourceId: "v", sellDate: "2025-04-01", shares: 1, sellPrice: 60, activityId });
const map = (a: Award, sales: SaleEvent[], id: string, symbol: string, splits = [] as { symbol: string; date: string; ratio: number; activityId?: string }[]) => [...symbolsByTicker({ awards: [a], offerings: [], sales }, splits, [{ id, symbol }, { id: "other", symbol: "XYZ" }])];

describe("symbols by ticker", () => {
  it("learns an old ticker from a linked deposit, mapped sale, cover sale or applied split, and nothing else", () => {
    expect(map(award("NEW", { activityIds: ["x"] }), [], "x", "old")).toEqual([["OLD", "NEW"]]);
    expect(map(award("NEW"), [sale("x")], "x", "OLD")).toEqual([["OLD", "NEW"]]);
    expect(map(award("NEW", { sellToCover: { shares: 1, price: 50, activityId: "x" } } as Partial<VestEvent>), [], "x", "OLD")).toEqual([["OLD", "NEW"]]);
    expect(map(award("NEW"), [], "x", "OLD", [{ symbol: "NEW", date: "2025-02-01", ratio: 2, activityId: "x" }])).toEqual([["OLD", "NEW"]]);
    expect(map(award("NEW"), [], "x", "OLD")).toEqual([]);
  });
  it("never reads a ticker some record uses as another symbol", () => {
    const awards = [award("NEW", { activityIds: ["x"] }), { ...award("OLD"), id: "b", vests: [] }];
    expect(symbolsByTicker({ awards, offerings: [], sales: [] }, [], [{ id: "x", symbol: "OLD" }]).size).toBe(0);
  });
});

const STORED: Settings = {
  ...DEFAULT_SETTINGS,
  manualPrices: { OLD: 5 },
  manualCurrencies: { OLD: "EUR" },
  reconcileAck: { OLD: "1|2", "acc-2:OLD": "3|4", BOLD: "5|6" },
  splits: [{ symbol: "OLD", date: "2025-02-01", ratio: 2 }, { symbol: "XYZ", date: "2025-01-01", ratio: 3 }],
};

describe("renaming a symbol", () => {
  it("moves splits, manual prices and accepted differences", () => {
    const s = renameSymbolInSettings(STORED, "OLD", "NEW");
    expect(s).toMatchObject({ manualPrices: { NEW: 5 }, manualCurrencies: { NEW: "EUR" } });
    expect(s.reconcileAck).toEqual({ NEW: "1|2", "acc-2:NEW": "3|4", BOLD: "5|6" });
    expect(s.splits!.map((x) => x.symbol)).toEqual(["XYZ", "NEW"]);
  });
  it("keeps what the new symbol already has", () => {
    const s = renameSymbolInSettings({ ...STORED, manualPrices: { OLD: 5, NEW: 7 }, splits: [...STORED.splits!, { symbol: "NEW", date: "2025-02-02", ratio: 2 }] }, "OLD", "NEW");
    expect(s.manualPrices).toEqual({ NEW: 7 });
    expect(s.splits!.filter((x) => x.symbol === "NEW").length).toBe(1);
  });
});

describe("tickers set in version 1.0.0", () => {
  const { plans: _p, ...old } = STORED;
  const settings = { ...old, defaultAccountId: "acc-1", tickers: { OLD: ["NEW", "OLD"], XYZ: ["XYZ", "ZYX"] } };
  const check = async (repo: EquityRepository) => {
    expect((await repo.listAwards()).map((a) => a.symbol)).toEqual(["NEW"]);
    const s = await repo.getSettings();
    expect([s.plans[0]!.accountId, s.manualPrices, s.splits!.map((x) => x.symbol), "tickers" in s]).toEqual(["acc-1", { NEW: 5 }, ["XYZ", "NEW"], false]);
  };
  it("become the symbol of their records, once", async () => {
    const kv = new MemoryKv();
    const repo = new EquityRepository(kv);
    await repo.saveAward(award("OLD"));
    await repo.saveAssetRefs({ OLD: { assetId: "id" } });
    await kv.set(Keys.settings, JSON.stringify(settings));
    await repo.adoptTickers();
    await repo.adoptTickers();
    await check(repo);
    expect(await repo.getAssetRefs()).toEqual({ NEW: { assetId: "id" } });
  });
  it("also from an import", async () => {
    const from = new EquityRepository(new MemoryKv());
    await from.saveAward(award("OLD"));
    const repo = new EquityRepository(new MemoryKv());
    await repo.importAll(JSON.stringify({ ...(await from.exportAll()), settings }));
    await check(repo);
  });
});
