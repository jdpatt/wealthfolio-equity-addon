/**
 * The addon's writes: storage updates, stock splits and Wealthfolio activities, each followed by a reload.
 * Not React: the page shell supplies how to reload, refresh prices and report a save.
 */
import {
  applyAllocation,
  applySplit,
  attachActivity,
  awardLabel,
  compareStrings,
  detachActivity,
  sameSplit,
  setCoverActivity,
  setNotTracked,
  toActivityBasis,
  wealthfolioTickers,
  yearOf,
  type ActivityPlanRow,
  type Award,
  type EsppOffering,
  type Settings,
  type StockSplit,
} from "equity-core";
import { logDeliveries } from "./activities";
import { refreshPricesFromRepo, type Runtime } from "./runtime";
import type { Actions } from "./ui/types";

export interface StoreHooks {
  /** Re-reads everything from storage and publishes it. */
  load(): Promise<unknown>;
  refreshPrices(): Promise<void>;
  /** A save the owner asked for went through. */
  saved(message: string): void;
}

type Records = { awards: Award[]; offerings: EsppOffering[] };

export function createActions(runtime: Runtime, hooks: StoreHooks): Actions {
  const { repo } = runtime;
  const afterWrite = async (refresh: boolean) => {
    await hooks.load();
    if (refresh) void hooks.refreshPrices();
  };
  /** Applies `fn` to the stored awards and offerings, saving only the records that changed. */
  const update = async (fn: (r: Records) => Records) => {
    const [awards0, offerings0] = await Promise.all([repo.listAwards(), repo.listOfferings()]);
    const next = fn({ awards: awards0, offerings: offerings0 });
    for (let i = 0; i < next.awards.length; i++) if (JSON.stringify(next.awards[i]) !== JSON.stringify(awards0[i])) await repo.saveAward(next.awards[i]!);
    for (let i = 0; i < next.offerings.length; i++) if (JSON.stringify(next.offerings[i]) !== JSON.stringify(offerings0[i])) await repo.saveOffering(next.offerings[i]!);
  };
  /** Rewrites awards, offerings and stored sales for a split (or its inverse). */
  const rescale = async (split: StockSplit) => {
    const out = applySplit({ awards: await repo.listAwards(), offerings: await repo.listOfferings(), sales: await repo.listSales() }, split);
    await update(() => ({ awards: out.awards, offerings: out.offerings }));
    if (out.sales.length) await repo.upsertSales(out.sales);
  };
  /** Adds (or removes) activity ids on the vests/purchases behind each lot key. */
  const attach = (links: readonly { lotKeys: readonly string[]; activityId: string }[], op = attachActivity) =>
    update((r) => links.reduce((acc, l) => op(acc.awards, acc.offerings, l.lotKeys, l.activityId), r));
  /** A planned row (today's shares, addon symbol) as Wealthfolio gets it: shares of its own date, current ticker. */
  const toWealthfolio = (settings: Settings) => (r: ActivityPlanRow) => ({
    ...toActivityBasis(r, settings.splits ?? []),
    symbol: wealthfolioTickers(settings.tickers, r.symbol)[0]!,
  });

  return {
    async applyLotChanges({ link = [], unlink = [], sales = [], covers = [] }) {
      if (link.length) await attach(link);
      if (covers.length) await update((r) => ({ ...r, awards: setCoverActivity(r.awards, covers) }));
      if (unlink.length) await attach(unlink, detachActivity);
      if (sales.length) await repo.upsertSales(sales);
      await afterWrite(false);
    },
    async logToWealthfolio(account, plan) {
      const results = await logDeliveries(runtime.activities, account, plan.map(toWealthfolio(await repo.getSettings())), runtime.addonId);
      // Deliveries link to their lots; a sell-to-cover SELL links to its vest's cover sale.
      await attach(results.filter((r, i) => r.activityId && !plan[i]!.coverOf).map((r) => ({ lotKeys: r.lotKeys, activityId: r.activityId! })));
      const covers = results.flatMap((r, i) => (r.activityId && plan[i]!.coverOf ? [{ vestId: plan[i]!.coverOf!, activityId: r.activityId }] : []));
      if (covers.length) await update((r) => ({ ...r, awards: setCoverActivity(r.awards, covers) }));
      await afterWrite(false);
      return results;
    },
    async sellInWealthfolio(account, row) {
      if (row.activityType !== "SELL" || row.lotKeys.length !== 1) throw new Error("A sale is written from one lot");
      const [r] = await logDeliveries(runtime.activities, account, [toWealthfolio(await repo.getSettings())(row)], runtime.addonId);
      if (!r?.activityId) throw new Error(`The sale was not written to ${account.name}: ${r?.error ?? "no activity returned"}`);
      const sale = { id: r.activityId, type: "SELL", symbol: row.symbol, date: row.date, quantity: row.quantity, unitPrice: row.unitPrice, comment: row.comment };
      await repo.upsertSales(applyAllocation(sale, [{ lotKey: row.lotKeys[0]!, shares: row.quantity }]));
      await afterWrite(false);
      return r.activityId;
    },
    async applySplit(split) {
      const settings = await repo.getSettings();
      const all = settings.splits ?? [];
      if (all.some((s) => sameSplit(s, split) && !s.undone)) throw new Error(`This ${split.symbol} split of ${split.date} is already applied`);
      const { undone: _u, ...active } = split;
      if (!active.recordOnly) await rescale(active);
      await repo.saveSettings({ ...settings, splits: [...all.filter((s) => !sameSplit(s, split)), active].sort((a, b) => compareStrings(a.date, b.date)) });
      await afterWrite(false);
    },
    async undoSplit(split) {
      const settings = await repo.getSettings();
      if (split.undone) return;
      if (!split.recordOnly) await rescale({ ...split, ratio: 1 / split.ratio });
      // Kept as undone, so a split Wealthfolio still has is not applied again automatically.
      await repo.saveSettings({ ...settings, splits: (settings.splits ?? []).map((s) => (sameSplit(s, split) ? { ...s, undone: true as const } : s)) });
      await afterWrite(false);
    },
    async forgetSplit(split) {
      const settings = await repo.getSettings();
      if (!split.undone && !split.recordOnly) await rescale({ ...split, ratio: 1 / split.ratio });
      await repo.saveSettings({ ...settings, splits: (settings.splits ?? []).filter((s) => !sameSplit(s, split)) });
      await afterWrite(false);
    },
    async setNotTracked(keys, on) {
      await update((r) => setNotTracked(r.awards, r.offerings, keys, on));
      await afterWrite(false);
    },
    async removeSale(sale) {
      await repo.deleteSale(yearOf(sale.sellDate), sale.id);
      await afterWrite(false);
    },
    async unmapSale(activityId, sellDate) {
      await repo.deleteSalesForActivity(activityId, sellDate);
      // A sell-to-cover sale stays (it is part of the vest); only its link to the SELL goes.
      await update((r) => ({
        ...r,
        awards: setCoverActivity(r.awards, r.awards.flatMap((a) => a.vests.filter((v) => v.sellToCover?.activityId === activityId).map((v) => ({ vestId: v.id, activityId: null })))),
      }));
      await afterWrite(false);
    },
    async saveAward(a) {
      await repo.saveAward(a);
      await afterWrite(true);
      hooks.saved(`Saved award ${awardLabel(a)}.`);
    },
    async deleteAward(id) {
      await repo.deleteAward(id);
      await afterWrite(false);
    },
    async saveOffering(o) {
      await repo.saveOffering(o);
      await afterWrite(true);
      hooks.saved(`Saved ESPP offering ${o.symbol} (${o.offeringDate}).`);
    },
    async deleteOffering(id) {
      await repo.deleteOffering(id);
      await afterWrite(false);
    },
    async saveSettings(s) {
      const before = await repo.getSettings();
      await repo.saveSettings(s);
      // A ticker changed: the price may come from another holding now.
      if (JSON.stringify(before.tickers ?? {}) !== JSON.stringify(s.tickers ?? {})) await refreshPricesFromRepo(repo, runtime.prices, runtime.log);
      else runtime.prices.reresolve(s.manualPrices);
      await afterWrite(false);
      hooks.saved("Settings saved.");
    },
    async replaceVest(awardId, vestId, next) {
      const award = await repo.getAward(awardId);
      if (!award) throw new Error(`Award ${awardId} no longer exists`);
      await repo.saveAward({ ...award, vests: award.vests.map((v) => (v.id === vestId ? next : v)) });
      await afterWrite(false);
    },
    async replacePurchase(offeringId, purchaseId, next) {
      const offering = await repo.getOffering(offeringId);
      if (!offering) throw new Error(`Offering ${offeringId} no longer exists`);
      await repo.saveOffering({ ...offering, purchases: offering.purchases.map((x) => (x.id === purchaseId ? next : x)) });
      await afterWrite(false);
    },
    async reload() {
      await afterWrite(true);
    },
    refreshPrices: hooks.refreshPrices,
  };
}
