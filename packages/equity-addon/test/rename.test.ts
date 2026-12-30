import { describe, expect, it } from "vitest";
import { DEFAULT_SETTINGS, EquityRepository, forecastVestEvent, normalizeActivity, symbolsByTicker, type AccountActivity, type Award } from "equity-core";
import { accountParts, joinViews, recordsByAccount } from "../src/accountViews";
import { makeKv } from "../src/kv";
import type { Runtime } from "../src/runtime";
import { createActions } from "../src/store";
import { MemoryStorage } from "./helpers";

// SYNTHETIC data: "OLD" became "NEW" in Wealthfolio after a split; the first deposit and the split stay under OLD.
const award = (id: string): Award => ({
  id,
  symbol: "OLD",
  grantDate: "2024-01-01",
  totalShares: 20,
  notes: "",
  vests: [{ ...forecastVestEvent({ id: `${id}v`, vestDate: "2025-03-01", shares: 20 }, 50, 0, "nearest"), status: "confirmed", actualShares: 20, actualFmv: 50, actualSharesWithheld: 0, activityIds: [`${id}d`] }],
});
const act = (id: string, type: string, date: string, quantity: number, ratio?: number): AccountActivity => ({ id, type, symbol: "OLD", date, quantity, unitPrice: 100, ...(ratio ? { ratio } : {}) });
const ACTIVITIES = [act("ad", "TRANSFER_IN", "2025-03-01", 10), act("bd", "TRANSFER_IN", "2025-03-01", 10), act("sp", "SPLIT", "2025-06-01", 0, 2)];

async function setup(ticker = "OLD") {
  const activities = ACTIVITIES.map((a) => ({ ...a, symbol: ticker }));
  const repo = new EquityRepository(makeKv(new MemoryStorage()), { addonId: "equity-comp" });
  for (const id of ["a", "b"]) await repo.saveAward(award(id));
  await repo.saveSettings({ ...DEFAULT_SETTINGS, plans: [{ ...DEFAULT_SETTINGS.plans[0]!, accountId: "acc" }], splits: [{ symbol: "OLD", date: "2025-06-01", ratio: 2, activityId: "sp" }] });
  const actions = createActions({ repo } as unknown as Runtime, { load: async () => {}, refreshPrices: async () => {}, saved: () => {} });
  const view = async () => {
    const settings = await repo.getSettings();
    const data = { awards: await repo.listAwards(), offerings: [], sales: [] };
    const names = symbolsByTicker(data, settings.splits ?? [], activities);
    const rows = activities.map((a) => normalizeActivity({ ...a, symbol: names.get(a.symbol) ?? a.symbol }, settings.splits ?? []));
    return joinViews(accountParts(recordsByAccount(data, settings), () => rows, settings, () => 100, "2026-01-01"), settings);
  };
  return { repo, actions, view };
}

const clean = { staleLinks: [], partial: [], pending: [], newSplits: [], removedSplits: [] };

describe("a ticker change", () => {
  it.each(["OLD", "NEW"])("renames every record and the split in one save, with Wealthfolio's activities under %s", async (ticker) => {
    const { repo, actions, view } = await setup(ticker);
    // Award c has only a future vest: it has no lots.
    await repo.saveAward({ ...award("c"), vests: [forecastVestEvent({ id: "cv", vestDate: "2027-03-01", shares: 20 }, 50, 0, "nearest")] });
    expect(await view()).toMatchObject(clean);
    await actions.saveAward({ ...(await repo.getAward("c"))!, symbol: "NEW" }, "OLD");
    expect(await view()).toMatchObject(clean);
    expect((await repo.listAwards()).map((a) => [a.symbol, a.vests[0]!.shares])).toEqual([["NEW", 20], ["NEW", 20], ["NEW", 20]]);
    expect((await repo.getSettings()).splits!.map((s) => s.symbol)).toEqual(["NEW"]);
  });
  it("a correction changes one record and nothing kept for the other stock", async () => {
    const { repo, actions, view } = await setup();
    await repo.saveSettings({ ...(await repo.getSettings()), manualPrices: { OLD: 5 } });
    await repo.saveAssetRefs({ OLD: { assetId: "id" } });
    for (const id of ["a", "b"]) await actions.saveAward({ ...award(id), symbol: "BETA", vests: [] });
    const s = await repo.getSettings();
    expect([s.splits!.map((x) => x.symbol), s.manualPrices, await repo.getAssetRefs()]).toEqual([["OLD"], { OLD: 5 }, { OLD: { assetId: "id" } }]);
    // No record has the split's symbol now; Wealthfolio still has it, so it isn't taken back.
    expect((await view()).removedSplits).toEqual([]);
  });
});
