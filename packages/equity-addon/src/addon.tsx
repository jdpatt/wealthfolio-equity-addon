import type { AddonContext, AddonEnableFunction } from "@wealthfolio/addon-sdk";
import { EquityRepository } from "equity-core";
import { runBoot } from "./boot";
import { makeKv } from "./kv";
import { PriceService, refreshPricesFromRepo, type Runtime } from "./runtime";
import { App } from "./ui/App";
import { ADDON_ID, ROUTE_PATH, localToday, sidebarLabel } from "./viewModel";

const ICON = "chart-line" as const;
/** The eye toggle: a view preference, outside the exported data. */
const HIDE_VALUES_KEY = "eq:ui:hideValues";

/** `today` is injectable for tests; the host calls the default export with only the context. */
export const createEnable = (today: () => string = () => localToday()): AddonEnableFunction => async (ctx: AddonContext) => {
  const log = (m: string) => ctx.api.logger.info(`[equity] ${m}`);
  const logErr = (m: string) => ctx.api.logger.error(`[equity] ${m}`);
  let disposed = false;

  const kv = makeKv(ctx.api.storage);
  const repo = new EquityRepository(kv, { addonId: ADDON_ID });
  const prices = new PriceService({
    accounts: ctx.api.accounts,
    portfolio: ctx.api.portfolio,
    quotes: ctx.api.quotes,
    assetRefs: { get: () => repo.getAssetRefs(), save: (r) => repo.saveAssetRefs(r) },
    log,
  });

  const setLabel = (n: number) => {
    if (disposed) return;
    try {
      ctx.sidebar.addItem({ id: ADDON_ID, label: sidebarLabel(n), icon: ICON, route: ROUTE_PATH, order: 900 });
    } catch (e) {
      logErr(`sidebar relabel failed: ${String(e)}`);
    }
  };

  // Boot never throws: empty storage is fine, corrupt storage becomes an error state in the page.
  const boot = await runBoot(repo, today(), logErr);
  if (!boot.ok) ctx.api.toast.error(`Equity: could not read stored data. ${boot.error ?? ""}`.trim());

  // Read before the page can mount, so hidden values never flash on open.
  let hideValues = false;
  try {
    hideValues = (await kv.get(HIDE_VALUES_KEY)) === "true";
  } catch (e) {
    logErr(`hide-values setting unreadable: ${String(e)}`);
  }

  // One host listener fans out to whichever page instance is mounted.
  const portfolioListeners = new Set<() => void>();
  const runtime: Runtime = {
    repo,
    today,
    bootError: boot.error,
    prices,
    log,
    toast: ctx.api.toast,
    setAwaiting: setLabel,
    navigate: (route) => ctx.api.navigation.navigate(route),
    hideValues: {
      get: () => hideValues,
      set: (on) => {
        hideValues = on;
        return kv.set(HIDE_VALUES_KEY, String(on));
      },
    },
    onPortfolioUpdated(fn) {
      portfolioListeners.add(fn);
      return () => void portfolioListeners.delete(fn);
    },
    async holdings(accountId) {
      const hs = await ctx.api.portfolio.getHoldings(accountId);
      return hs.flatMap((h) => (h.instrument?.symbol ? [{ symbol: h.instrument.symbol, quantity: Number(h.quantity) || 0 }] : []));
    },
    async listAccounts() {
      const accounts = await ctx.api.accounts.getAll();
      return accounts.map((a) => ({ id: a.id, name: a.name, currency: a.currency, trackingMode: a.trackingMode, isActive: a.isActive, isArchived: a.isArchived }));
    },
    // The SDK types are structurally wider; the adapter declares only what it uses.
    activities: ctx.api.activities as unknown as Runtime["activities"],
    addonId: ADDON_ID,
  };

  const Page = () => <App runtime={runtime} />;
  setLabel(boot.awaiting);
  ctx.router.add({ id: ADDON_ID, path: ROUTE_PATH, title: "Equity", component: Page });
  if (boot.toast) ctx.api.toast.info(boot.toast);

  // Re-read the equity account when the host finishes recalculating after activity changes.
  let unlistenPortfolio: (() => void) | null = null;
  ctx.api.events.portfolio
    .onUpdateComplete(() => {
      if (!disposed) for (const fn of portfolioListeners) fn();
    })
    .then((u) => {
      if (disposed) u();
      else unlistenPortfolio = u;
    })
    .catch((e) => logErr(`portfolio update listener not registered: ${String(e)}`));

  // Refresh prices when the host finishes a market data sync.
  let unlisten: (() => void) | null = null;
  ctx.api.events.market
    .onSyncComplete(() => {
      if (!disposed) void refreshPricesFromRepo(repo, prices, log);
    })
    .then((u) => {
      if (disposed) u();
      else unlisten = u;
    })
    .catch((e) => logErr(`market sync listener not registered: ${String(e)}`));

  ctx.onDisable(() => {
    disposed = true;
    try {
      unlisten?.();
      unlistenPortfolio?.();
    } catch (e) {
      logErr(`unlisten failed: ${String(e)}`);
    }
    prices.dispose();
  });
};

export default createEnable();
