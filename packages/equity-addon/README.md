# Equity Compensation addon (Phase 1, read-only)

Wealthfolio addon `equity-comp` for RSU vest forecasts and ESPP planning. All math comes from `packages/equity-core`
(bundled into `dist/addon.js`). Decisions: `docs/decisions/equity.md`.

## Build

```
pnpm install
pnpm --filter equity-addon build      # -> packages/equity-addon/dist-zips/equity-comp.zip
pnpm --filter equity-addon test
pnpm --filter equity-addon typecheck
```

The zip holds `manifest.json` and `dist/addon.js` with forward-slash entries (checked by the build).

## Install (SCRATCH profile only)

1. In Wealthfolio, switch to the scratch profile (never your real one; storage and addons are per profile).
2. Settings > Add-ons > install from file, pick `dist-zips/equity-comp.zip`, review the permission dialog
   (accounts and portfolio show as high risk; each has a stated purpose) and approve.
3. The addon boots at profile open (no declared routes, so it is eager). A sidebar item "Equity" appears,
   or "Equity (N)" with a toast when N vests need input.
4. To update, install the new zip over the old one; stored data is kept. Uninstalling deletes it, so export first.

## Try it with a fixture

Open Equity > Data, paste the contents of a file from `fixtures/` into "Import JSON", Preview, choose Replace, Import.

- `fixtures/acme-demo.json`: issuer ACME, which is not held, so it exercises the manual price (45) and the notice.
- `fixtures/vti-demo.json`: symbol VTI, which is held in the scratch profile, so it uses real quotes.

Both are made up and have vests dated before 2026-12-02, so the "Needs your input" cards and the sidebar count appear
(reload the addon, or restart, to see the sidebar label change on boot).

## What is in v1

- Overview: "Needs your input" cards (Record actuals / Not yet = snooze 7 days / Skip), upcoming vests, 12-month totals.
- Awards: create, edit, delete, schedule generator, per-award withholding election override.
- ESPP: offerings and purchases, qualifying dates, sell-now-vs-wait with break-even.
- What-if: leave date, yearly income series, goal gap from `goals.getAll`.
- Settings: election, rounding, price mode, manual prices, tax-stack rates, default account (stored only).
- Data: JSON export/import (replace or merge) and index repair.

Read-only toward Wealthfolio: it never creates activities. Logging a vest to Wealthfolio comes in a later version.
Permissions: `accounts.getAll`, `portfolio.getHoldings`, `quotes.getHistory`, `financial-planning.getAll`, `events.onSyncComplete`.
