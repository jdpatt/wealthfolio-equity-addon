import { describe, expect, it, vi } from "vitest";
import { EquityRepository } from "equity-core";
import { makeKv } from "../src/kv";
import { MemoryStorage } from "./helpers";

describe("makeKv", () => {
  it("passes get/set/delete through to the host storage", async () => {
    const st = new MemoryStorage();
    const kv = makeKv(st);
    await kv.set("eq:a", "1");
    expect(st.map.get("eq:a")).toBe("1");
    expect(await kv.get("eq:a")).toBe("1");
    await kv.delete("eq:a");
    expect(await kv.get("eq:a")).toBeNull();
  });

  it("normalises undefined to null", async () => {
    const kv = makeKv({ get: async () => undefined, set: async () => {}, delete: async () => {} });
    expect(await kv.get("x")).toBeNull();
  });

  it("propagates host errors unchanged", async () => {
    const boom = new Error("The operation could not be completed.");
    const kv = makeKv({ get: async () => null, set: vi.fn().mockRejectedValue(boom), delete: async () => {} });
    await expect(kv.set("k", "v")).rejects.toBe(boom);
  });

  it("round-trips through EquityRepository with addonId equity-comp", async () => {
    const st = new MemoryStorage();
    const repo = new EquityRepository(makeKv(st), { addonId: "equity-comp" });
    await repo.saveAward({ id: "a1", symbol: "X", grantDate: "2026-01-01", totalShares: 1, notes: "", vests: [] });
    expect((await repo.listAwards()).map((a) => a.id)).toEqual(["a1"]);
    expect([...st.map.keys()].sort()).toEqual(["eq:award:a1", "eq:index"]);
    expect(repo.addonId).toBe("equity-comp");
  });
});
