import { describe, expect, it } from "vitest";
import type { AccountActivity, Award, EsppOffering, SaleEvent, VestEvent } from "equity-core";
import { loggable, lotsView, todoItems } from "../src/lotsView";

// SYNTHETIC data (fictional issuer "ACME").
const vest = (id: string, vestDate: string, status: VestEvent["status"], extra: Partial<VestEvent> = {}): VestEvent => ({
  id,
  vestDate,
  shares: 100,
  status,
  estFmv: 50,
  estSharesWithheld: 30,
  estNetShares: 70,
  activityIds: [],
  ...(status === "confirmed" ? { actualShares: 100, actualFmv: 50, actualSharesWithheld: 30 } : {}),
  ...extra,
});
const AWARDS: Award[] = [
  {
    id: "g1",
    symbol: "ACME",
    grantDate: "2024-01-01",
    totalShares: 400,
    notes: "",
    vests: [vest("a1", "2025-03-15", "confirmed"), vest("a2", "2025-06-15", "confirmed", { activityIds: ["w-2"] }), vest("a3", "2025-09-15", "skipped"), vest("a4", "2026-09-15", "forecast")],
  },
];
const OFFERINGS: EsppOffering[] = [];
const act = (id: string, type: string, date: string, quantity: number, comment?: string): AccountActivity => ({ id, type, symbol: "ACME", date, quantity, unitPrice: 80, comment });

describe("lotsView", () => {
  it("without activities: pending is unchecked, nothing is loggable, no mapping", () => {
    const v = lotsView({ awards: AWARDS, offerings: OFFERINGS, sales: [] }, null, () => 100, "2026-01-01");
    expect(v.lots.map((l) => l.key)).toEqual(["rsu:a1", "rsu:a2"]);
    expect(v.pending.map((p) => [p.group.date, p.candidates])).toEqual([["2025-03-15", null]]);
    expect(loggable(v.pending)).toEqual([]);
    expect(v.mapping).toBeNull();
    expect(v.skipped.map((s) => s.key)).toEqual(["rsu:a3"]);
  });

  it("with activities: a matching transfer blocks one-click logging; the rest is loggable", () => {
    const early = act("w-0", "BUY", "2024-01-02", 1); // account history starts before every lot
    const acts = [early, act("w-1", "TRANSFER_IN", "2025-03-16", 70), act("w-2", "TRANSFER_IN", "2025-06-15", 70)];
    const v = lotsView({ awards: AWARDS, offerings: OFFERINGS, sales: [] }, acts, () => 100, "2026-01-01");
    expect(v.pending[0]!.candidates!.map((c) => c.activity.id)).toEqual(["w-1"]); // w-2 is already linked to a2
    expect(loggable(v.pending)).toEqual([]);
    expect(v.autoLinks).toEqual([{ lotKeys: ["rsu:a1"], activityId: "w-1" }]);
    expect(v.beforeHistory).toEqual([]);
    const none = lotsView({ awards: AWARDS, offerings: OFFERINGS, sales: [] }, [early], () => 100, "2026-01-01");
    expect(loggable(none.pending).map((g) => g.date)).toEqual(["2025-03-15"]);
  });

  it("lots before the account's first activity leave the pending list and wait to be settled", () => {
    const acts = [act("open", "TRANSFER_IN", "2025-05-01", 70)];
    const v = lotsView({ awards: AWARDS, offerings: OFFERINGS, sales: [] }, acts, () => 100, "2026-01-01");
    expect(v.pending).toEqual([]);
    expect(v.beforeHistory.map((b) => [b.start, b.lots.map((l) => l.key), b.openingShares, b.settled])).toEqual([["2025-05-01", ["rsu:a1"], 70, false]]);
    expect(v.preHistory).toEqual(new Set(["rsu:a1"]));
    const settledSale: SaleEvent = { id: "s-bt", sourceType: "rsu", sourceId: "a1", sellDate: "2025-03-15", shares: 0, sellPrice: 0, beforeTracking: true };
    expect(lotsView({ awards: AWARDS, offerings: OFFERINGS, sales: [settledSale] }, acts, () => 100, "2026-01-01").beforeHistory[0]!.settled).toBe(true);
  });

  it("maps SELLs by lot note and lists stored mappings", () => {
    const stored: SaleEvent[] = [{ id: "s-x", sourceType: "rsu", sourceId: "a2", sellDate: "2025-12-01", shares: 20, sellPrice: 90, activityId: "sell-1" }];
    const acts = [act("sell-1", "SELL", "2025-12-01", 20), act("sell-2", "SELL", "2025-12-10", 10, "lot:RSU:2025-03-15=10"), act("sell-3", "SELL", "2025-12-11", 5)];
    const v = lotsView({ awards: AWARDS, offerings: OFFERINGS, sales: stored }, acts, () => 100, "2026-01-01");
    expect(v.mapping!.linked.map((s) => [s.activityId, s.sourceId, s.shares])).toEqual([["sell-2", "a1", 10]]);
    expect(v.mapping!.needsMapping.map((n) => n.activity.id)).toEqual(["sell-3"]);
    expect(v.mapped).toEqual([{ activityId: "sell-1", sellDate: "2025-12-01", sellPrice: 90, shares: 20, lots: "RSU 2025-06-15 × 20" }]);
    expect(v.held.get("rsu:a2")).toBe(50);
  });
});

describe("not tracked and the review list", () => {
  it("a not-tracked lot leaves pending; a kept-skipped vest leaves skipped; both are listed for restore", () => {
    const awards: Award[] = [{ ...AWARDS[0]!, vests: AWARDS[0]!.vests.map((v) => (v.id === "a1" || v.id === "a3" ? { ...v, notTracked: true as const } : v)) }];
    const v = lotsView({ awards, offerings: OFFERINGS, sales: [] }, [], () => 100, "2026-01-01");
    expect(v.pending).toEqual([]);
    expect(v.skipped).toEqual([]);
    expect(v.notTracked.map((s) => s.key)).toEqual(["rsu:a1", "rsu:a3"]);
  });

  it("todoItems orders setup, vesting, then dated items", () => {
    const awaiting = vest("w1", "2025-12-01", "awaiting-confirmation");
    const awards: Award[] = [{ ...AWARDS[0]!, vests: [...AWARDS[0]!.vests, awaiting] }];
    const v = lotsView({ awards, offerings: OFFERINGS, sales: [] }, null, () => 100, "2026-01-01");
    const items = todoItems(v, [{ award: awards[0]!, vest: awaiting }], "Choose an account");
    expect(items.map((t) => t.kind)).toEqual(["setup", "vesting", "delivery", "skipped"]);
    expect(items.map((t) => ("date" in t ? t.date : null))).toEqual([null, "2025-12-01", "2025-03-15", "2025-09-15"]);
  });
});

describe("changes in Wealthfolio", () => {
  it("flags a link to a missing activity and a mapped sale that was deleted or changed", () => {
    const sales: SaleEvent[] = [
      { id: "s1", sourceType: "rsu", sourceId: "a1", sellDate: "2025-08-01", shares: 70, sellPrice: 90, activityId: "sell-gone" },
      { id: "s2", sourceType: "rsu", sourceId: "a2", sellDate: "2025-09-01", shares: 70, sellPrice: 90, activityId: "sell-changed" },
    ];
    const acts = [act("x", "TRANSFER_IN", "2025-01-01", 5), act("sell-changed", "SELL", "2025-09-01", 60)];
    const v = lotsView({ awards: AWARDS, offerings: OFFERINGS, sales }, acts, () => 100, "2026-01-01");
    expect(v.staleLinks.map((s) => [s.lot.key, s.activityId])).toEqual([["rsu:a2", "w-2"]]);
    expect(v.staleSales.map((s) => [s.activityId, s.reason])).toEqual([
      ["sell-changed", "Wealthfolio now shows 60 shares; 70 are mapped"],
      ["sell-gone", "The sale is no longer in Wealthfolio"],
    ]);
    expect(todoItems(v, [], null).filter((t) => t.kind.startsWith("stale")).length).toBe(3);
  });
});
