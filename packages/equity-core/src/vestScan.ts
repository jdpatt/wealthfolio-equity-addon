import type { ISODate } from "./dates.js";
import type { VestEvent } from "./model.js";

const clone = (v: VestEvent): VestEvent => ({ ...v, activityIds: [...v.activityIds] });

/**
 * Marks forecast vests dated strictly before `today` as awaiting-confirmation.
 * Pure: returns new objects for every element; other statuses are untouched. Idempotent.
 */
export function scanVests(vests: readonly VestEvent[], today: ISODate): VestEvent[] {
  return vests.map((v) => {
    const c = clone(v);
    if (c.status === "forecast" && c.vestDate < today) c.status = "awaiting-confirmation";
    return c;
  });
}

export const countAwaiting = (vests: readonly VestEvent[]): number =>
  vests.filter((v) => v.status === "awaiting-confirmation").length;

export interface VestActuals {
  shares?: number;
  fmv?: number;
  sharesWithheld?: number;
  activityIds?: readonly string[];
}

/**
 * Confirms a vest with actuals. Omitted actuals fall back to existing actuals, then estimates.
 * activityIds are unioned (order-preserving, de-duplicated), so confirming the same input
 * twice yields a deeply equal result and never duplicates ids.
 */
export function confirmVest(vest: VestEvent, actuals: VestActuals = {}): VestEvent {
  const ids: string[] = [];
  for (const id of [...vest.activityIds, ...(actuals.activityIds ?? [])]) if (!ids.includes(id)) ids.push(id);
  return {
    ...vest,
    status: "confirmed",
    actualShares: actuals.shares ?? vest.actualShares ?? vest.shares,
    actualFmv: actuals.fmv ?? vest.actualFmv ?? vest.estFmv,
    actualSharesWithheld: actuals.sharesWithheld ?? vest.actualSharesWithheld ?? vest.estSharesWithheld,
    activityIds: ids,
  };
}

/** "Not yet" snooze is a no-op by design; skipping is explicit. */
export function skipVest(vest: VestEvent): VestEvent {
  return { ...clone(vest), status: "skipped" };
}
