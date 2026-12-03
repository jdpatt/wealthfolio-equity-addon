import { describe, expect, it, vi } from "vitest";
import type { ActivityPlanRow } from "equity-core";
import {
  isoDay,
  listActivities,
  logDeliveries,
  storedRecordId,
  toAccountActivity,
  writableAccounts,
  writeLotNote,
  type ActivitiesApi,
  type HostAccount,
  type HostActivity,
} from "../src/activities";

// SYNTHETIC data only.
const TXN: HostAccount = { id: "acc-t", name: "Brokerage", currency: "USD", trackingMode: "TRANSACTIONS" };
const HOLD: HostAccount = { id: "acc-h", name: "Snapshot", currency: "USD", trackingMode: "HOLDINGS" };

const row = (id: string, date: string, qty: number): ActivityPlanRow => ({
  sourceRecordId: id,
  activityType: "TRANSFER_IN",
  symbol: "ACME",
  date,
  quantity: qty,
  unitPrice: 50,
  isExternal: true,
  lotKeys: [`rsu:${id}`],
  comment: `RSU vest ${date}`,
});

const host = (over: Partial<HostActivity>): HostActivity => ({
  id: "x",
  activityType: "TRANSFER_IN",
  date: "2026-03-15T00:00:00Z",
  quantity: "10",
  unitPrice: "50",
  currency: "USD",
  accountId: TXN.id,
  assetSymbol: "acme",
  ...over,
});

function fakeApi(stored: HostActivity[] = []): ActivitiesApi & { imported: unknown[]; updates: Record<string, unknown>[] } {
  const api = {
    imported: [] as unknown[],
    updates: [] as Record<string, unknown>[],
    search: vi.fn(async (page: number, size: number) => ({ data: stored.slice(page * size, (page + 1) * size), meta: { totalRowCount: stored.length } })),
    checkImport: vi.fn(async (rows: object[]) => rows.map((r) => ({ ...r, quoteCcy: "USD", instrumentType: "EQUITY", isValid: true }))),
    import: vi.fn(async (rows: { sourceRecordId: string }[]) => {
      api.imported.push(...rows);
      // Like the host: rows whose sourceRecordId is already stored are skipped as duplicates (no persistedRow).
      const persistedRows: { index: number; activityId: string }[] = [];
      rows.forEach((r, i) => {
        const rid = storedRecordId("equity-comp", r.sourceRecordId);
        if (stored.some((a) => a.sourceRecordId === rid)) return;
        stored.push(host({ id: `new-${stored.length}`, sourceRecordId: rid }));
        persistedRows.push({ index: i, activityId: `new-${stored.length - 1}` });
      });
      return { persistedRows, activities: rows.map(() => ({})), summary: { imported: persistedRows.length, duplicates: rows.length - persistedRows.length, skipped: 0, success: true } };
    }),
    update: vi.fn(async (a: Record<string, unknown>) => {
      api.updates.push(a);
    }),
  };
  return api;
}

describe("activities adapter", () => {
  it("writableAccounts keeps active TRANSACTIONS accounts only", () => {
    expect(writableAccounts([TXN, HOLD, { ...TXN, id: "z", isArchived: true }])).toEqual([TXN]);
  });

  it("normalizes host rows", () => {
    expect(isoDay("2026-03-15")).toBe("2026-03-15");
    const localMidnight = new Date(2026, 10, 2); // what the host stores for an imported 2026-11-02
    expect(isoDay(localMidnight)).toBe("2026-11-02");
    expect(isoDay(localMidnight.toISOString())).toBe("2026-11-02");
    expect(toAccountActivity(host({ date: new Date(2026, 2, 15).toISOString(), quantity: "12.5", comment: null }))).toEqual({
      id: "x",
      type: "TRANSFER_IN",
      symbol: "ACME",
      date: "2026-03-15",
      quantity: 12.5,
      unitPrice: 50,
      comment: null,
    });
  });

  it("listActivities reads every page", async () => {
    const stored = Array.from({ length: 1200 }, (_, i) => host({ id: `a${i}` }));
    expect(await listActivities(fakeApi(stored), TXN.id, "ACME")).toHaveLength(1200);
  });

  it("logDeliveries imports external TRANSFER_IN rows and links ids by sourceRecordId", async () => {
    const api = fakeApi();
    const r = await logDeliveries(api, TXN, [row("v1", "2026-03-15", 70), row("v2", "2026-06-15", 35)], "equity-comp");
    expect(api.imported[0]).toMatchObject({ accountId: "acc-t", currency: "USD", activityType: "TRANSFER_IN", isExternal: true, sourceRecordId: "v1", quantity: 70, unitPrice: 50, quoteCcy: "USD", instrumentType: "EQUITY" });
    expect(r.map((x) => [x.sourceRecordId, x.activityId, x.error])).toEqual([
      ["v1", "new-0", null],
      ["v2", "new-1", null],
    ]);
  });

  it("logDeliveries writes a SELL with fee, proceeds and the lot note, not as an external transfer", async () => {
    const api = fakeApi();
    const sell: ActivityPlanRow = { sourceRecordId: "sell-x", activityType: "SELL", symbol: "ACME", date: "2026-12-01", quantity: 10, unitPrice: 60, isExternal: false, fee: 5, amount: 595, lotKeys: ["rsu:v1"], comment: "lot:RSU:2026-03-15=10" };
    const r = await logDeliveries(api, TXN, [sell], "equity-comp");
    expect(api.imported[0]).toMatchObject({ activityType: "SELL", isExternal: false, quantity: 10, unitPrice: 60, fee: 5, amount: 595, comment: "lot:RSU:2026-03-15=10" });
    expect(r[0]!.activityId).toBe("new-0");
  });

  it("logDeliveries links a row skipped as already imported to the stored activity", async () => {
    const api = fakeApi([host({ id: "old-1", sourceRecordId: storedRecordId("equity-comp", "v1") })]);
    const r = await logDeliveries(api, TXN, [row("v1", "2026-03-15", 70), row("v2", "2026-06-15", 35)], "equity-comp");
    expect(r.map((x) => [x.sourceRecordId, x.activityId, x.error])).toEqual([
      ["v1", "old-1", null],
      ["v2", "new-1", null],
    ]);
  });

  it("logDeliveries writes nothing when validation fails, and refuses HOLDINGS accounts", async () => {
    const api = fakeApi();
    api.checkImport = vi.fn(async () => [{ isValid: true }, { isValid: false, errors: { symbol: ["Unknown symbol"] } }]);
    const r = await logDeliveries(api, TXN, [row("v1", "2026-03-15", 70), row("v2", "2026-06-15", 35)], "equity-comp");
    expect(api.import).not.toHaveBeenCalled();
    expect(r.map((x) => x.error)).toEqual(["Not written: another row failed validation", "symbol: Unknown symbol"]);
    await expect(logDeliveries(api, HOLD, [row("v1", "2026-03-15", 70)], "equity-comp")).rejects.toThrow("transactions mode");
  });

  it("writeLotNote sends the trade fields back unchanged and replaces an old note", async () => {
    const api = fakeApi();
    const sell = host({ id: "s1", activityType: "SELL", quantity: "40", unitPrice: "80", fee: "1", comment: "Q1 sale lot:RSU:2026-01-01=5" });
    await writeLotNote(api, sell, "lot:RSU:2026-03-15=40");
    expect(api.updates[0]).toEqual({
      id: "s1",
      accountId: "acc-t",
      activityType: "SELL",
      activityDate: "2026-03-15T00:00:00Z",
      quantity: "40",
      unitPrice: "80",
      amount: null,
      fee: "1",
      currency: "USD",
      comment: "Q1 sale lot:RSU:2026-03-15=40",
    });
  });
});
