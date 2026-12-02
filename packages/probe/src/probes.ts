import type { AddonContext, Account, Holding } from "@wealthfolio/addon-sdk";
import { ADDON_ID, ROUTE_PATH, VARIANT } from "./variant";
import { KEY_BOOTS, STORAGE_CAP_BYTES, clip, envelopeBytes, errInfo, readJson, type ProbeResult } from "./store";

export const SCRATCH_PREFIX = "SCRATCH-";
export const isScratchName = (n: string | undefined | null) => !!n && n.startsWith(SCRATCH_PREFIX);

export async function timed(
  probe: string,
  label: string | undefined,
  fn: () => Promise<unknown>,
): Promise<ProbeResult> {
  const t0 = performance.now();
  const base = { probe, label, variant: VARIANT, timestamp: new Date().toISOString() };
  try {
    const data = await fn();
    return { ...base, durationMs: Math.round(performance.now() - t0), ok: true, data: clip(data) };
  } catch (e) {
    return { ...base, durationMs: Math.round(performance.now() - t0), ok: false, error: errInfo(e) };
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// ---------- P1 / P2 / P3 ----------
export async function p1(ctx: AddonContext, bootedAt: string) {
  const boots = await readJson<unknown[]>(ctx, KEY_BOOTS, []);
  return { bootedAt, now: new Date().toISOString(), bootCount: boots.length, lastBoots: boots.slice(-5) };
}

export async function p2(ctx: AddonContext) {
  const out: Record<string, unknown> = {
    ctxKeys: Object.keys(ctx),
    apiKeys: Object.keys(ctx.api),
    hasCtxSidebar: typeof ctx.sidebar?.addItem,
    hasCtxRouter: typeof ctx.router?.add,
    hasApiUi: "ui" in (ctx.api as object),
    ownRoutePath: ROUTE_PATH,
  };
  const Dummy = () => null;
  try {
    ctx.router.add({ id: "probe-bad-ns", path: "/addons/some-other-addon/probe", component: Dummy });
    out.wrongNamespaceRoute = "ACCEPTED (no throw)";
  } catch (e) {
    out.wrongNamespaceRoute = errInfo(e);
  }
  try {
    ctx.router.add({ id: "probe-undeclared-id", path: `${ROUTE_PATH}/undeclared`, component: Dummy });
    out.undeclaredIdOwnNamespace = "ACCEPTED (no throw)";
  } catch (e) {
    out.undeclaredIdOwnNamespace = errInfo(e);
  }
  return out;
}

let relabelCount = 2;
export async function p3Relabel(ctx: AddonContext) {
  relabelCount += 1;
  const label = `Probe ${VARIANT.toUpperCase()} (${relabelCount})`;
  ctx.sidebar.addItem({ id: ADDON_ID, label, icon: "puzzle-piece", route: ROUTE_PATH, order: 900 });
  return { relabeledTo: label, note: "Look at the sidebar: did the label change live?" };
}
export async function p3Toast(ctx: AddonContext) {
  ctx.api.toast.info(`probe-${VARIANT} toast test at ${new Date().toLocaleTimeString()}`);
  return { toast: "fired", badgeApi: "none exists in SDK types (sdk-facts C7)" };
}

// ---------- shared data helpers ----------
export async function allHoldings(ctx: AddonContext, accounts: Account[]) {
  const rows: Holding[] = [];
  for (const a of accounts) {
    try {
      rows.push(...(await ctx.api.portfolio.getHoldings(a.id)));
    } catch {
      /* skip */
    }
  }
  return rows;
}

// ---------- P4 ----------
function quoteBrief(q: { timestamp?: unknown; close?: number; currency?: string; dataSource?: string } | undefined) {
  return q ? { timestamp: q.timestamp, close: q.close, currency: q.currency, dataSource: q.dataSource } : null;
}

export async function p4(ctx: AddonContext, accounts: Account[], bogusId: string) {
  const out: Record<string, unknown> = {};
  const held = (await allHoldings(ctx, accounts)).filter((h) => h.holdingType === "security" && h.instrument?.id);
  out.securityHoldingsFound = held.length;
  const pick = held[0];
  if (pick) {
    const id = pick.instrument!.id;
    const t0 = performance.now();
    const hist = await ctx.api.quotes.getHistory(id);
    const ts = (i: number) => new Date(hist[i].timestamp as unknown as string).getTime();
    out.heldAsset = {
      assetId: id,
      symbol: pick.instrument!.symbol,
      holdingCurrency: pick.localCurrency,
      holdingPrice: pick.price,
      length: hist.length,
      elapsedMs: Math.round(performance.now() - t0),
      first: quoteBrief(hist[0]),
      last: quoteBrief(hist[hist.length - 1]),
      orderingNote: "sdk-facts C1 says newest first; firstIsNewer=true confirms",
      firstIsNewer: hist.length > 1 ? ts(0) > ts(hist.length - 1) : null,
    };
  } else {
    out.heldAsset = "no security holdings found in any account";
  }
  try {
    const t0 = performance.now();
    const r = await ctx.api.quotes.getHistory(bogusId);
    out.bogusId = { id: bogusId, result: "returned", length: r.length, elapsedMs: Math.round(performance.now() - t0) };
  } catch (e) {
    out.bogusId = { id: bogusId, threw: errInfo(e) };
  }
  return out;
}

// ---------- P5 ----------
function fnv(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16);
}
function payload(len: number): string {
  const unit = "0123456789abcdefghijklmnopqrstuvwxyz";
  let s = "";
  while (s.length < len) s += unit;
  return s.slice(0, len);
}
export const P5_INDEX = "probe:p5:index";
interface P5Entry {
  key: string;
  len: number;
  hash: string;
  envelope: number;
  writtenAt: string;
}

export function p5MaxLen(key = "probe:p5:max"): number {
  return STORAGE_CAP_BYTES - envelopeBytes(key, "");
}

export async function p5Write(ctx: AddonContext) {
  const maxLen = p5MaxLen();
  const plan: [string, number][] = [
    ["probe:p5:50k", 50_000],
    ["probe:p5:100k", 100_000],
    ["probe:p5:200k", 200_000],
    ["probe:p5:max", maxLen],
    ["probe:p5:maxplus1", maxLen + 1],
    ["probe:p5:300k", 300_000],
  ];
  const rows: Record<string, unknown>[] = [];
  const index: P5Entry[] = [];
  for (const [key, len] of plan) {
    const v = payload(len);
    const row: Record<string, unknown> = { key, len, envelope: envelopeBytes(key, v) };
    const t0 = performance.now();
    try {
      await ctx.api.storage.set(key, v);
      row.writeMs = Math.round(performance.now() - t0);
      const back = await ctx.api.storage.get(key);
      row.readBackLen = back?.length ?? null;
      row.verified = back === v;
      index.push({ key, len, hash: fnv(v), envelope: row.envelope as number, writtenAt: new Date().toISOString() });
    } catch (e) {
      row.writeError = errInfo(e);
    }
    rows.push(row);
  }
  await ctx.api.storage.set(P5_INDEX, JSON.stringify(index));
  const keyTests: Record<string, unknown> = {};
  for (const k of ["probe:p5:ok.key_1-x", "probe:p5:bad key", "probe:p5:bad/slash", "x".repeat(128), "x".repeat(129), ""]) {
    const name = JSON.stringify(k.length > 40 ? `len${k.length}` : k);
    try {
      await ctx.api.storage.set(k, "1");
      keyTests[name] = "accepted";
      await ctx.api.storage.delete(k);
    } catch (e) {
      keyTests[name] = errInfo(e);
    }
  }
  return { computedMaxValueLen: maxLen, overheadBytes: envelopeBytes("probe:p5:max", ""), rows, keyTests };
}

export async function p5Verify(ctx: AddonContext) {
  const index = await readJson<P5Entry[]>(ctx, P5_INDEX, []);
  if (!index.length) return { status: "NO INDEX FOUND: p5 data absent (expected after uninstall)", entries: 0 };
  const rows = [];
  for (const e of index) {
    const v = await ctx.api.storage.get(e.key);
    rows.push({
      key: e.key,
      expectedLen: e.len,
      foundLen: v?.length ?? null,
      hashOk: v != null && fnv(v) === e.hash,
      writtenAt: e.writtenAt,
    });
  }
  return { status: "index found", entries: index.length, rows };
}

export async function p5Clean(ctx: AddonContext) {
  const index = await readJson<P5Entry[]>(ctx, P5_INDEX, []);
  for (const e of index) await ctx.api.storage.delete(e.key);
  await ctx.api.storage.delete(P5_INDEX);
  return { deleted: index.length + 1 };
}

// ---------- P6 ----------
export async function p6Read(ctx: AddonContext) {
  const goals = await ctx.api.goals.getAll();
  const out = [];
  for (const g of goals) {
    let funding: unknown;
    try {
      funding = await ctx.api.goals.getFunding(g.id);
    } catch (e) {
      funding = { error: errInfo(e) };
    }
    out.push({ goal: g, funding });
  }
  return { goalCount: goals.length, goals: out };
}

export async function p6SaveFunding(
  ctx: AddonContext,
  goal: { id: string; title: string },
  accountId: string,
  sharePercent: number,
) {
  if (!isScratchName(goal.title)) throw new Error(`Refusing write: goal "${goal.title}" does not start with ${SCRATCH_PREFIX}`);
  const before = await ctx.api.goals.getFunding(goal.id);
  const saved = await ctx.api.goals.saveFunding(goal.id, [
    ...before,
    { id: "", goalId: goal.id, accountId, sharePercent },
  ]);
  const after = await ctx.api.goals.getFunding(goal.id);
  return { before, saved, after, note: "Now open the goal/retirement projection in the app and see if it reacted." };
}

// ---------- P7 ----------
function shapeOf(v: unknown, depth = 0): unknown {
  if (v === null) return "null";
  if (Array.isArray(v)) return depth > 3 ? "array" : { array: v.length, first: v.length ? shapeOf(v[0], depth + 1) : null };
  if (typeof v === "object") {
    if (depth > 3) return "object";
    return Object.fromEntries(Object.entries(v as object).slice(0, 25).map(([k, x]) => [k, shapeOf(x, depth + 1)]));
  }
  return typeof v === "string" ? `string:${v.slice(0, 30)}` : typeof v === "number" ? `number:${v}` : typeof v;
}
export async function p7(ctx: AddonContext) {
  const r = await ctx.api.portfolio.getIncomeSummary();
  return {
    count: r.length,
    periods: r.map((x) => x.period),
    topLevelKeys: r[0] ? Object.keys(r[0]) : [],
    byTypeKeys: r.map((x) => ({ period: x.period, keys: Object.keys(x.byType ?? {}) })),
    totals: r.map((x) => ({ period: x.period, totalIncome: x.totalIncome, currency: x.currency })),
    shape: shapeOf(r),
    perAccountSplitNote: "getIncomeSummary takes no account arg; check whether any account field exists in shape",
  };
}

// ---------- P9 / snapshot ----------
export interface Snapshot {
  label: string;
  accountId: string;
  holdings: Record<string, unknown>[];
  performanceSimple: unknown;
  performanceSummary: unknown;
  activities: { count: number; rows: Record<string, unknown>[] };
}

export async function snapshotState(ctx: AddonContext, accountId: string, label: string): Promise<Snapshot> {
  const holdings = await ctx.api.portfolio.getHoldings(accountId);
  const performanceSimple = await ctx.api.performance.calculateAccountsSimple([accountId]);
  let performanceSummary: unknown;
  try {
    performanceSummary = await ctx.api.performance.calculateSummary({ itemType: "account", itemId: accountId });
  } catch (e) {
    performanceSummary = { error: errInfo(e) };
  }
  const acts = await ctx.api.activities.getAll(accountId);
  const loc = (x: unknown) => (x && typeof x === "object" && "local" in x ? (x as { local: number }).local : x);
  return {
    label,
    accountId,
    holdings: holdings.map((h) => ({
      type: h.holdingType,
      symbol: h.instrument?.symbol ?? "CASH",
      qty: h.quantity,
      costBasis: loc(h.costBasis),
      marketValue: loc(h.marketValue),
      unrealized: loc(h.unrealizedGain),
      realized: loc(h.realizedGain),
      totalReturn: loc(h.totalReturn),
      lots: h.lots?.length ?? 0,
    })),
    performanceSimple,
    performanceSummary,
    activities: {
      count: acts.length,
      rows: acts.slice(-15).map((a) => ({
        id: a.id, type: a.activityType, subtype: a.subtype, date: a.date, sym: a.assetSymbol,
        qty: a.quantity, price: a.unitPrice, amount: a.amount, fee: a.fee,
      })),
    },
  };
}

export function diffSnapshots(a: Snapshot, b: Snapshot) {
  const key = (h: Record<string, unknown>) => `${h.type}:${h.symbol}`;
  const am = new Map(a.holdings.map((h) => [key(h), h]));
  const changes: unknown[] = [];
  for (const h of b.holdings) {
    const o = am.get(key(h));
    if (!o) {
      changes.push({ holding: key(h), added: h });
      continue;
    }
    for (const f of ["qty", "costBasis", "marketValue", "unrealized", "realized", "totalReturn", "lots"]) {
      if (o[f] !== h[f]) changes.push({ holding: key(h), field: f, from: o[f], to: h[f] });
    }
    am.delete(key(h));
  }
  for (const [k, v] of am) changes.push({ holding: k, removed: v });
  return {
    from: a.label,
    to: b.label,
    holdingChanges: changes,
    activityCount: [a.activities.count, b.activities.count],
    performanceSimple: [a.performanceSimple, b.performanceSimple],
    performanceSummary: [a.performanceSummary, b.performanceSummary],
  };
}

// ---------- P8 ----------
export type P8Candidate = "buy0" | "transfer_in_external" | "transfer_in_internal" | "adjustment" | "buy_plus_deposit";
export const P8_CANDIDATES: { id: P8Candidate; label: string }[] = [
  { id: "buy0", label: "(a) BUY qty 1 at 0 cost" },
  { id: "transfer_in_external", label: "(b) security TRANSFER_IN, is_external=true" },
  { id: "transfer_in_internal", label: "(b2) security TRANSFER_IN, internal (no flag)" },
  { id: "adjustment", label: "(c) ADJUSTMENT qty 1" },
  { id: "buy_plus_deposit", label: "(d) BUY + matching DEPOSIT" },
];

export async function p8Run(
  ctx: AddonContext,
  cand: P8Candidate,
  account: Account,
  holding: Holding,
  price: number,
  settleMs = 3000,
) {
  if (!isScratchName(account.name)) {
    throw new Error(`Refusing write: account "${account.name}" does not start with ${SCRATCH_PREFIX}`);
  }
  const inst = holding.instrument;
  if (!inst) throw new Error("holding has no instrument");
  const asset = { id: inst.id, symbol: inst.symbol };
  const currency = holding.localCurrency || account.currency;
  const date = new Date().toISOString();
  const tag = `probe-p8-${cand}`;
  const before = await snapshotState(ctx, account.id, `before ${cand}`);
  const created: unknown[] = [];
  const base = { accountId: account.id, activityDate: date, currency, comment: tag };
  if (cand === "buy0") {
    created.push(await ctx.api.activities.create({ ...base, activityType: "BUY", asset, quantity: 1, unitPrice: 0, fee: 0 }));
  } else if (cand === "transfer_in_external" || cand === "transfer_in_internal") {
    created.push(
      await ctx.api.activities.create({
        ...base,
        activityType: "TRANSFER_IN",
        asset,
        quantity: 1,
        unitPrice: 0,
        fee: 0,
        ...(cand === "transfer_in_external" ? { metadata: { flow: { is_external: true } } } : {}),
      }),
    );
  } else if (cand === "adjustment") {
    created.push(await ctx.api.activities.create({ ...base, activityType: "ADJUSTMENT", asset, quantity: 1, unitPrice: 0, amount: 0 }));
  } else {
    created.push(await ctx.api.activities.create({ ...base, activityType: "DEPOSIT", amount: price }));
    created.push(await ctx.api.activities.create({ ...base, activityType: "BUY", asset, quantity: 1, unitPrice: price, fee: 0 }));
  }
  await sleep(settleMs);
  const after = await snapshotState(ctx, account.id, `after ${cand}`);
  return {
    candidate: cand,
    createdIds: (created as { id?: string }[]).map((c) => c.id),
    createdRaw: created,
    diff: diffSnapshots(before, after),
    before,
    after,
  };
}

// ---------- P10 ----------
export async function p10(ctx: AddonContext) {
  const api = ctx.api as unknown as { settings: { get: () => Promise<unknown> } };
  try {
    const r = await api.settings.get();
    return { outcome: "UNEXPECTEDLY SUCCEEDED (undeclared settings.get)", keys: Object.keys((r ?? {}) as object) };
  } catch (e) {
    return {
      outcome: "threw (expected AddonPermissionDenied)",
      error: errInfo(e),
      note: "also watch for a host toast about missing permission",
    };
  }
}

export { ADDON_ID };
