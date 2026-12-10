import { createElement, type ReactElement } from "react";
import { renderToString } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { forecastVestEvent, EquityRepository, type Award, type VestEvent } from "equity-core";
import { runBoot } from "../src/boot";
import { createEnable } from "../src/addon";
import { makeKv } from "../src/kv";
import { sidebarLabel, snoozeVest, toastMessage } from "../src/viewModel";
import { MemoryStorage } from "./helpers";

const TODAY = "2026-12-02";
const vest = (id: string, d: string, over: Partial<VestEvent> = {}): VestEvent => ({ ...forecastVestEvent({ id, vestDate: d, shares: 10 }, 50, 22, "nearest"), ...over });
const award = (id: string, vests: VestEvent[]): Award => ({ id, symbol: "ACME", grantDate: "2025-01-01", totalShares: 100, notes: "", vests });

function setup() {
  const storage = new MemoryStorage();
  const repo = new EquityRepository(makeKv(storage), { addonId: "equity-comp" });
  return { storage, repo };
}

describe("labels", () => {
  it("formats the sidebar label and toast", () => {
    expect(sidebarLabel(0)).toBe("Equity");
    expect(sidebarLabel(3)).toBe("Equity (3)");
    expect(toastMessage(3)).toBe("3 equity vests need your input");
    expect(toastMessage(1)).toBe("1 equity vest needs your input");
  });
});

describe("runBoot", () => {
  it("is fine with empty storage", async () => {
    const { repo } = setup();
    const r = await runBoot(repo, TODAY);
    expect(r).toMatchObject({ ok: true, awaiting: 0, label: "Equity", toast: null, error: null });
  });

  it("marks past forecast vests awaiting, persists them, and counts them", async () => {
    const { repo } = setup();
    await repo.saveAward(award("a1", [vest("v1", "2026-11-01"), vest("v2", "2026-12-02"), vest("v3", "2027-01-01")]));
    const r = await runBoot(repo, TODAY);
    expect(r.awaiting).toBe(1);
    expect(r.label).toBe("Equity (1)");
    expect(r.toast).toBe("1 equity vest needs your input");
    const saved = (await repo.getAward("a1"))!;
    expect(saved.vests.map((v) => v.status)).toEqual(["awaiting-confirmation", "forecast", "forecast"]); // today itself is not past
  });

  it("does not rewrite awards that did not change", async () => {
    const { repo, storage } = setup();
    await repo.saveAward(award("a1", [vest("v1", "2027-01-01")]));
    const set = vi.spyOn(storage, "set");
    await runBoot(repo, TODAY);
    expect(set).not.toHaveBeenCalled();
  });

  it("respects snooze: snoozed vests are not counted until the snooze ends", async () => {
    const { repo } = setup();
    const past = { ...vest("v1", "2026-11-01"), status: "awaiting-confirmation" as const };
    await repo.saveAward(award("a1", [snoozeVest(past, TODAY), vest("v2", "2026-11-15")]));
    const r = await runBoot(repo, TODAY);
    expect(r.awaiting).toBe(1);
    const later = await runBoot(repo, "2026-12-09"); // snoozedUntil = 2026-12-09, not strictly after
    expect(later.awaiting).toBe(2);
  });

  it("does not count confirmed or skipped vests", async () => {
    const { repo } = setup();
    await repo.saveAward(award("a1", [vest("v1", "2026-01-01", { status: "confirmed" }), vest("v2", "2026-02-01", { status: "skipped" })]));
    expect((await runBoot(repo, TODAY)).awaiting).toBe(0);
  });

  it("reports an error instead of throwing when storage is corrupt", async () => {
    const { repo, storage } = setup();
    storage.map.set("eq:index", "{not json");
    const log = vi.fn();
    const r = await runBoot(repo, TODAY, log);
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/not valid JSON/);
    expect(r.label).toBe("Equity");
    expect(log).toHaveBeenCalled();
  });

  it("reports an error for a future schema version", async () => {
    const { repo, storage } = setup();
    storage.map.set("eq:index", JSON.stringify({ schemaVersion: 99 }));
    const r = await runBoot(repo, TODAY);
    expect(r.ok).toBe(false);
  });
});

// ------------------------------------------------------------------ enable() with a fake ctx
function fakeCtx(storage = new MemoryStorage()) {
  const calls = { sidebar: [] as { id: string; label: string; route?: string }[], routes: [] as { id?: string; path: string }[], toasts: [] as string[], errors: [] as string[] };
  let syncHandler: (() => void) | null = null;
  const unlisten = vi.fn();
  const unlistenPortfolio = vi.fn();
  const onDisable: (() => void)[] = [];
  const getHistory = vi.fn(async (_id: string) => [] as { timestamp: string; close: number }[]);
  const ctx = {
    sidebar: { addItem: (c: { id: string; label: string; route?: string }) => void calls.sidebar.push(c) },
    router: { add: (c: { id?: string; path: string }) => void calls.routes.push(c) },
    onDisable: (cb: () => void) => void onDisable.push(cb),
    ui: { root: {} },
    assets: {},
    api: {
      storage,
      logger: { info: () => {}, error: (m: string) => void calls.errors.push(m), warn: () => {}, debug: () => {}, trace: () => {} },
      toast: { info: (m: string) => void calls.toasts.push(m), error: (m: string) => void calls.toasts.push(`ERR ${m}`), success: () => {}, warning: () => {} },
      accounts: { getAll: async () => [{ id: "a1", name: "A", currency: "USD" }] },
      portfolio: { getHoldings: async (_id: string): Promise<{ instrument: { id: string; symbol: string } }[]> => [] },
      quotes: { getHistory },
      goals: { getAll: async () => [] },
      events: {
        portfolio: { onUpdateComplete: async () => unlistenPortfolio },
        market: {
          onSyncComplete: async (h: () => void) => {
            syncHandler = h;
            return unlisten;
          },
        },
      },
    },
  };
  return { ctx, calls, unlisten, unlistenPortfolio, onDisable, getHistory, fire: () => syncHandler?.() };
}

describe("enable() with a fake ctx", () => {
  const enable = createEnable(() => TODAY);

  it("registers route + plain sidebar item and no toast for empty storage", async () => {
    const f = fakeCtx();
    await enable(f.ctx as never);
    expect(f.calls.routes).toEqual([expect.objectContaining({ id: "equity-comp", path: "/addons/equity-comp" })]);
    expect(f.calls.sidebar).toEqual([expect.objectContaining({ id: "equity-comp", label: "Equity", route: "/addons/equity-comp" })]);
    expect(f.calls.toasts).toEqual([]);
  });

  it("labels the sidebar 'Equity (N)' and toasts when vests await", async () => {
    const storage = new MemoryStorage();
    const repo = new EquityRepository(makeKv(storage), { addonId: "equity-comp" });
    await repo.saveAward(award("a1", [vest("v1", "2026-10-01"), vest("v2", "2026-11-01"), vest("v3", "2027-01-01")]));
    const f = fakeCtx(storage);
    await enable(f.ctx as never);
    expect(f.calls.sidebar.at(-1)!.label).toBe("Equity (2)");
    expect(f.calls.toasts).toEqual(["2 equity vests need your input"]);
  });

  it("opens the page already hidden when the eye toggle was left on (no flash of values)", async () => {
    const storage = new MemoryStorage();
    await makeKv(storage).set("eq:ui:hideValues", "true");
    const f = fakeCtx(storage);
    await enable(f.ctx as never);
    const Page = (f.calls.routes[0] as unknown as { component: () => ReactElement }).component;
    const out = renderToString(createElement(Page));
    expect(out).toContain('aria-label="Show values"');
    expect(out).not.toContain('aria-label="Hide values"');
  });

  it("does not count a snoozed vest in the label", async () => {
    const storage = new MemoryStorage();
    const repo = new EquityRepository(makeKv(storage), { addonId: "equity-comp" });
    await repo.saveAward(award("a1", [snoozeVest({ ...vest("v1", "2026-10-01"), status: "awaiting-confirmation" }, TODAY)]));
    const f = fakeCtx(storage);
    await enable(f.ctx as never);
    expect(f.calls.sidebar.at(-1)!.label).toBe("Equity");
    expect(f.calls.toasts).toEqual([]);
  });

  it("does not throw on corrupt storage; still registers the page and shows an error toast", async () => {
    const storage = new MemoryStorage();
    storage.map.set("eq:index", "}}}");
    const f = fakeCtx(storage);
    await expect(enable(f.ctx as never)).resolves.toBeUndefined();
    expect(f.calls.routes).toHaveLength(1);
    expect(f.calls.sidebar.at(-1)!.label).toBe("Equity");
    expect(f.calls.toasts[0]).toMatch(/^ERR Equity: could not read stored data/);
  });

  it("refreshes prices on market sync and unsubscribes on disable", async () => {
    const storage = new MemoryStorage();
    const repo = new EquityRepository(makeKv(storage), { addonId: "equity-comp" });
    await repo.saveAward(award("a1", [vest("v1", "2027-01-01")]));
    const f = fakeCtx(storage);
    f.ctx.api.portfolio.getHoldings = async () => [{ instrument: { id: "inst", symbol: "ACME" } }];
    await enable(f.ctx as never);
    f.fire();
    await vi.waitFor(() => expect(f.getHistory).toHaveBeenCalledWith("inst"));
    expect(f.onDisable).toHaveLength(1);
    f.onDisable[0]!();
    expect(f.unlisten).toHaveBeenCalledTimes(1);
    expect(f.unlistenPortfolio).toHaveBeenCalledTimes(1);
    const n = f.calls.sidebar.length;
    f.fire();
    await new Promise((r) => setTimeout(r, 20));
    expect(f.getHistory).toHaveBeenCalledTimes(1); // disposed: no further refresh
    expect(f.calls.sidebar.length).toBe(n);
  });
});
