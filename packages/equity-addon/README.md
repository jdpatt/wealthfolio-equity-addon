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

Open Equity > ⋮ > Settings > Data, paste the contents of a file from `fixtures/` into "Import JSON", Preview, choose Replace, Import.

- `fixtures/acme-demo.json`: issuer ACME, which is not held, so it exercises the manual price (45) and the notice.
- `fixtures/vti-demo.json`: symbol VTI, which is held in the scratch profile, so it uses real quotes.

Both are made up and have vests dated before 2026-12-02, so the "Needs your input" cards and the sidebar count appear
(reload the addon, or restart, to see the sidebar label change on boot).

## What is in v1

- Overview: "Needs your input" cards (Record actuals / Not yet = snooze 7 days / Skip), an owned-vs-unvested donut with a breakdown table, and a Next vest card.
- Awards: add/edit/delete (dialog with schedule helper), future-vesting stepped chart (Shares / Market value, 3M-All), month-grouped vesting table.
- ESPP: add/edit/delete offerings with purchases; purchases table with gain and Qualified / Not yet (N days) status.
- Settings (⋮ menu): assumptions, leave date (filters every forecast), rates, and Data (export, import with preview, repair index).

Read-only toward Wealthfolio: it never creates activities. Logging a vest to Wealthfolio comes in a later version.
Permissions: `accounts.getAll`, `portfolio.getHoldings`, `quotes.getHistory`, `financial-planning.getAll` (no longer used by the UI since What-if was removed; kept so the permission set is unchanged), `events.onSyncComplete`.
