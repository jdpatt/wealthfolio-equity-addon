/**
 * Boot logic, independent of the host context so it can be tested with fakes:
 * scan vests with today's local date, persist what changed, and count awaiting vests.
 */
import { scanVests, type Award, type EquityRepository, type ISODate } from "equity-core";
import { describeError, needsInput, sidebarLabel, toastMessage } from "./viewModel";

export interface BootResult {
  ok: boolean;
  /** Awaiting-confirmation vests that are not snoozed. */
  awaiting: number;
  label: string;
  /** Toast text when awaiting > 0, else null. */
  toast: string | null;
  error: string | null;
  awards: number;
}

type BootRepo = Pick<EquityRepository, "listAwards" | "saveAward">;

export async function runBoot(repo: BootRepo, today: ISODate, log: (msg: string) => void = () => {}): Promise<BootResult> {
  try {
    const awards = await repo.listAwards();
    const scanned: Award[] = [];
    for (const award of awards) {
      const vests = scanVests(award.vests, today);
      const changed = JSON.stringify(vests) !== JSON.stringify(award.vests);
      const next = changed ? { ...award, vests } : award;
      if (changed) await repo.saveAward(next);
      scanned.push(next);
    }
    const awaiting = needsInput(scanned, today).length;
    return { ok: true, awaiting, label: sidebarLabel(awaiting), toast: awaiting > 0 ? toastMessage(awaiting) : null, error: null, awards: awards.length };
  } catch (e) {
    const error = describeError(e);
    log(`equity boot failed: ${error}`);
    return { ok: false, awaiting: 0, label: sidebarLabel(0), toast: null, error, awards: 0 };
  }
}
