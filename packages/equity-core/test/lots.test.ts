import { describe, expect, it } from "vitest";
import fc from "fast-check";
import {
  activityPlan,
  allocateFromNote,
  allocationNote,
  applyAllocation,
  attachActivity,
  beforeHistory,
  exactMatches,
  settleBeforeHistory,
  suggestAllocation,
  beforeTrackingSale,
  detachActivity,
  checkAllocation,
  confirmVest,
  deliveryGroups,
  heldByLot,
  coverSales,
  handSale,
  setCoverActivity,
  sellPlan,
  linkCandidates,
  linkedActivityIds,
  lotSummary,
  lotsFromData,
  mapSales,
  parseLotNote,
  pendingGroups,
  setNotTracked,
  skipVest,
  withLotNote,
  washSales,
  washWindows,
  type AccountActivity,
  type SaleEvent,
  type Award,
  type EsppOffering,
  type Lot,
  type VestEvent,
} from "../src/index.js";

// SYNTHETIC data (fictional issuer "ACME").
const vest = (id: string, vestDate: string, shares: number, fmv: number, withheld: number, extra: Partial<VestEvent> = {}): VestEvent => ({
  id,
  vestDate,
  shares,
  status: "confirmed",
  estFmv: fmv,
  estSharesWithheld: withheld,
  estNetShares: shares - withheld,
  actualShares: shares,
  actualFmv: fmv,
  actualSharesWithheld: withheld,
  activityIds: [],
  ...extra,
});

const AWARDS: Award[] = [
  {
    id: "g1",
    symbol: "ACME",
    grantDate: "2024-01-01",
    totalShares: 400,
    notes: "",
    vests: [
      vest("a1", "2025-03-15", 100, 40, 30),
      vest("a2", "2025-06-15", 100, 50, 30),
      { ...vest("a3", "2026-09-15", 100, 0, 0), status: "forecast", actualShares: undefined, actualFmv: undefined, actualSharesWithheld: undefined, estFmv: 55, estSharesWithheld: 30 },
    ],
  },
  {
    id: "g2",
    symbol: "ACME",
    grantDate: "2024-06-01",
    totalShares: 200,
    notes: "",
    vests: [vest("b1", "2025-06-15", 50, 50, 15), skipVest(vest("b2", "2025-09-15", 50, 45, 15))],
  },
];

const OFFERINGS: EsppOffering[] = [
  {
    id: "o1",
    symbol: "ACME",
    offeringDate: "2024-01-01",
    offeringFmv: 20,
    discountPct: 15,
    lookback: true,
    purchases: [
      { id: "p1", purchaseDate: "2024-06-30", purchaseFmv: 30, price: 17, shares: 100, totalPaid: 1700, qualifyingDate: "2026-01-02", status: "confirmed" },
      { id: "p2", purchaseDate: "2026-12-31", purchaseFmv: 0, price: 0, shares: 10, totalPaid: 0, qualifyingDate: "2028-01-01", status: "forecast" },
    ],
  },
];

const LOTS = lotsFromData(AWARDS, OFFERINGS);
const act = (id: string, type: string, date: string, quantity: number, unitPrice: number, comment?: string): AccountActivity => ({
  id,
  type,
  symbol: "ACME",
  date,
  quantity,
  unitPrice,
  comment,
});

describe("lotsFromData", () => {
  it("keeps confirmed vests (net shares, FMV cost) and confirmed purchases, oldest first", () => {
    expect(LOTS.map((l) => [l.key, l.acquired, l.shares, l.cost])).toEqual([
      ["espp:p1", "2024-06-30", 100, 17],
      ["rsu:a1", "2025-03-15", 70, 40],
      ["rsu:a2", "2025-06-15", 70, 50],
      ["rsu:b1", "2025-06-15", 35, 50],
    ]);
  });
  it("a skipped vest becomes a lot again once confirmed (Mark as received)", () => {
    const awards = AWARDS.map((a) => ({ ...a, vests: a.vests.map((v) => (v.id === "b2" ? confirmVest(v) : v)) }));
    expect(lotsFromData(awards, []).find((l) => l.key === "rsu:b2")?.shares).toBe(35);
  });
});

describe("delivery groups and plan", () => {
  it("merges same-day RSU vests at one FMV; ESPP is one group each", () => {
    const groups = deliveryGroups(LOTS);
    expect(groups.map((g) => [g.type, g.date, g.shares, g.unitPrice, g.lots.length])).toEqual([
      ["espp", "2024-06-30", 100, 17, 1],
      ["rsu", "2025-03-15", 70, 40, 1],
      ["rsu", "2025-06-15", 105, 50, 2],
    ]);
    expect(groups[0]!.id).toBe("espp:p1");
    expect(groups[2]!.id).toMatch(/^vest:ACME:2025-06-15:[0-9a-f]{8}$/);
  });
  it("same-day vests at different FMVs stay separate", () => {
    const lots: Lot[] = [
      { ...LOTS[2]!, key: "rsu:x", sourceId: "x", cost: 50 },
      { ...LOTS[3]!, key: "rsu:y", sourceId: "y", cost: 51 },
    ];
    expect(deliveryGroups(lots)).toHaveLength(2);
  });
  it("a different vest set on the same date gets a different id", () => {
    const both = deliveryGroups(LOTS.filter((l) => l.acquired === "2025-06-15"))[0]!.id;
    const one = deliveryGroups(LOTS.filter((l) => l.key === "rsu:b1"))[0]!.id;
    expect(one).not.toBe(both);
  });
  it("plan writes external TRANSFER_IN rows for pending lots only", () => {
    const { awards } = attachActivity(AWARDS, OFFERINGS, ["rsu:a1"], "act-1");
    const plan = activityPlan(pendingGroups(lotsFromData(awards, OFFERINGS)));
    expect(plan.map((r) => [r.activityType, r.date, r.quantity, r.unitPrice, r.isExternal])).toEqual([
      ["TRANSFER_IN", "2024-06-30", 100, 17, true],
      ["TRANSFER_IN", "2025-06-15", 105, 50, true],
    ]);
    expect(plan[1]!.lotKeys).toEqual(["rsu:a2", "rsu:b1"]);
  });
  it("attachActivity is idempotent and leaves inputs untouched", () => {
    const once = attachActivity(AWARDS, OFFERINGS, ["rsu:a2", "espp:p1"], "act-2");
    const twice = attachActivity(once.awards, once.offerings, ["rsu:a2", "espp:p1"], "act-2");
    expect(twice).toEqual(once);
    expect(once.offerings[0]!.purchases[0]!.activityIds).toEqual(["act-2"]);
    expect(AWARDS[0]!.vests[1]!.activityIds).toEqual([]);
    expect(linkedActivityIds(lotsFromData(once.awards, once.offerings))).toEqual(new Set(["act-2"]));
  });
});

describe("linkCandidates", () => {
  const group = deliveryGroups(LOTS).find((g) => g.date === "2025-06-15")!;
  it("finds TRANSFER_IN/BUY within 3 days, exact quantity first, skips linked and other types", () => {
    const acts = [
      act("t1", "TRANSFER_IN", "2025-06-17", 70, 50),
      act("t2", "BUY", "2025-06-16", 105, 50),
      act("t3", "TRANSFER_IN", "2025-06-19", 105, 50), // 4 days: out
      act("t4", "SELL", "2025-06-15", 105, 50),
      act("t5", "TRANSFER_IN", "2025-06-15", 105, 50), // already linked
    ];
    const c = linkCandidates(group, acts, new Set(["t5"]));
    expect(c.map((x) => [x.activity.id, x.dayOffset, x.quantityMatch])).toEqual([
      ["t2", 1, "exact"],
      ["t1", 2, "exact"], // 70 = the a2 lot's shares: a candidate for that lot only
    ]);
    expect(c.map((x) => x.lotKeys)).toEqual([group.lots.map((l) => l.key), ["rsu:a2"]]);
  });
  it("one deposit per award: each activity links its own lot, never the whole delivery", () => {
    const perLot = group.lots.map((l, i) => act(`d${i}`, "TRANSFER_IN", "2025-06-15", l.shares, 50));
    const c = linkCandidates(group, perLot, new Set());
    expect(c.every((x) => x.quantityMatch === "exact" && x.lotKeys.length === 1)).toBe(true);
    expect(exactMatches([{ group, candidates: c }])).toEqual(group.lots.map((l, i) => ({ lotKeys: [l.key], activityId: `d${i}` })));
  });
});

describe("lot notes", () => {
  it("parses tokens case-insensitively among other text", () => {
    expect(parseLotNote("sold for taxes lot:rsu:2025-06-15=60 LOT:ESPP:2024-06-30=40")).toEqual([
      { type: "rsu", date: "2025-06-15", shares: 60 },
      { type: "espp", date: "2024-06-30", shares: 40 },
    ]);
    expect(parseLotNote("lot:RSU:2025-03-15")).toEqual([{ type: "rsu", date: "2025-03-15" }]);
    expect(parseLotNote(null)).toEqual([]);
    expect(parseLotNote("lot:XYZ:2025-03-15")).toEqual([]);
    expect(withLotNote("Sold lot:rsu:2025-01-01=5  for taxes", "lot:RSU:2025-03-15=10")).toBe("Sold for taxes lot:RSU:2025-03-15=10");
    expect(withLotNote(null, "lot:ESPP:2024-06-30")).toBe("lot:ESPP:2024-06-30");
  });

  const held = heldByLot(LOTS, []);
  it("a single token without shares covers the whole sale", () => {
    expect(allocateFromNote(act("s", "SELL", "2026-01-10", 70, 80, "lot:RSU:2025-03-15"), LOTS, held)).toEqual({
      ok: true,
      allocations: [{ lotKey: "rsu:a1", shares: 70 }],
    });
  });
  it("splits a token across same-day, same-cost lots, largest held first", () => {
    const r = allocateFromNote(act("s", "SELL", "2026-01-10", 90, 80, "lot:RSU:2025-06-15=90"), LOTS, held);
    expect(r).toEqual({ ok: true, allocations: [{ lotKey: "rsu:a2", shares: 70 }, { lotKey: "rsu:b1", shares: 20 }] });
  });
  it.each([
    ["", 10, "No lot note"],
    ["lot:RSU:2025-03-15 lot:ESPP:2024-06-30=5", 10, "each lot needs =shares"],
    ["lot:RSU:2025-03-15=5", 10, "covers 5 shares"],
    ["lot:RSU:2025-04-01=10", 10, "No RSU 2025-04-01 lot"],
    ["lot:RSU:2025-03-15=80", 80, "only 70 of 80"],
    ["lot:ESPP:2024-06-30=10", 10, null],
  ])("note %j for %d shares -> %s", (note, qty, reason) => {
    const r = allocateFromNote(act("s", "SELL", "2026-01-10", qty, 80, note), LOTS, held);
    if (reason === null) expect(r.ok).toBe(true);
    else expect(r.ok ? "" : r.reason).toContain(reason);
  });
  it("refuses a lot acquired after the sale", () => {
    const r = allocateFromNote(act("s", "SELL", "2025-06-01", 10, 80, "lot:RSU:2025-06-15=10"), LOTS, held);
    expect(r.ok ? "" : r.reason).toContain("after the sale");
  });
  it("hand-picked allocation is checked and round-trips through the note", () => {
    const sale = act("s9", "SELL", "2026-01-10", 50, 80);
    const alloc = [
      { lotKey: "rsu:a2", shares: 30 },
      { lotKey: "rsu:b1", shares: 10 },
      { lotKey: "espp:p1", shares: 10 },
    ];
    expect(checkAllocation(sale, alloc, LOTS, held)).toBeNull();
    expect(checkAllocation(sale, alloc.slice(0, 2), LOTS, held)).toContain("Allocated 40 of 50");
    expect(checkAllocation(sale, [{ lotKey: "rsu:a1", shares: 50 }, { lotKey: "rsu:zz", shares: 0 }], LOTS, held)).toContain("Unknown lot");
    const note = allocationNote(alloc, LOTS);
    expect(note).toBe("lot:RSU:2025-06-15=40 lot:ESPP:2024-06-30=10");
    const back = allocateFromNote({ ...sale, comment: note }, LOTS, held);
    expect(back.ok && back.allocations.reduce((a, x) => a + x.shares, 0)).toBe(50);
  });
});

describe("mapSales and lotSummary", () => {
  const acts = [
    act("s2", "SELL", "2026-02-01", 50, 90, "lot:RSU:2025-06-15=50"),
    act("s1", "SELL", "2026-01-10", 70, 80, "lot:RSU:2025-06-15=70"),
    act("s3", "SELL", "2026-03-01", 10, 90, "no note"),
    act("b", "BUY", "2026-03-01", 10, 90),
  ];
  const { linked, needsMapping } = mapSales(LOTS, [], acts);

  it("maps oldest first against what earlier sales left; unmapped SELLs need mapping", () => {
    // s1 (earlier) takes all 70 of a2; s2 then finds only b1's 35.
    expect(linked.map((s) => [s.activityId, s.sourceId, s.shares, s.sellPrice])).toEqual([["s1", "a2", 70, 80]]);
    expect(needsMapping.map((n) => [n.activity.id, n.reason])).toEqual([
      ["s2", "RSU 2025-06-15: only 35 of 50 shares held"],
      ["s3", "No lot note"],
    ]);
  });
  it("already-linked SELLs are skipped", () => {
    const again = mapSales(LOTS, linked, acts);
    expect(again.linked).toEqual([]);
    expect(again.needsMapping.map((n) => n.activity.id)).toEqual(["s2", "s3"]);
  });
  it("sale ids are stable and valid storage ids", () => {
    const ids = applyAllocation(acts[1]!, [{ lotKey: "rsu:a2", shares: 70 }]).map((s) => s.id);
    expect(ids).toEqual(linked.map((s) => s.id).slice(0, 1));
    expect(ids[0]).toMatch(/^[A-Za-z0-9_.-]{1,64}$/);
  });
  it("summarises held, realized and unrealized gains and milestones", () => {
    const sales = [
      ...linked,
      ...applyAllocation(act("e1", "SELL", "2025-01-15", 40, 50), [{ lotKey: "espp:p1", shares: 40 }]),
    ];
    const rows = lotSummary(LOTS, sales, () => 100, "2025-12-01");
    const by = new Map(rows.map((r) => [r.lot.key, r]));
    const a2 = by.get("rsu:a2")!;
    expect([a2.sold, a2.held, a2.holding, a2.realizedGain, a2.unrealizedGain]).toEqual([70, 0, "sold", (80 - 50) * 70, 0]);
    const b1 = by.get("rsu:b1")!;
    expect([b1.held, b1.holding, b1.heldCost, b1.unrealizedGain, b1.longTermDate, b1.daysToNextMilestone]).toEqual([35, "held", 1750, 1750, "2026-06-16", 197]);
    const p1 = by.get("espp:p1")!;
    // Disqualifying sale before 2026-01-02: ordinary = (30 - 17) x 40 = 520; total = (50 - 17) x 40 = 1320.
    expect([p1.held, p1.holding, p1.realizedGain, p1.realizedOrdinary, p1.qualifyingDate, p1.daysToNextMilestone]).toEqual([60, "partly-sold", 1320, 520, "2026-01-02", 32]);
    expect(p1.inWealthfolio).toBe(false);
    expect(lotSummary(LOTS, [], () => null, "2025-12-01")[0]!.unrealizedGain).toBeNull();
  });
  it("under tax rules none: no long-term or qualifying dates, and ESPP income is the purchase discount", () => {
    const sales = [
      ...linked,
      ...applyAllocation(act("e1", "SELL", "2025-01-15", 40, 50), [{ lotKey: "espp:p1", shares: 40 }]),
    ];
    const by = new Map(lotSummary(LOTS, sales, () => 100, "2025-12-01", "none").map((r) => [r.lot.key, r]));
    const b1 = by.get("rsu:b1")!;
    expect([b1.longTermDate, b1.qualifyingDate, b1.daysToNextMilestone]).toEqual([undefined, undefined, null]);
    const p1 = by.get("espp:p1")!;
    expect([p1.realizedGain, p1.realizedOrdinary, p1.qualifyingDate, p1.daysToNextMilestone]).toEqual([1320, 520, undefined, null]);
  });
});

describe("properties", () => {
  it("a successful note allocation sums to the sale and never exceeds held", () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 200 }), fc.integer({ min: 0, max: 105 }), (qty, alreadySold) => {
        const held = heldByLot(LOTS, applyAllocation(act("x", "SELL", "2025-12-01", alreadySold, 1), alreadySold ? [{ lotKey: "rsu:a2", shares: Math.min(70, alreadySold) }] : []));
        const r = allocateFromNote(act("s", "SELL", "2026-01-10", qty, 80, `lot:RSU:2025-06-15=${qty}`), LOTS, held);
        if (!r.ok) return qty > (held.get("rsu:a2") ?? 0) + (held.get("rsu:b1") ?? 0);
        const sum = r.allocations.reduce((a, x) => a + x.shares, 0);
        return sum === qty && r.allocations.every((a) => a.shares <= (held.get(a.lotKey) ?? 0));
      }),
    );
  });
});

describe("before tracking and detach", () => {
  it("before-tracking shares reduce held but not realized gain, and re-marking replaces", () => {
    const a1 = LOTS.find((l) => l.key === "rsu:a1")!;
    const mapped = applyAllocation(act("s1", "SELL", "2026-01-10", 20, 80), [{ lotKey: "rsu:a1", shares: 20 }]);
    const bt = beforeTrackingSale(a1, 50);
    expect(bt).toMatchObject({ sourceType: "rsu", sourceId: "a1", sellDate: "2025-03-15", shares: 50, beforeTracking: true });
    expect(beforeTrackingSale(a1, 10).id).toBe(bt.id);
    const row = lotSummary(LOTS, [...mapped, bt], () => 100, "2026-02-01").find((r) => r.lot.key === "rsu:a1")!;
    expect([row.sold, row.soldBeforeTracking, row.held, row.holding, row.realizedGain]).toEqual([70, 50, 0, "sold", (80 - 40) * 20]);
    expect(row.daysToNextMilestone).toBeNull();
  });
  it("detachActivity undoes attachActivity for the given lots only", () => {
    const linked = attachActivity(AWARDS, OFFERINGS, ["rsu:a1", "rsu:a2"], "open-1");
    const back = detachActivity(linked.awards, linked.offerings, ["rsu:a1"], "open-1");
    const ids = new Map(lotsFromData(back.awards, back.offerings).map((l) => [l.key, l.activityIds]));
    expect(ids.get("rsu:a1")).toEqual([]);
    expect(ids.get("rsu:a2")).toEqual(["open-1"]);
  });
});

describe("simplified cleanup helpers", () => {
  it("exactMatches links only unambiguous exact matches", () => {
    const groups = deliveryGroups(LOTS);
    const acts = [act("t1", "TRANSFER_IN", "2025-03-16", 70, 40), act("t2", "TRANSFER_IN", "2025-06-15", 105, 50), act("t3", "TRANSFER_IN", "2025-06-16", 105, 50)];
    const items = groups.map((group) => ({ group, candidates: linkCandidates(group, acts, new Set()) }));
    // 2025-03-15 has one exact match; 2025-06-15 has two (ambiguous); ESPP has none.
    expect(exactMatches(items)).toEqual([{ lotKeys: ["rsu:a1"], activityId: "t1" }]);
  });

  it("beforeHistory and settleBeforeHistory: opening position holds some lots, the rest left before tracking", () => {
    const acts = [act("open", "TRANSFER_IN", "2025-05-01", 120, 26), act("x", "SELL", "2025-07-01", 10, 60)];
    const [b] = beforeHistory(LOTS, acts);
    expect(b!.start).toBe("2025-05-01");
    expect(b!.lots.map((l) => l.key)).toEqual(["espp:p1", "rsu:a1"]);
    expect(b!.openingShares).toBe(120);
    expect(settleBeforeHistory(b!, new Map([["espp:p1", 100]]))).toBe("Lots add up to 100 shares; the opening position has 120");
    expect(settleBeforeHistory(b!, new Map([["rsu:a1", 120]]))).toBe("The 2025-03-15 lot has only 70 shares");
    const plan = settleBeforeHistory(b!, new Map([["espp:p1", 100], ["rsu:a1", 20]]));
    if (typeof plan === "string") throw new Error(plan);
    expect(plan.link).toEqual([{ lotKeys: ["espp:p1", "rsu:a1"], activityId: "open" }]);
    expect(plan.unlink).toEqual([]);
    expect(plan.sales.map((s) => [s.sourceId, s.shares, s.beforeTracking])).toEqual([["p1", 0, true], ["a1", 50, true]]);
    const held = heldByLot(LOTS, plan.sales);
    expect([held.get("espp:p1"), held.get("rsu:a1")]).toEqual([100, 20]);
    const none = settleBeforeHistory({ ...b!, opening: [], openingShares: 0 }, new Map());
    expect(typeof none !== "string" && none.sales.map((s) => s.shares)).toEqual([100, 70]);
  });

  it("suggestAllocation prefills only a single exact lot", () => {
    const held = heldByLot(LOTS, []);
    expect(suggestAllocation(act("s", "SELL", "2026-01-10", 35, 80), LOTS, held)).toEqual([{ lotKey: "rsu:b1", shares: 35 }]);
    expect(suggestAllocation(act("s", "SELL", "2026-01-10", 70, 80), LOTS, held)).toEqual([]); // a1 and a2 both hold 70
  });
});

describe("notTracked", () => {
  it("setNotTracked hides a lot from pending and clears again", () => {
    const keys = ["rsu:a1"];
    const on = setNotTracked(AWARDS, OFFERINGS, keys, true);
    expect(on.awards[0]!.vests[0]!.notTracked).toBe(true);
    expect(AWARDS[0]!.vests[0]!.notTracked).toBeUndefined();
    const lots = lotsFromData(on.awards, on.offerings);
    expect(lots.find((l) => l.key === "rsu:a1")!.notTracked).toBe(true);
    expect(pendingGroups(lots).flatMap((g) => g.lots.map((l) => l.key))).not.toContain("rsu:a1");
    const off = setNotTracked(on.awards, on.offerings, keys, false);
    expect("notTracked" in off.awards[0]!.vests[0]!).toBe(false);
    expect(pendingGroups(lotsFromData(off.awards, off.offerings)).flatMap((g) => g.lots.map((l) => l.key))).toContain("rsu:a1");
  });
});

describe("review fixes", () => {
  const award = (vests: VestEvent[]): Award => ({ id: "gx", symbol: "ACME", grantDate: "2023-01-01", totalShares: 1000, notes: "", vests });

  it("opening position leaves out a same-day delivery of a later lot and activities linked to later lots", () => {
    const lots = lotsFromData([award([vest("v1", "2024-01-10", 100, 10, 0), vest("v2", "2024-03-01", 20, 12, 0)])], []);
    const acts = [act("OPEN", "TRANSFER_IN", "2024-03-01", 100, 10), act("DLV", "TRANSFER_IN", "2024-03-01", 20, 12)];
    const [b] = beforeHistory(lots, acts);
    expect(b!.opening.map((a) => a.id)).toEqual(["OPEN"]);
    expect(b!.openingShares).toBe(100);
    expect(settleBeforeHistory(b!, new Map([["rsu:v1", 100]]))).toMatchObject({ link: [{ lotKeys: ["rsu:v1"], activityId: "OPEN" }] });

    const linkedLater = lotsFromData([award([vest("v1", "2024-01-10", 100, 10, 0), vest("v2", "2024-03-01", 20, 12, 0, { activityIds: ["DLV"] })])], []);
    expect(beforeHistory(linkedLater, acts)[0]!.opening.map((a) => a.id)).toEqual(["OPEN"]);
  });

  it("not-tracked lots are not part of the before-history settlement", () => {
    const lots = lotsFromData([award([vest("v1", "2024-01-10", 100, 10, 0, { notTracked: true }), vest("v2", "2024-02-10", 50, 10, 0)])], []);
    const [b] = beforeHistory(lots, [act("OPEN", "TRANSFER_IN", "2024-03-01", 50, 10)]);
    expect(b!.lots.map((l) => l.key)).toEqual(["rsu:v2"]);
  });

  it("settlement refuses fewer held shares than later sales already use", () => {
    const lots = lotsFromData([award([vest("v1", "2024-01-10", 100, 10, 0)])], []);
    const [b] = beforeHistory(lots, [act("OPEN", "TRANSFER_IN", "2024-03-01", 50, 10)]);
    expect(settleBeforeHistory(b!, new Map([["rsu:v1", 50]]), new Map([["rsu:v1", 80]]))).toMatch(/80 shares mapped to later sales/);
    const rows = lotSummary(lots, [{ id: "s", sourceType: "rsu", sourceId: "v1", sellDate: "2024-06-01", shares: 130, sellPrice: 20 }], () => 20, "2024-07-01");
    expect(rows[0]!.oversold).toBe(30);
  });

  it("an ESPP lot note does not pick between offerings with the same purchase date and price", () => {
    const mk = (oid: string, od: string, pid: string): EsppOffering => ({
      id: oid,
      symbol: "ACME",
      offeringDate: od,
      offeringFmv: 20,
      discountPct: 15,
      lookback: true,
      purchases: [{ id: pid, purchaseDate: "2025-06-30", purchaseFmv: 10, price: 8.5, shares: 10, totalPaid: 85, qualifyingDate: "", status: "confirmed" }],
    });
    const lots = lotsFromData([], [mk("o1", "2023-07-01", "p1"), mk("o2", "2024-07-01", "p2")]);
    const r = allocateFromNote(act("S", "SELL", "2026-07-15", 10, 30, "lot:ESPP:2025-06-30=10"), lots, heldByLot(lots, []));
    expect(r).toMatchObject({ ok: false, reason: expect.stringMatching(/more than one offering/) });
  });

  it("lot note values: .5 is half a share, 0 and junk are refused", () => {
    expect(parseLotNote("lot:RSU:2025-01-01=.5")).toEqual([{ type: "rsu", date: "2025-01-01", shares: 0.5 }]);
    expect(parseLotNote("lot:RSU:2025-01-01=0")[0]!.badValue).toBe("0");
    expect(parseLotNote("lot:RSU:2025-01-01=x1")[0]!.badValue).toBe("x1");
    expect(parseLotNote("lot:RSU:2025-01-01=10,lot:ESPP:2025-02-01=5").map((t) => t.shares)).toEqual([10, 5]);
    const lots = lotsFromData([award([vest("v1", "2025-01-01", 100, 10, 0)])], []);
    const sell = (c: string) => allocateFromNote(act("S", "SELL", "2025-06-01", 40, 20, c), lots, heldByLot(lots, []));
    expect(sell("lot:RSU:2025-01-01=.5")).toMatchObject({ ok: false });
    expect(sell("lot:RSU:2025-01-01=abc")).toMatchObject({ ok: false, reason: expect.stringMatching(/not a share count/) });
  });
});

describe("transfers out and sales entered by hand", () => {
  it("a TRANSFER_OUT maps like a sale but moves the shares: no proceeds, no realized gain", () => {
    const out = act("t1", "TRANSFER_OUT", "2025-10-01", 70, 0);
    const m = mapSales(LOTS, [], [out]);
    expect(m.needsMapping.map((n) => n.activity.id)).toEqual(["t1"]);
    const sales = applyAllocation(out, [{ lotKey: "rsu:a2", shares: 70 }]);
    expect(sales.map((s) => [s.kind, s.sellPrice, s.activityId])).toEqual([["moved", 0, "t1"]]);
    const a2 = lotSummary(LOTS, sales, () => 100, "2025-12-01").find((r) => r.lot.key === "rsu:a2")!;
    expect([a2.held, a2.moved, a2.sold, a2.holding, a2.realizedGain]).toEqual([0, 70, 70, "moved", 0]);
  });

  it("handSale validates and makes a record without an activity; null price means moved", () => {
    const lot = LOTS.find((l) => l.key === "rsu:a2")!;
    expect(handSale(lot, { date: "2025-10-01", shares: 0, price: 10 })).toMatch(/more than zero/);
    expect(handSale(lot, { date: "2020-01-01", shares: 5, price: 10 })).toMatch(/before the lot/);
    expect(handSale(lot, { date: "2025-10-01", shares: 5, price: -1 })).toMatch(/zero or more/);
    const sold = handSale(lot, { date: "2025-10-01", shares: 5, price: 90, note: "other broker" });
    const moved = handSale(lot, { date: "2025-10-01", shares: 5, price: null });
    if (typeof sold === "string" || typeof moved === "string") throw new Error("expected records");
    expect([sold.activityId, sold.kind, sold.sellPrice, sold.note]).toEqual([undefined, undefined, 90, "other broker"]);
    expect([moved.kind, moved.sellPrice]).toEqual(["moved", 0]);
    expect(sold.id).not.toEqual(moved.id);
    expect(sold.id).toMatch(/^[A-Za-z0-9_.-]{1,64}$/);
  });
});

describe("sellPlan", () => {
  const lot = LOTS.find((l) => l.key === "rsu:a2")!;
  const base = { date: "2025-12-01", shares: 20, price: 80, fee: 5, nonce: "n1" };
  it("makes a SELL from one lot with proceeds after the fee and the lot note", () => {
    const r = sellPlan(lot, 70, base);
    if (typeof r === "string") throw new Error(r);
    expect([r.activityType, r.isExternal, r.quantity, r.unitPrice, r.fee, r.amount, r.lotKeys, r.comment]).toEqual(["SELL", false, 20, 80, 5, 1595, ["rsu:a2"], `lot:RSU:${lot.acquired}=20`]);
    expect(parseLotNote(r.comment)[0]).toMatchObject({ type: "rsu", date: lot.acquired, shares: 20 });
    const again = sellPlan(lot, 70, { ...base, nonce: "n2" });
    expect(typeof again !== "string" && again.sourceRecordId !== r.sourceRecordId).toBe(true);
  });
  it("refuses more than held, zero shares, an early date, no price or a fee above the proceeds", () => {
    expect(sellPlan(lot, 10, base)).toMatch(/Only 10 shares/);
    expect(sellPlan(lot, 70, { ...base, shares: 0 })).toMatch(/more than zero/);
    expect(sellPlan(lot, 70, { ...base, date: "2020-01-01" })).toMatch(/before the lot/);
    expect(sellPlan(lot, 70, { ...base, price: 0 })).toMatch(/Price/);
    expect(sellPlan(lot, 70, { ...base, fee: 5000 })).toMatch(/more than the proceeds/);
  });
});

describe("sell to cover", () => {
  const stc = (extra: Partial<VestEvent> = {}) => vest("c1", "2026-03-16", 100, 50, 30, { sellToCover: {}, ...extra });
  const awards: Award[] = [{ id: "gc", symbol: "ACME", grantDate: "2025-01-01", totalShares: 400, notes: "", vests: [stc()] }];

  it("the lot is every share; the withheld shares are a derived sale at the FMV (or the given price)", () => {
    const lots = lotsFromData(awards, []);
    expect(lots.map((l) => [l.key, l.shares, l.cover])).toEqual([["rsu:c1", 100, { shares: 30, price: 50 }]]);
    const cs = coverSales(awards);
    expect(cs.map((s) => [s.id, s.sourceId, s.sellDate, s.shares, s.sellPrice, s.cover, s.activityId])).toEqual([["s-c-c1", "c1", "2026-03-16", 30, 50, true, undefined]]);
    expect(heldByLot(lots, cs).get("rsu:c1")).toBe(70);
    const priced: Award[] = [{ ...awards[0]!, vests: [stc({ sellToCover: { price: 49.5 } })] }];
    expect(coverSales(priced)[0]!.sellPrice).toBe(49.5);
  });

  it("Log writes the full delivery then the sale to cover with its lot note", () => {
    const plan = activityPlan(deliveryGroups(lotsFromData(awards, [])));
    expect(plan.map((r) => [r.activityType, r.quantity, r.unitPrice, r.isExternal, r.coverOf ?? null])).toEqual([
      ["TRANSFER_IN", 100, 50, true, null],
      ["SELL", 30, 50, false, "c1"],
    ]);
    expect(plan[1]!.amount).toBe(1500);
    expect(plan[1]!.comment).toContain("lot:RSU:2026-03-16=30");
  });

  it("a SELL of the withheld shares near the vest date links to the cover sale instead of being mapped", () => {
    const lots = lotsFromData(awards, []);
    const m = mapSales(lots, coverSales(awards), [act("cs", "SELL", "2026-03-17", 30, 49), act("other", "SELL", "2026-03-17", 10, 49)]);
    expect(m.covers).toEqual([{ vestId: "c1", activityId: "cs" }]);
    expect(m.needsMapping.map((n) => n.activity.id)).toEqual(["other"]);
    expect(mapSales(lots, coverSales(awards), [act("far", "SELL", "2026-03-25", 30, 49)]).covers).toEqual([]);
    // Two candidate SELLs: no guess.
    expect(mapSales(lots, coverSales(awards), [act("x1", "SELL", "2026-03-16", 30, 49), act("x2", "SELL", "2026-03-17", 30, 49)]).covers).toEqual([]);
  });

  it("setCoverActivity links and unlinks; a linked cover sale carries the activity id", () => {
    const linked = setCoverActivity(awards, [{ vestId: "c1", activityId: "cs" }]);
    expect(coverSales(linked)[0]!.activityId).toBe("cs");
    expect(mapSales(lotsFromData(linked, []), coverSales(linked), [act("cs", "SELL", "2026-03-16", 30, 49)]).needsMapping).toEqual([]);
    expect(setCoverActivity(linked, [{ vestId: "c1", activityId: null }])[0]!.vests[0]!.sellToCover).toEqual({});
  });
});

describe("washSales", () => {
  const sale = (id: string, vestId: string, sellDate: string, sellPrice: number, extra: Partial<SaleEvent> = {}): SaleEvent => ({
    id,
    sourceType: "rsu",
    sourceId: vestId,
    sellDate,
    shares: 10,
    sellPrice,
    ...extra,
  });
  const flags = (sales: SaleEvent[], leave?: string) => washSales(LOTS, sales, { awards: AWARDS, offerings: OFFERINGS }, leave);

  it("flags a loss with another vest of the symbol within 30 days", () => {
    expect(flags([sale("s1", "a2", "2025-07-01", 45)]).get("s1")).toEqual({ saleId: "s1", acquired: "2025-06-15", by: "vest", source: "award g2", expected: false });
  });
  it("does not count a vest whose shares all went in the same sale", () => {
    // b1 (35 shares, also 2025-06-15) sold in the same Wealthfolio sale as the a2 loss: not replacement shares.
    const both = [sale("s1", "a2", "2025-07-01", 45, { activityId: "x" }), sale("s2", "b1", "2025-07-01", 45, { activityId: "x", shares: 35 })];
    expect(flags(both).get("s1")).toBeUndefined();
    // Part of b1 left after the sale: still a possible wash sale.
    const part = [both[0]!, { ...both[1]!, shares: 20 }];
    expect(flags(part).get("s1")).toMatchObject({ acquired: "2025-06-15", source: "award g2" });
  });
  it("flags nothing under tax rules none", () => {
    expect(washSales(LOTS, [sale("s1", "a2", "2025-07-01", 45)], { awards: AWARDS, offerings: OFFERINGS }, null, "none").size).toBe(0);
    expect(washWindows({ awards: AWARDS, offerings: OFFERINGS }, null, "none")).toEqual([]);
  });
  it("does not flag a gain, a move, or the sold lot's own vest", () => {
    const a1Only: Award[] = [{ ...AWARDS[0]!, vests: [AWARDS[0]!.vests[0]!] }];
    expect(flags([sale("s1", "a2", "2025-07-01", 55), sale("s2", "a2", "2025-07-01", 45, { kind: "moved" })]).size).toBe(0);
    expect(washSales(lotsFromData(a1Only, []), [sale("s3", "a1", "2025-03-20", 30)], { awards: a1Only, offerings: [] }).size).toBe(0);
  });
  it("ignores skipped vests and anything more than 30 days away", () => {
    // b2 (skipped) vested 2025-09-15; a2 and b1 are 97 days earlier.
    expect(flags([sale("s1", "a1", "2025-09-20", 35)]).size).toBe(0);
  });
  it("counts an expected vest after the sale, unless it falls after the leave date", () => {
    expect(flags([sale("s1", "a2", "2026-09-01", 45)]).get("s1")).toMatchObject({ acquired: "2026-09-15", expected: true });
    expect(flags([sale("s1", "a2", "2026-09-01", 45)], "2026-08-31").size).toBe(0);
  });
  it("counts an ESPP purchase", () => {
    expect(flags([sale("s1", "a2", "2026-12-20", 45)]).get("s1")).toMatchObject({ acquired: "2026-12-31", by: "purchase", expected: true });
  });
});

describe("washWindows", () => {
  it("covers 30 days each side of each vest or purchase, merged, skipping skipped vests", () => {
    expect(washWindows({ awards: AWARDS, offerings: OFFERINGS }).map((w) => [w.from, w.to])).toEqual([
      ["2024-05-31", "2024-07-30"],
      ["2025-02-13", "2025-04-14"],
      ["2025-05-16", "2025-07-15"], // a2 and b1 on the same day; b2 (skipped) adds nothing
      ["2026-08-16", "2026-10-15"],
      ["2026-12-01", "2027-01-30"],
    ]);
  });
  it("merges overlapping windows and drops acquisitions after the leave date", () => {
    const near: Award[] = [{ ...AWARDS[1]!, vests: [vest("n1", "2025-07-10", 10, 50, 3)] }];
    expect(washWindows({ awards: [...AWARDS, ...near], offerings: [] })[1]).toEqual({ symbol: "ACME", from: "2025-05-16", to: "2025-08-09" });
    expect(washWindows({ awards: AWARDS, offerings: OFFERINGS }, "2026-08-31").map((w) => w.to)).toEqual(["2024-07-30", "2025-04-14", "2025-07-15"]);
  });
});
