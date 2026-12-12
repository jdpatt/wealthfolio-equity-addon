import type { ISODate } from "./dates.js";

export interface LeaveFilterResult<T> {
  included: T[];
  excluded: T[];
  /** The UI states "excludes N events". */
  excludedCount: number;
}

/** An event dated after the leave date (none without one). The leave date itself is not after. */
export const isAfterLeave = (date: ISODate, leaveDate: ISODate | null | undefined): boolean => !!leaveDate && date > leaveDate;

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
