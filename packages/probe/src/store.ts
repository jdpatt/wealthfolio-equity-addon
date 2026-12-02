import type { AddonContext } from "@wealthfolio/addon-sdk";
import { ADDON_ID, VARIANT } from "./variant";

export const KEY_BOOTS = "probe:boots";
export const KEY_RESULTS = "probe:results";
export const STORAGE_CAP_BYTES = 250_000;
const RESULTS_BUDGET = 235_000; // leave headroom under the cap
const MAX_ENTRY_CHARS = 12_000;

export interface ProbeResult {
  probe: string;
  label?: string;
  variant: string;
  timestamp: string;
  durationMs: number;
  ok: boolean;
  data?: unknown;
  error?: { name: string; message: string };
}

export function utf8Len(s: string): number {
  return new TextEncoder().encode(s).length;
}

/** Envelope the host measures: {"addon_id","key","value"} (sdk-facts C4). */
export function envelopeBytes(key: string, value: string): number {
  return utf8Len(JSON.stringify({ addon_id: ADDON_ID, key, value }));
}

export function errInfo(e: unknown): { name: string; message: string } {
  if (e instanceof Error) return { name: e.name, message: e.message };
  return { name: typeof e, message: String(e) };
}

/** Make data JSON-safe (Dates, undefined, cycles) and bounded in size. */
export function clip(data: unknown): unknown {
  let s: string;
  try {
    s = JSON.stringify(data, (_k, v) => (typeof v === "bigint" ? v.toString() : v)) ?? "null";
  } catch (e) {
    return { unserializable: String(e) };
  }
  if (s.length <= MAX_ENTRY_CHARS) return JSON.parse(s);
  return { truncated: true, originalChars: s.length, preview: s.slice(0, MAX_ENTRY_CHARS) };
}

export async function readJson<T>(ctx: AddonContext, key: string, fallback: T): Promise<T> {
  try {
    const raw = await ctx.api.storage.get(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

export async function appendBoot(ctx: AddonContext, rec: Record<string, unknown>) {
  const list = await readJson<Record<string, unknown>[]>(ctx, KEY_BOOTS, []);
  list.push(rec);
  await ctx.api.storage.set(KEY_BOOTS, JSON.stringify(list.slice(-20)));
}

export async function loadResults(ctx: AddonContext): Promise<ProbeResult[]> {
  return readJson<ProbeResult[]>(ctx, KEY_RESULTS, []);
}

export async function saveResults(ctx: AddonContext, results: ProbeResult[]): Promise<ProbeResult[]> {
  let list = results;
  let json = JSON.stringify(list);
  while (list.length > 1 && envelopeBytes(KEY_RESULTS, json) > RESULTS_BUDGET) {
    list = list.slice(Math.max(1, Math.ceil(list.length * 0.1)));
    json = JSON.stringify(list);
  }
  await ctx.api.storage.set(KEY_RESULTS, json);
  return list;
}

export function stamp() {
  return { variant: VARIANT, timestamp: new Date().toISOString() };
}
