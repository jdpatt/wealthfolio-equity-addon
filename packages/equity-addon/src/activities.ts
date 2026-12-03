/**
 * Activities adapter: the host's activities API <-> equity-core lots. Only these functions touch
 * Wealthfolio activities. Writes happen only when the owner clicks (the UI calls `logDeliveries` /
 * `writeLotNote` after a confirmation), only into a TRANSACTIONS account, and only for real shares.
 */
import { withLotNote, type AccountActivity, type ActivityPlanRow } from "equity-core";

export interface HostAccount {
  id: string;
  name: string;
  currency: string;
  isActive?: boolean;
  isArchived?: boolean;
  trackingMode: "TRANSACTIONS" | "HOLDINGS" | "NOT_SET";
}

/** Structural subset of `ActivityDetails` used here. */
export interface HostActivity {
  id: string;
  activityType: string;
  date: Date | string;
  quantity: string | number | null;
  unitPrice: string | number | null;
  amount?: string | number | null;
  fee?: string | number | null;
  currency: string;
  comment?: string | null;
  accountId: string;
  assetSymbol: string;
  sourceRecordId?: string;
}

export interface ImportRow {
  accountId: string;
  currency: string;
  activityType: "TRANSFER_IN" | "SELL";
  date: string;
  symbol: string;
  quantity: number;
  unitPrice: number;
  fee?: number;
  amount?: number;
  isExternal: boolean;
  sourceRecordId: string;
  comment: string;
  metadata: Record<string, unknown>;
  isValid: true;
  isDraft: false;
}

export type CheckedRow = { errors?: Record<string, string[]> | null; isValid?: boolean } & Record<string, unknown>;

export interface ActivitiesApi {
  search(page: number, pageSize: number, filters: { accountIds?: string | string[]; activityTypes?: string | string[]; symbol?: string }, keyword: string): Promise<{ data: HostActivity[]; meta: { totalRowCount: number } }>;
  /** Returns the rows with the asset resolved (assetId, exchangeMic, quoteCcy, instrumentType, ...). */
  checkImport(rows: ImportRow[]): Promise<CheckedRow[]>;
  import(rows: (ImportRow | CheckedRow)[]): Promise<{ persistedRows?: { index: number; activityId: string }[]; activities: { id?: string | null; sourceRecordId?: string; errors?: Record<string, string[]> }[]; summary: { imported: number; duplicates: number; skipped: number; success: boolean } }>;
  update(a: Record<string, unknown>): Promise<unknown>;
}

const PAGE = 500;

/** Accounts the addon may write to: active, not archived, transactions mode. */
export const writableAccounts = (accounts: readonly HostAccount[]): HostAccount[] =>
  accounts.filter((a) => a.trackingMode === "TRANSACTIONS" && a.isActive !== false && a.isArchived !== true);

/**
 * Local calendar day of a host activity date. The host stores an imported `YYYY-MM-DD` as local
 * midnight in UTC (`2026-11-02T05:00:00+00:00` at UTC-5), so the UTC slice is the wrong day east of UTC.
 */
export function isoDay(d: Date | string): string {
  if (typeof d === "string" && /^\d{4}-\d{2}-\d{2}$/.test(d)) return d;
  const t = new Date(d);
  return `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, "0")}-${String(t.getDate()).padStart(2, "0")}`;
}

const num = (v: string | number | null | undefined): number => (v == null || v === "" ? 0 : Number(v));

export function toAccountActivity(a: HostActivity): AccountActivity {
  return {
    id: a.id,
    type: a.activityType,
    symbol: a.assetSymbol.toUpperCase(),
    date: isoDay(a.date),
    quantity: num(a.quantity),
    unitPrice: num(a.unitPrice),
    comment: a.comment ?? null,
    // Wealthfolio records a split's ratio as its amount.
    ...(a.activityType === "SPLIT" ? { ratio: num(a.amount) } : {}),
  };
}

/** Every activity of `symbol` in the account (all pages). */
export async function listActivities(api: ActivitiesApi, accountId: string, symbol: string): Promise<HostActivity[]> {
  const out: HostActivity[] = [];
  for (let page = 0; ; page++) {
    const r = await api.search(page, PAGE, { accountIds: [accountId], symbol }, "");
    out.push(...r.data);
    if (r.data.length < PAGE || out.length >= r.meta.totalRowCount) return out;
  }
}

/** The stored form of our import id (`sourceRecordId`), per the SDK: `addon:<addon id>:<id>`. */
export const storedRecordId = (addonId: string, id: string): string => `addon:${addonId}:${id}`;

export function importRows(plan: readonly ActivityPlanRow[], account: HostAccount): ImportRow[] {
  return plan.map((r) => ({
    accountId: account.id,
    currency: account.currency,
    activityType: r.activityType,
    date: r.date,
    symbol: r.symbol,
    quantity: r.quantity,
    unitPrice: r.unitPrice,
    ...(r.fee != null ? { fee: r.fee } : {}),
    ...(r.amount != null ? { amount: r.amount } : {}),
    isExternal: r.isExternal,
    sourceRecordId: r.sourceRecordId,
    comment: r.comment,
    metadata: { lotKeys: r.lotKeys },
    isValid: true,
    isDraft: false,
  }));
}

export interface LogResult {
  sourceRecordId: string;
  lotKeys: string[];
  /** The Wealthfolio activity now recording these lots (new, or the one already imported). */
  activityId: string | null;
  error: string | null;
}

const errText = (e: Record<string, string[]> | null | undefined) =>
  e && Object.keys(e).length ? Object.entries(e).map(([k, v]) => `${k}: ${v.join(", ")}`).join("; ") : null;

/**
 * Imports the plan into `account` (TRANSACTIONS only). Validates first with checkImport and writes
 * nothing if any row fails. The checked rows are what gets imported: import does not resolve the asset
 * itself and rejects rows without instrumentType/quoteCcy (scratch probe, 2026-12-03). New rows' ids come
 * from `persistedRows`; a row skipped as already imported is found by its `sourceRecordId`, so it still links.
 * The host does NOT treat a hand-entered activity with the same values as a duplicate: callers must offer
 * link candidates before logging.
 */
export async function logDeliveries(api: ActivitiesApi, account: HostAccount, plan: readonly ActivityPlanRow[], addonId: string): Promise<LogResult[]> {
  if (account.trackingMode !== "TRANSACTIONS") throw new Error(`${account.name} is not in transactions mode`);
  if (plan.length === 0) return [];
  const rows = importRows(plan, account);
  const checked = await api.checkImport(rows);
  const bad = checked.map((c, i) => [i, errText(c.errors)] as const).filter(([, e]) => e);
  if (bad.length) return plan.map((r, i) => ({ sourceRecordId: r.sourceRecordId, lotKeys: r.lotKeys, activityId: null, error: bad.find(([j]) => j === i)?.[1] ?? "Not written: another row failed validation" }));

  const res = await api.import(checked.map((c, i) => ({ ...rows[i]!, ...c })));
  const ids = new Map((res.persistedRows ?? []).map((p) => [p.index, p.activityId]));
  if (ids.size < plan.length) {
    const byRecord = new Map<string, string>();
    for (const sym of new Set(plan.map((r) => r.symbol)))
      for (const a of await listActivities(api, account.id, sym)) if (a.sourceRecordId) byRecord.set(a.sourceRecordId, a.id);
    plan.forEach((r, i) => {
      const id = byRecord.get(storedRecordId(addonId, r.sourceRecordId));
      if (!ids.has(i) && id) ids.set(i, id);
    });
  }
  return plan.map((r, i) => {
    const id = ids.get(i) ?? null;
    return { sourceRecordId: r.sourceRecordId, lotKeys: r.lotKeys, activityId: id, error: id ? null : errText(res.activities[i]?.errors) ?? "Not found after import" };
  });
}

/**
 * Writes a lot note into a SELL's comment (owner click only). Every value field is sent back unchanged,
 * so the update cannot alter the trade; an existing lot note is replaced, other comment text is kept.
 */
export async function writeLotNote(api: ActivitiesApi, a: HostActivity, note: string): Promise<void> {
  await api.update({
    id: a.id,
    accountId: a.accountId,
    activityType: a.activityType,
    activityDate: a.date,
    quantity: a.quantity,
    unitPrice: a.unitPrice,
    amount: a.amount ?? null,
    fee: a.fee ?? null,
    currency: a.currency,
    comment: withLotNote(a.comment, note),
  });
}
