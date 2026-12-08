import { describe, expect, it } from "vitest";
import fc from "fast-check";
import {
  CURRENT_SCHEMA_VERSION,
  DEFAULT_MAX_VALUE_BYTES,
  EquityRepository,
  EquityStorageError,
  InvalidKeyError,
  Keys,
  UnsupportedSchemaError,
  ValueTooLargeError,
  rowBytes,
  utf8Length,
  validateKey,
  type Award,
  type SaleEvent,
} from "../src/index.js";
import { AWARDS, OFFERINGS, SALES, SETTINGS } from "./fixture.js";
import { FlakyKv, MemoryKv } from "./kv.js";

const clock = () => "2026-06-15T00:00:00.000Z";
const repoOf = (kv = new MemoryKv(), maxValueBytes?: number) => ({ kv, repo: new EquityRepository(kv, { now: clock, ...(maxValueBytes ? { maxValueBytes } : {}) }) });

const award = (id: string): Award => ({ id, symbol: "ACME", grantDate: "2024-01-01", totalShares: 1, notes: "", vests: [] });
const sale = (i: number, date = "2026-03-01"): SaleEvent => ({ id: `sale-${String(i).padStart(4, "0")}`, sourceType: "rsu", sourceId: "v1", sellDate: date, shares: 1, sellPrice: 10 });

describe("keys", () => {
  it("accepts layout keys, rejects bad ones", () => {
    for (const k of [Keys.index, Keys.settings, Keys.priceCache, Keys.award("a-1"), Keys.espp("o_2"), Keys.sales(2026), Keys.sales(2026, 3)]) expect(validateKey(k)).toBe(k);
    expect(Keys.sales(2026, 3)).toBe("eq:sales:2026:3");
    for (const bad of ["", "has space", "slash/x", "x".repeat(129), "é"]) expect(() => validateKey(bad)).toThrow(InvalidKeyError);
    expect(() => Keys.award("a:b")).toThrow(EquityStorageError); // ':' not allowed in ids
    expect(() => Keys.award("x".repeat(100))).toThrow(EquityStorageError);
  });
  it("default cap is 250_000 and utf8Length counts bytes", () => {
    expect(DEFAULT_MAX_VALUE_BYTES).toBe(250_000);
    expect(utf8Length("aé€😀")).toBe(1 + 2 + 3 + 4);
  });
});

describe("repository basics", () => {
  it("drops settings fields that are no longer part of Settings (old taxRates/esppRates), on read and on import", async () => {
    const { kv, repo } = repoOf();
    const legacy = { ...SETTINGS, taxRates: { statePct: 5 }, esppRates: { ordinaryPct: 32 }, priceMode: "growth", priceGrowthPctPerYear: 10, priceHaircutPct: 0 };
    await kv.set(Keys.settings, JSON.stringify(legacy));
    expect(await repo.getSettings()).toEqual(SETTINGS);
    await repo.importAll({ ...(await repo.exportAll()), settings: legacy as never });
    expect(JSON.parse((await kv.get(Keys.settings))!)).toEqual(SETTINGS);
  });
  it("migrates schema 1 withholding: the single election moves to income tax, keeping the total", async () => {
    const { kv, repo } = repoOf();
    const { withholding: _w, ...rest } = SETTINGS;
    await kv.set(Keys.settings, JSON.stringify({ ...rest, withholdElectionPct: 34.5 }));
    expect((await repo.getSettings()).withholding).toEqual({ incomeTaxPct: 34.5, regionalTaxPct: 0, socialPct: 0 });
    expect("withholdElectionPct" in (await repo.getSettings())).toBe(false);
    await kv.set(Keys.award("a"), JSON.stringify({ ...award("a"), withholdElectionPct: 30 }));
    await kv.set(Keys.index, JSON.stringify({ schemaVersion: 1, awardIds: ["a"], offeringIds: [], saleChunks: {}, modified: {} }));
    expect(await repo.getAward("a")).toEqual({ ...award("a"), withholding: { incomeTaxPct: 30, regionalTaxPct: 0, socialPct: 0 } });
    // A schema 1 export imports the same way.
    await repo.importAll({ ...(await repo.exportAll()), schemaVersion: 1, awards: [{ ...award("b"), withholdElectionPct: 25 } as Award] });
    expect(JSON.parse((await kv.get(Keys.award("b")))!)).toEqual({ ...award("b"), withholding: { incomeTaxPct: 25, regionalTaxPct: 0, socialPct: 0 } });
  });
  it("migrates schema 2 withholding buckets to the schema 3 names, in settings, award overrides and recorded vests", async () => {
    const { kv, repo } = repoOf();
    const { withholding: _w, ...rest } = SETTINGS;
    await kv.set(Keys.settings, JSON.stringify({ ...rest, withholding: { federalPct: 22, statePct: 5, otherPct: 7.65 } }));
    expect((await repo.getSettings()).withholding).toEqual({ incomeTaxPct: 22, regionalTaxPct: 5, socialPct: 7.65 });
    const a = { ...AWARDS[0]!, id: "a" };
    const v2 = { ...a, withholding: { statePct: 4 }, vests: a.vests.map((v, i) => (i === 0 ? { ...v, withholding: { federalPct: 20, statePct: 3, otherPct: 1 } } : v)) };
    await kv.set(Keys.award("a"), JSON.stringify(v2));
    await kv.set(Keys.index, JSON.stringify({ schemaVersion: 2, awardIds: ["a"], offeringIds: [], saleChunks: {}, modified: {} }));
    const got = (await repo.getAward("a"))!;
    expect(got.withholding).toEqual({ regionalTaxPct: 4 });
    expect(got.vests[0]!.withholding).toEqual({ incomeTaxPct: 20, regionalTaxPct: 3, socialPct: 1 });
    expect(got.vests.slice(1)).toEqual(a.vests.slice(1));
    // A schema 2 export imports the same way.
    await repo.importAll({ ...(await repo.exportAll()), schemaVersion: 2, awards: [{ ...award("b"), withholding: { otherPct: 2 } } as never] });
    expect(JSON.parse((await kv.get(Keys.award("b")))!).withholding).toEqual({ socialPct: 2 });
  });
  it("keeps unknown tax rules and non-string labels out of settings", async () => {
    const { kv, repo } = repoOf();
    await kv.set(Keys.settings, JSON.stringify({ ...SETTINGS, taxRules: "uk", withholdingLabels: { incomeTax: "PAYE", social: 3 }, manualCurrencies: ["EUR"] }));
    expect(await repo.getSettings()).toMatchObject({ taxRules: "us", withholdingLabels: { incomeTax: "PAYE" }, manualCurrencies: {} });
  });
  it("round-trips settings, awards, offerings and writes the index last", async () => {
    const { kv, repo } = repoOf();
    expect(await repo.getSettings()).toMatchObject({ withholding: { incomeTaxPct: 22, regionalTaxPct: 0, socialPct: 0 } }); // defaults
    await repo.saveSettings(SETTINGS);
    for (const a of AWARDS) await repo.saveAward(a);
    for (const o of OFFERINGS) await repo.saveOffering(o);
    expect(await repo.getSettings()).toEqual(SETTINGS);
    expect(await repo.listAwards()).toEqual(AWARDS);
    expect(await repo.listOfferings()).toEqual(OFFERINGS);
    const idx = await repo.getIndex();
    expect(idx.awardIds).toEqual(["acme-g1", "acme-g2"]);
    expect(idx.offeringIds).toEqual(["o1", "o2", "o3"]);
    expect(idx.modified["award:acme-g1"]).toBe(clock());
    expect(typeof kv.map.get("eq:award:acme-g1")).toBe("string"); // JSON-string encoding
  });
  it("delete removes from index and store; price cache is separate", async () => {
    const { kv, repo } = repoOf();
    await repo.saveAward(award("a"));
    await repo.deleteAward("a");
    expect((await repo.getIndex()).awardIds).toEqual([]);
    expect(kv.map.has("eq:award:a")).toBe(false);
    await repo.savePriceCache({ fetchedAt: clock(), prices: { ACME: { price: 55, asOf: "2026-06-12" } } });
    expect((await repo.getPriceCache())?.prices["ACME"]?.price).toBe(55);
    expect((await repo.getIndex()).awardIds).toEqual([]);
  });
});

describe("size cap", () => {
  it("rejects oversize values with a typed error and writes nothing", async () => {
    const { kv, repo } = repoOf(new MemoryKv(), 500);
    const big = { ...award("big"), notes: "x".repeat(600) };
    await expect(repo.saveAward(big)).rejects.toBeInstanceOf(ValueTooLargeError);
    expect(kv.map.size).toBe(0);
  });
  it("counts UTF-8 bytes, not characters", async () => {
    const { repo } = repoOf(new MemoryKv(), 400);
    // 150 two-byte chars = 300 bytes of notes alone -> over the cap with JSON + row overhead; 150 ASCII chars fit
    await expect(repo.saveAward({ ...award("u"), notes: "é".repeat(150) })).rejects.toMatchObject({ code: "too-large" });
    await expect(repo.saveAward({ ...award("u"), notes: "e".repeat(150) })).resolves.toBeUndefined();
  });
  it("cap applies to the whole {addon_id,key,value} row: exactly 250_000 passes, +1 fails", async () => {
    const { kv, repo } = repoOf();
    // value is JSON-in-a-string, so quotes are escaped; measure the real row instead of guessing.
    const rowWith = (n: number) => rowBytes("equity", "eq:award:k", JSON.stringify({ ...award("k"), notes: "x".repeat(n) }));
    const fit = 250_000 - (rowWith(0));
    expect(rowWith(fit)).toBe(250_000);
    await expect(repo.saveAward({ ...award("k"), notes: "x".repeat(fit) })).resolves.toBeUndefined();
    expect(rowBytes("equity", "eq:award:k", kv.map.get("eq:award:k")!)).toBe(250_000);
    await expect(repo.saveAward({ ...award("k"), notes: "x".repeat(fit + 1) })).rejects.toBeInstanceOf(ValueTooLargeError);
  });
  it("addonId is configurable and counts toward the row size", async () => {
    const kv = new MemoryKv();
    const cache = { fetchedAt: clock(), prices: {} }; // price cache bypasses the index
    const cap = rowBytes("equity", "eq:cache:prices", JSON.stringify(cache));
    await expect(new EquityRepository(kv, { maxValueBytes: cap, now: clock }).savePriceCache(cache)).resolves.toBeUndefined();
    await expect(new EquityRepository(kv, { maxValueBytes: cap, addonId: "equity-longer-id", now: clock }).savePriceCache(cache)).rejects.toBeInstanceOf(ValueTooLargeError);
  });
  it("a single sale larger than the cap is rejected", async () => {
    const { repo } = repoOf(new MemoryKv(), 200);
    await expect(repo.saveSales(2026, [{ ...sale(1), activityId: "y".repeat(400) }])).rejects.toBeInstanceOf(ValueTooLargeError);
  });
});

describe("sales spill", () => {
  it("stores small sets in one chunk and reads them back", async () => {
    const { kv, repo } = repoOf();
    for (const s of SALES) await repo.upsertSale(s);
    expect((await repo.getSales(2026)).map((s) => s.id)).toEqual(["s4", "s5", "s3", "s1", "s2"]); // (sellDate, id) order
    expect([...kv.map.keys()].filter((k) => k.startsWith("eq:sales"))).toEqual(["eq:sales:2026"]);
    expect((await repo.getIndex()).saleChunks).toEqual({ "2026": 1 });
  });
  it("spills into eq:sales:<year>:<n> chunks near the cap and shrinks back", async () => {
    const { kv, repo } = repoOf(new MemoryKv(), 1000);
    const many = Array.from({ length: 40 }, (_, i) => sale(i));
    await repo.saveSales(2026, many);
    const chunkKeys = [...kv.map.keys()].filter((k) => k.startsWith("eq:sales:2026"));
    expect(chunkKeys.length).toBeGreaterThan(1);
    expect(chunkKeys).toContain("eq:sales:2026:1");
    for (const k of chunkKeys) expect(rowBytes("equity", k, kv.map.get(k)!)).toBeLessThanOrEqual(1000);
    expect(await repo.getSales(2026)).toEqual(many);
    expect((await repo.getIndex()).saleChunks["2026"]).toBe(chunkKeys.length);
    await repo.saveSales(2026, many.slice(0, 2)); // shrink: stale chunks removed
    expect([...kv.map.keys()].filter((k) => k.startsWith("eq:sales:2026"))).toEqual(["eq:sales:2026"]);
    await repo.saveSales(2026, []);
    expect([...kv.map.keys()].some((k) => k.startsWith("eq:sales:"))).toBe(false);
    expect((await repo.getIndex()).saleChunks).toEqual({});
  });
  it("property: any number of sales round-trips and every stored value is within the cap", async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 0, max: 80 }), fc.integer({ min: 400, max: 3000 }), async (n, cap) => {
        const { kv, repo } = repoOf(new MemoryKv(), cap);
        const sales = Array.from({ length: n }, (_, i) => sale(i));
        await repo.saveSales(2027, sales);
        expect(await repo.getSales(2027)).toEqual(sales);
        for (const [k, v] of kv.map) if (k.startsWith("eq:sales")) expect(rowBytes("equity", k, v)).toBeLessThanOrEqual(cap);
      }),
      { numRuns: 40 },
    );
  });
  it("upsert replaces by id and keeps date order", async () => {
    const { repo } = repoOf();
    await repo.upsertSale(sale(2, "2026-05-01"));
    await repo.upsertSale(sale(1, "2026-02-01"));
    await repo.upsertSale({ ...sale(2, "2026-05-01"), sellPrice: 99 });
    const got = await repo.getSales(2026);
    expect(got.map((s) => s.id)).toEqual(["sale-0001", "sale-0002"]);
    expect(got[1]!.sellPrice).toBe(99);
    await repo.deleteSale(2026, "sale-0001");
    expect((await repo.getSales(2026)).map((s) => s.id)).toEqual(["sale-0002"]);
  });
  it("upsertSales batches across years; listSales and deleteSalesForActivity", async () => {
    const { repo } = repoOf();
    await repo.upsertSales([
      { ...sale(3, "2027-01-05"), activityId: "act-b" },
      { ...sale(1, "2026-02-01"), activityId: "act-a" },
      { ...sale(2, "2026-02-01"), activityId: "act-a" },
    ]);
    await repo.upsertSales([{ ...sale(2, "2026-02-01"), activityId: "act-a", shares: 5 }]);
    const all = await repo.listSales();
    expect(all.map((s) => [s.id, s.shares])).toEqual([
      ["sale-0001", 1],
      ["sale-0002", 5],
      ["sale-0003", 1],
    ]);
    await repo.deleteSalesForActivity("act-a", "2026-02-01");
    expect((await repo.listSales()).map((s) => s.id)).toEqual(["sale-0003"]);
  });
  it("upsertSales moves a sale whose date changed year instead of storing it twice", async () => {
    const { repo } = repoOf();
    await repo.upsertSales([sale(1, "2024-12-20")]);
    await repo.upsertSales([sale(1, "2025-01-02")]);
    expect((await repo.listSales()).map((s) => [s.id, s.sellDate])).toEqual([["sale-0001", "2025-01-02"]]);
    expect(await repo.getSales(2024)).toEqual([]);
  });
});

describe("interrupted writes + repairIndex", () => {
  it("record written, index write fails -> repair re-adopts the record", async () => {
    const kv = new FlakyKv("eq:index", 2); // 1st index write ok (award a), 2nd (award b) crashes
    const repo = new EquityRepository(kv, { now: clock });
    await repo.saveAward(award("a"));
    await expect(repo.saveAward(award("b"))).rejects.toThrow("simulated crash");
    expect(kv.map.has("eq:award:b")).toBe(true); // record landed
    expect((await repo.getIndex()).awardIds).toEqual(["a"]); // index did not
    expect(await repo.listAwards()).toHaveLength(1);
    const report = await repo.repairIndex({ awardIds: ["a", "b", "ghost"] });
    expect(report.addedAwards).toEqual(["b"]);
    expect((await repo.getIndex()).awardIds).toEqual(["a", "b"]);
  });
  it("dangling index entries are dropped; lost index is rebuilt from candidates + sale years", async () => {
    const { kv, repo } = repoOf();
    await repo.saveAward(award("a"));
    await repo.saveOffering(OFFERINGS[0]!);
    await repo.saveSales(2026, [sale(1)]);
    await repo.saveSettings(SETTINGS);
    kv.map.delete("eq:award:a"); // record vanished
    expect((await repo.repairIndex()).removedAwards).toEqual(["a"]);
    await repo.saveAward(award("c"));
    kv.map.delete("eq:index"); // index lost entirely
    await repo.repairIndex({ awardIds: ["c"], offeringIds: ["o1"], saleYears: [2026] });
    const idx = await repo.getIndex();
    expect(idx).toMatchObject({ awardIds: ["c"], offeringIds: ["o1"], saleChunks: { "2026": 1 } });
    expect(idx.modified["settings"]).toBeDefined();
    kv.map.set("eq:index", "{not json");
    await expect(repo.getIndex()).rejects.toMatchObject({ code: "corrupt" });
    await repo.repairIndex({ awardIds: ["c"] }); // corrupt index is replaced
    expect((await repo.getIndex()).awardIds).toEqual(["c"]);
  });
  it("property: after a crash at any index write, records and repaired index agree", async () => {
    await fc.assert(
      fc.asyncProperty(fc.uniqueArray(fc.stringMatching(/^[a-z0-9]{1,6}$/), { minLength: 1, maxLength: 8 }), fc.nat(), async (ids, k) => {
        const failAt = (k % ids.length) + 1;
        const kv = new FlakyKv("eq:index", failAt);
        const repo = new EquityRepository(kv, { now: clock });
        const written: string[] = [];
        for (const id of ids) {
          try {
            await repo.saveAward(award(id));
          } catch {
            /* simulated crash; record was written first */
          }
          written.push(id);
        }
        // invariant 1 (record-then-index): every indexed id has a record
        for (const id of (await repo.getIndex()).awardIds) expect(kv.map.has(`eq:award:${id}`)).toBe(true);
        await repo.repairIndex({ awardIds: ids });
        // invariant 2: after repair index == set of existing records
        expect((await repo.getIndex()).awardIds.sort()).toEqual([...written].sort());
        expect((await repo.listAwards()).map((a) => a.id).sort()).toEqual([...written].sort());
      }),
      { numRuns: 50 },
    );
  });
});

describe("export / import", () => {
  async function seeded() {
    const s = repoOf();
    await s.repo.saveSettings(SETTINGS);
    for (const a of AWARDS) await s.repo.saveAward(a);
    for (const o of OFFERINGS) await s.repo.saveOffering(o);
    for (const x of SALES) await s.repo.upsertSale(x);
    return s;
  }
  it("round-trips everything through JSON into a fresh store", async () => {
    const a = await seeded();
    const json = await a.repo.exportJson();
    const b = repoOf();
    await b.repo.importAll(json);
    expect(await b.repo.listAwards()).toEqual(AWARDS);
    expect(await b.repo.listOfferings()).toEqual(OFFERINGS);
    expect(await b.repo.getSales(2026)).toEqual(await a.repo.getSales(2026));
    expect(await b.repo.getSettings()).toEqual(SETTINGS);
    expect((await b.repo.exportAll()).index.awardIds).toEqual(["acme-g1", "acme-g2"]);
  });
  it("replace removes records absent from the bundle; merge keeps them", async () => {
    const a = await seeded();
    const bundle = await a.repo.exportAll();
    const target = repoOf();
    await target.repo.saveAward(award("old"));
    await target.repo.importAll(bundle, { mode: "merge" });
    expect((await target.repo.getIndex()).awardIds).toEqual(["old", "acme-g1", "acme-g2"]);
    await target.repo.importAll(bundle); // replace
    expect((await target.repo.getIndex()).awardIds).toEqual(["acme-g1", "acme-g2"]);
    expect(target.kv.map.has("eq:award:old")).toBe(false);
  });
  it("rejects future schema versions and junk without writing", async () => {
    const a = await seeded();
    const bundle = await a.repo.exportAll();
    const t = repoOf();
    await expect(t.repo.importAll({ ...bundle, schemaVersion: CURRENT_SCHEMA_VERSION + 1 })).rejects.toBeInstanceOf(UnsupportedSchemaError);
    await expect(t.repo.importAll("not json")).rejects.toMatchObject({ code: "invalid-import" });
    await expect(t.repo.importAll(JSON.stringify({ ...bundle, format: "other" }))).rejects.toMatchObject({ code: "invalid-import" });
    await expect(t.repo.importAll({ ...bundle, schemaVersion: 0 })).rejects.toMatchObject({ code: "invalid-import" });
    expect(t.kv.map.size).toBe(0);
  });
  it("rejects a future-version index on read", async () => {
    const { kv, repo } = repoOf();
    kv.map.set("eq:index", JSON.stringify({ schemaVersion: CURRENT_SCHEMA_VERSION + 1 }));
    await expect(repo.getIndex()).rejects.toBeInstanceOf(UnsupportedSchemaError);
  });
});

import { symbolByTicker, wealthfolioTickers } from "../src/model.js";

describe("ticker alias", () => {
  it("uses the symbol itself when no tickers are set", () => {
    expect(wealthfolioTickers({}, "ACME")).toEqual(["ACME"]);
    expect(wealthfolioTickers({ ACME: [] }, "ACME")).toEqual(["ACME"]);
  });
  it("puts the current ticker first and maps every ticker back to the symbol", () => {
    const t = { ACME: ["NEWCO", "ACME"] };
    expect(wealthfolioTickers(t, "ACME")[0]).toBe("NEWCO");
    const m = symbolByTicker(t);
    expect(m.get("NEWCO")).toBe("ACME");
    expect(m.get("ACME")).toBe("ACME");
  });
});
