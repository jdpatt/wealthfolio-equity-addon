import type { AddonContext, AddonEnableFunction } from "@wealthfolio/addon-sdk";
import { makePage } from "./page";
import { appendBoot, errInfo } from "./store";
import { ADDON_ID, ROUTE_PATH, SIDEBAR_LABEL, VARIANT } from "./variant";

const enable: AddonEnableFunction = async (ctx: AddonContext) => {
  const t0 = performance.now();
  const bootedAt = new Date().toISOString();
  const timers: ReturnType<typeof setTimeout>[] = [];

  ctx.api.toast.info(`probe-${VARIANT} booted at ${new Date().toLocaleTimeString()}`);
  ctx.api.logger.info(`probe-${VARIANT} enable() ran at ${bootedAt}`);

  const Page = makePage(ctx, bootedAt);

  // Variant A has no contributes.*: register nav and route at runtime.
  // Variant B declares route id == ADDON_ID and a sidebar link in the manifest.
  if (VARIANT === "a") {
    ctx.sidebar.addItem({ id: ADDON_ID, label: SIDEBAR_LABEL, icon: "puzzle-piece", route: ROUTE_PATH, order: 900 });
    timers.push(
      setTimeout(() => {
        try {
          ctx.sidebar.addItem({ id: ADDON_ID, label: "Probe A (2)", icon: "puzzle-piece", route: ROUTE_PATH, order: 900 });
          ctx.api.logger.info("probe-a sidebar relabeled to 'Probe A (2)'");
        } catch (e) {
          ctx.api.logger.error(`probe-a relabel failed: ${errInfo(e).message}`);
        }
      }, 3000),
    );
  }
  ctx.router.add({ id: ADDON_ID, path: ROUTE_PATH, title: SIDEBAR_LABEL, component: Page });

  try {
    await appendBoot(ctx, {
      variant: VARIANT,
      bootedAt,
      epochMs: Date.now(),
      enableMs: Math.round(performance.now() - t0),
    });
  } catch (e) {
    ctx.api.logger.error(`probe boot record failed: ${errInfo(e).message}`);
  }

  ctx.onDisable(() => {
    timers.forEach(clearTimeout);
    ctx.api.logger.info(`probe-${VARIANT} disabled`);
  });
};

export default enable;
