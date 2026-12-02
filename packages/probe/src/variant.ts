export const VARIANT: "a" | "b" = __VARIANT__;
export const ADDON_ID = `equity-probe-${VARIANT}`;
export const ROUTE_PATH = `/addons/${ADDON_ID}`;
export const SIDEBAR_LABEL = VARIANT === "a" ? "Probe A" : "Probe B";
