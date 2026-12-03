import { describe, expect, it } from "vitest";
import { EquityRepository } from "equity-core";
import { runBoot } from "../src/boot";
import { makeKv } from "../src/kv";
import { previewImport } from "../src/viewModel";
import acme from "../fixtures/acme-demo.json?raw";
import vti from "../fixtures/vti-demo.json?raw";
import { MemoryStorage } from "./helpers";

const TODAY = "2026-12-02";
const load = (name: string) => (name.startsWith("acme") ? acme : vti);

describe.each([
  ["acme-demo.json", "ACME", 3],
  ["vti-demo.json", "VTI", 2],
])("fixture %s", (file, symbol, awaiting) => {
  it("previews and imports through the repository, then prompts for the past vests", async () => {
    const text = load(file);
    const preview = previewImport(text);
    expect(preview.ok).toBe(true);

    const repo = new EquityRepository(makeKv(new MemoryStorage()), { addonId: "equity-comp" });
    await repo.importAll(text, { mode: "replace" });
    const awards = await repo.listAwards();
    expect(awards.length).toBe(preview.awards);
    expect(awards.every((a) => a.symbol === symbol)).toBe(true);
    expect((await repo.listOfferings()).every((o) => o.symbol === symbol)).toBe(true);

    const boot = await runBoot(repo, TODAY);
    expect(boot.ok).toBe(true);
    expect(boot.awaiting).toBe(awaiting);
    expect(boot.label).toBe(`Equity (${awaiting})`);
  });

  it("round-trips through export", async () => {
    const repo = new EquityRepository(makeKv(new MemoryStorage()), { addonId: "equity-comp" });
    await repo.importAll(load(file));
    const again = previewImport(await repo.exportJson());
    expect(again).toMatchObject({ ok: true, awards: previewImport(load(file)).awards });
  });
});

it("acme has a manual price (unpriced issuer) and vti does not", () => {
  expect(JSON.parse(load("acme-demo.json")).settings.manualPrices).toEqual({ ACME: 45 });
  expect(JSON.parse(load("vti-demo.json")).settings.manualPrices).toEqual({});
});
