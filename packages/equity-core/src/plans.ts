/**
 * Plans: whose equity a record is, for a household with more than one person or employer. A plan has the
 * account its shares arrive in, its symbol, and its withholding and ESPP defaults. There is always at least one; a
 * record that names no plan, or one that no longer exists, belongs to the first.
 */
import type { EquityPlan, Settings } from "./model.js";

/** The part of an award or offering that says which plan it belongs to. */
export interface PlanRef {
  planId?: string;
}

type PlanSettings = Pick<Settings, "plans">;

/** Reading settings (`normalizeSettings`) guarantees it. */
export const firstPlan = (settings: PlanSettings): EquityPlan => settings.plans[0]!;

export const planOf = (rec: PlanRef, settings: PlanSettings): EquityPlan => settings.plans.find((p) => p.id === rec.planId) ?? firstPlan(settings);

/** The account a record's shares arrive in; null when its plan has none chosen. */
export const accountIdOf = (rec: PlanRef, settings: PlanSettings): string | null => planOf(rec, settings).accountId;
