import { describe, expect, it } from "vitest";
import { coverSales, type AccountActivity, type Award, type EsppOffering, type SaleEvent, type VestEvent } from "equity-core";
import { activityRows, heldMismatches, loggable, splitDecision, lotsView, todoItems } from "../src/lotsView";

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
    expect(v.mapped).toEqual([{ activityId: "sell-1", sellDate: "2025-12-01", sellPrice: 90, shares: 20, moved: false, lots: "RSU 2025-06-15 × 20" }]);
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

describe("0.4", () => {
  const early = act("w-0", "BUY", "2024-01-02", 1);
  const data = (sales: SaleEvent[] = [], offerings: EsppOffering[] = []) => ({ awards: AWARDS, offerings, sales });

  it("the link window comes from the caller", () => {
    const acts = [early, act("w-1", "TRANSFER_IN", "2025-03-20", 70)]; // 5 days after the vest
    expect(lotsView(data(), acts, () => 100, "2026-01-01").pending[0]!.candidates).toEqual([]);
    const wide = lotsView(data(), acts, () => 100, "2026-01-01", { windows: { rsu: 7, espp: 10 } });
    expect(wide.pending[0]!.candidates!.map((c) => c.activity.id)).toEqual(["w-1"]);
  });

  it("a delivery linked to deposits that add up to fewer shares is partly linked", () => {
    const awards: Award[] = [{ ...AWARDS[0]!, vests: [vest("a1", "2025-03-15", "confirmed", { activityIds: ["w-1"] })] }];
    const acts = [early, act("w-1", "TRANSFER_IN", "2025-03-15", 40)];
    const v = lotsView({ awards, offerings: [], sales: [] }, acts, () => 100, "2026-01-01");
    expect(v.partial.map((p) => [p.group.date, p.linkedShares])).toEqual([["2025-03-15", 40]]);
    expect(todoItems(v, [], null).map((t) => t.kind)).toEqual(["partial"]);
    const full = lotsView({ awards: [{ ...awards[0]!, vests: [vest("a1", "2025-03-15", "confirmed", { activityIds: ["w-1", "w-2"] })] }], offerings: [], sales: [] }, [...acts, act("w-2", "TRANSFER_IN", "2025-03-18", 30)], () => 100, "2026-01-01");
    expect(full.partial).toEqual([]);
  });

  it("forecast ESPP purchases whose date passed are due, unless after the leave date", () => {
    const purchase = (id: string, purchaseDate: string) => ({ id, purchaseDate, purchaseFmv: 0, price: 0, shares: 10, totalPaid: 0, qualifyingDate: "2027-01-01", status: "forecast" as const });
    const offerings: EsppOffering[] = [{ id: "o1", symbol: "ACME", offeringDate: "2025-01-01", offeringFmv: 40, discountPct: 15, lookback: true, purchases: [purchase("p1", "2025-06-30"), purchase("p2", "2025-12-31"), purchase("p3", "2026-06-30")] }];
    const v = lotsView(data([], offerings), null, () => 100, "2026-01-01", { leaveDate: "2025-10-01" });
    expect(v.duePurchases.map((d) => d.purchase.id)).toEqual(["p1"]);
    expect(todoItems(v, [], null).filter((t) => t.kind === "purchase").map((t) => t.key)).toEqual(["purchase:p1"]);
  });

  it("a mapped transfer out shows as moved; a SELL in its place is stale", () => {
    const moved: SaleEvent = { id: "s-m", sourceType: "rsu", sourceId: "a2", sellDate: "2025-12-01", shares: 70, sellPrice: 0, activityId: "out-1", kind: "moved" };
    const ok = lotsView(data([moved]), [act("w-2", "TRANSFER_IN", "2025-06-15", 70), act("out-1", "TRANSFER_OUT", "2025-12-01", 70)], () => 100, "2026-01-01");
    expect(ok.staleSales).toEqual([]);
    expect(ok.mapped[0]!.moved).toBe(true);
    expect(ok.rowByKey.get("rsu:a2")!.holding).toBe("moved");
    const changed = lotsView(data([moved]), [act("w-2", "TRANSFER_IN", "2025-06-15", 70), act("out-1", "SELL", "2025-12-01", 70)], () => 100, "2026-01-01");
    expect(changed.staleSales.map((s) => s.activityId)).toEqual(["out-1"]);
  });

  it("held check compares linked lots with the holding, honors an accepted difference, and waits for open items", () => {
    const acts = [act("w-1", "TRANSFER_IN", "2025-03-15", 70), act("w-2", "TRANSFER_IN", "2025-06-15", 70)];
    const v = lotsView({ awards: [{ ...AWARDS[0]!, vests: [vest("a1", "2025-03-15", "confirmed", { activityIds: ["w-1"] }), AWARDS[0]!.vests[1]!] }], offerings: [], sales: [] }, acts, () => 100, "2026-01-01");
    expect(heldMismatches(v, new Map([["ACME", 140]]), {})).toEqual([]);
    const diff = heldMismatches(v, new Map([["ACME", 100]]), {});
    expect(diff).toEqual([{ symbol: "ACME", addon: 140, wealthfolio: 100 }]);
    expect(heldMismatches(v, new Map([["ACME", 100]]), { ACME: "140|100" })).toEqual([]);
    expect(todoItems(v, [], null, diff).map((t) => t.kind)).toEqual(["reconcile"]);
    // With a delivery still pending for ACME, the difference is not raised separately.
    const pending = lotsView(data(), [act("w-0", "BUY", "2024-01-02", 1), act("w-2", "TRANSFER_IN", "2025-06-15", 70)], () => 100, "2026-01-01");
    expect(todoItems(pending, [], null, diff).some((t) => t.kind === "reconcile")).toBe(false);
  });
});

describe("activityRows", () => {
  it("lists vests and sales newest first, with gain, moves, hand entries and the Wealthfolio link", () => {
    const sales: SaleEvent[] = [
      { id: "s-1", sourceType: "rsu", sourceId: "a2", sellDate: "2025-12-01", shares: 20, sellPrice: 90, activityId: "sell-1" },
      { id: "s-2", sourceType: "rsu", sourceId: "a2", sellDate: "2025-12-05", shares: 5, sellPrice: 0, kind: "moved", note: "to another broker" },
    ];
    const acts = [act("w-0", "BUY", "2024-01-02", 1), act("w-2", "TRANSFER_IN", "2025-06-15", 70), act("sell-1", "SELL", "2025-12-01", 20)];
    const v = lotsView({ awards: AWARDS, offerings: [], sales }, acts, () => 100, "2026-01-01");
    const rows = activityRows(v, { awards: AWARDS, offerings: [] }, acts);
    expect(rows.map((r) => [r.date, r.kind, r.shares, r.price, r.gain, r.wealthfolio.state])).toEqual([
      ["2025-12-05", "moved", 5, null, null, "by-hand"],
      ["2025-12-01", "sale", 20, 90, (90 - 50) * 20, "linked"],
      ["2025-06-15", "vest", 70, 50, null, "linked"],
      ["2025-03-15", "vest", 70, 50, null, "none"],
    ]);
    expect(rows[0]!.note).toBe("to another broker");
    expect(rows[1]!.source).toBe("RSU 2025-06-15");
    expect(rows[2]!.source).toBe("Award g1");
    expect(activityRows(v, { awards: AWARDS, offerings: [] }, null).at(-1)!.wealthfolio.state).toBe("unknown");
  });
});

describe("wash sales in the view", () => {
  it("flags a loss sale within 30 days of another vest, and Activity carries the flag", () => {
    const sales: SaleEvent[] = [{ id: "s-w", sourceType: "rsu", sourceId: "a1", sellDate: "2025-07-01", shares: 10, sellPrice: 40, activityId: "sell-w" }];
    const v = lotsView({ awards: AWARDS, offerings: [], sales }, null, () => 100, "2026-01-01");
    expect(v.washSales.get("s-w")).toMatchObject({ acquired: "2025-06-15", by: "vest", expected: false });
    expect(activityRows(v, { awards: AWARDS, offerings: [] }, null).find((r) => r.key === "out:s-w")!.washSale?.acquired).toBe("2025-06-15");
  });
});

describe("sell to cover in the view", () => {
  it("held is net of the cover sale and Activity lists it", () => {
    const awards: Award[] = [{ ...AWARDS[0]!, vests: [vest("a1", "2025-03-15", "confirmed", { sellToCover: { activityId: "cs" }, activityIds: ["w-1"] })] }];
    const acts = [act("w-1", "TRANSFER_IN", "2025-03-15", 100), act("cs", "SELL", "2025-03-15", 30)];
    const sales = coverSales(awards);
    const v = lotsView({ awards, offerings: [], sales }, acts, () => 100, "2026-01-01");
    expect(v.held.get("rsu:a1")).toBe(70);
    expect(v.mapping!.needsMapping).toEqual([]);
    expect(v.staleSales).toEqual([]);
    expect(v.pending).toEqual([]);
    const rows = activityRows(v, { awards, offerings: [] }, acts);
    expect(rows.map((r) => [r.kind, r.shares, r.wealthfolio.state])).toEqual([
      ["cover", 30, "linked"],
      ["vest", 100, "linked"],
    ]);
  });
});

describe("stock splits in the view", () => {
  it("a SPLIT in Wealthfolio not yet applied is a review item first, and holds back the held check", () => {
    const acts: AccountActivity[] = [act("w-1", "TRANSFER_IN", "2025-03-15", 70), { id: "sp", type: "SPLIT", symbol: "ACME", date: "2025-08-01", quantity: 0, unitPrice: 0, ratio: 2 }];
    const v = lotsView({ awards: AWARDS, offerings: [], sales: [] }, acts, () => 100, "2026-01-01");
    expect(v.newSplits).toEqual([{ symbol: "ACME", date: "2025-08-01", ratio: 2, activityId: "sp" }]);
    const todos = todoItems(v, [], null, [{ symbol: "ACME", addon: 140, wealthfolio: 280 }]);
    expect(todos[0]!.kind).toBe("split");
    expect(todos.some((t) => t.kind === "reconcile")).toBe(false);
    const applied = lotsView({ awards: AWARDS, offerings: [], sales: [] }, acts, () => 100, "2026-01-01", { splits: [{ symbol: "ACME", date: "2025-08-01", ratio: 2 }] });
    expect(applied.newSplits).toEqual([]);
    // An undone split is not offered (or auto-applied) again.
    expect(lotsView({ awards: AWARDS, offerings: [], sales: [] }, acts, () => 100, "2026-01-01", { splits: [{ symbol: "ACME", date: "2025-08-01", ratio: 2, undone: true, activityId: "sp" }] }).newSplits).toEqual([]);
  });

  it("a split deleted or changed in Wealthfolio is taken back; one on the same date with another ratio is new", () => {
    const applied = [{ symbol: "ACME", date: "2025-08-01", ratio: 4, activityId: "old" }];
    const gone = lotsView({ awards: AWARDS, offerings: [], sales: [] }, [act("w-1", "TRANSFER_IN", "2025-03-15", 70)], () => 100, "2026-01-01", { splits: applied });
    expect(gone.removedSplits).toEqual(applied);
    const acts: AccountActivity[] = [act("w-1", "TRANSFER_IN", "2025-03-15", 70), { id: "new", type: "SPLIT", symbol: "ACME", date: "2025-08-01", quantity: 0, unitPrice: 0, ratio: 2 }];
    const swapped = lotsView({ awards: AWARDS, offerings: [], sales: [] }, acts, () => 100, "2026-01-01", { splits: applied });
    expect([swapped.removedSplits.length, swapped.newSplits.map((s) => s.activityId)]).toEqual([1, ["new"]]);
    // A split recorded in the addon (no activity id) matches Wealthfolio's by symbol, date and ratio.
    const manual = lotsView({ awards: AWARDS, offerings: [], sales: [] }, acts, () => 100, "2026-01-01", { splits: [{ symbol: "ACME", date: "2025-08-01", ratio: 2 }] });
    expect([manual.newSplits, manual.removedSplits]).toEqual([[], []]);
  });
});

describe("splitDecision", () => {
  const SPLIT = { symbol: "ACME", date: "2025-08-01", ratio: 2 };
  const linked: Award[] = [{ ...AWARDS[0]!, vests: [vest("a1", "2025-03-15", "confirmed", { activityIds: ["w-1"] })] }];
  const acts: AccountActivity[] = [act("w-1", "TRANSFER_IN", "2025-03-15", 70), { id: "sp", type: "SPLIT", symbol: "ACME", date: "2025-08-01", quantity: 0, unitPrice: 0, ratio: 2 }];
  it("applies when only the restated records match Wealthfolio's split holding", () => {
    const data = { awards: linked, offerings: [], sales: [] };
    const v = lotsView(data, acts, () => 100, "2026-01-01");
    expect(splitDecision(data, v, SPLIT, new Map([["ACME", 140]]))).toBe("apply");
  });
  it("only notes it when the records already match (entered in post-split shares)", () => {
    const post: Award[] = [{ ...linked[0]!, vests: [vest("a1", "2025-03-15", "confirmed", { activityIds: ["w-1"], actualShares: 200, actualSharesWithheld: 60, actualFmv: 25 })] }];
    const data = { awards: post, offerings: [], sales: [] };
    const v = lotsView(data, acts, () => 100, "2026-01-01");
    expect(splitDecision(data, v, SPLIT, new Map([["ACME", 140]]))).toBe("accounted");
  });
  it("leaves it to the owner when neither matches or the holding is unknown", () => {
    const data = { awards: linked, offerings: [], sales: [] };
    const v = lotsView(data, acts, () => 100, "2026-01-01");
    expect(splitDecision(data, v, SPLIT, new Map([["ACME", 100]]))).toBe("unknown");
    expect(splitDecision(data, v, SPLIT, new Map())).toBe("unknown");
  });
});

describe("splits in Activity", () => {
  it("lists applied splits with their Wealthfolio activity; undone ones are left out", () => {
    const acts: AccountActivity[] = [{ id: "sp", type: "SPLIT", symbol: "ACME", date: "2025-08-01", quantity: 0, unitPrice: 0, ratio: 2 }];
    const v = lotsView({ awards: AWARDS, offerings: [], sales: [] }, acts, () => 100, "2026-01-01");
    const rows = activityRows(v, { awards: AWARDS, offerings: [] }, acts, [
      { symbol: "ACME", date: "2025-08-01", ratio: 2, activityId: "sp", future: true },
      { symbol: "ACME", date: "2025-09-01", ratio: 3, undone: true },
    ]);
    const split = rows.filter((r) => r.kind === "split");
    expect(split.map((r) => [r.date, r.source, r.wealthfolio.state])).toEqual([["2025-08-01", "2-for-1", "linked"]]);
  });
});
