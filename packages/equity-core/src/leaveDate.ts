import type { ISODate } from "./dates.js";
import type { EsppPurchase, VestEvent } from "./model.js";

export interface LeaveFilterResult<T> {
  included: T[];
  excluded: T[];
  /** The UI states "excludes N events". */
  excludedCount: number;
}

/**
 * Keeps items dated ON OR BEFORE the leave date (an event on the leave date itself is included).
 * A null/undefined leave date excludes nothing. Order is preserved; input is not mutated.
 */
export function filterByLeaveDate<T>(
  items: readonly T[],
  dateOf: (item: T) => ISODate,
  leaveDate: ISODate | null | undefined,
): LeaveFilterResult<T> {
  if (leaveDate == null) return { included: [...items], excluded: [], excludedCount: 0 };
  const included: T[] = [];
  const excluded: T[] = [];
  for (const it of items) (dateOf(it) <= leaveDate ? included : excluded).push(it);
  return { included, excluded, excludedCount: excluded.length };
}

export const filterVestsByLeaveDate = (vests: readonly VestEvent[], leaveDate: ISODate | null | undefined) =>
  filterByLeaveDate(vests, (v) => v.vestDate, leaveDate);

export const filterPurchasesByLeaveDate = (purchases: readonly EsppPurchase[], leaveDate: ISODate | null | undefined) =>
  filterByLeaveDate(purchases, (p) => p.purchaseDate, leaveDate);
