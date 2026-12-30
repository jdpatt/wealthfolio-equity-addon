# Development

## Layout

| Path | Contents |
|---|---|
| `packages/equity-core/` | Framework-free calculations and storage. No SDK, no React. Dates, model, pricing, RSU, ESPP, lots and sales, splits, leave date, plans, vest scan, tax snapshot, repository. |
| `packages/equity-addon/` | The Wealthfolio addon `equity-comp`: manifest, boot, runtime, price and activity adapters, view models, React UI. |
| `packages/equity-addon/src/viewModel.ts` | Pure functions that turn stored data into rows, forms and chart series, and validate forms. |
| `packages/equity-addon/src/lotsView.ts` | Pure functions that match lots to Wealthfolio activities and build the review list. |
| `packages/equity-addon/src/accountViews.ts` | Runs that matching once per equity account and joins the results. |
| `packages/equity-addon/src/store.ts` | The actions that write to storage, used by the UI. |
| `packages/equity-addon/src/ui/` | Tabs, dialogs and shared parts (`parts.tsx`). `sync.tsx` reads the equity accounts and owns the review-list dialogs (`syncDialogs.tsx`). |
| `packages/equity-addon/fixtures/` | Synthetic import files. |
| `packages/equity-addon/scripts/build.mjs` | Bundles the addon and writes the zip. |
| `docs/MODEL.md` | The calculation model. |

## Commands

Run from the repo root (pnpm 10, see `packageManager`):

```
pnpm install
pnpm test        # vitest in both packages
pnpm typecheck   # tsc --noEmit in both packages
pnpm build       # equity-core (tsc) and the addon zip
```

Per package: `pnpm --filter equity-addon build`, `pnpm --filter equity-core test`.

The zip is written to `packages/equity-addon/dist-zips/equity-comp.zip`. `dist/` and `dist-zips/` are git-ignored.

## Packaging

- The zip holds exactly `manifest.json` and `dist/addon.js`.
- Zip entries must use forward slashes. A backslash entry (easy to produce on Windows) makes the host reject the zip. `scripts/build.mjs` builds the zip with fflate and fails on a backslash or an unexpected entry.
- `equity-core` is bundled from source into `addon.js` via a Vite alias. The build fails if it was left as an import.
- Host-provided packages stay external: `@wealthfolio/addon-sdk`, `@wealthfolio/ui`, `react`, `react-dom`, `recharts`, `lucide-react`, `date-fns`, `@tanstack/react-query`. The manifest's `hostDependencies` lists the versioned ones: the SDK, `@wealthfolio/ui`, `recharts`, `react` and `react-dom`.
- The version lives in `packages/equity-addon/manifest.json` and the package.json files. Keep them in step.

## Fixtures

`packages/equity-addon/fixtures/*.json` are synthetic export bundles.

- `acme-demo.json`: symbol ACME, not held, so it uses the manual price and shows the no-quote notice.
- `vti-demo.json`: symbol VTI, which uses real quotes if you hold it in your profile.

Import with ⋮ > Settings > Data: paste the JSON, Preview, choose Replace or Merge, Import. Both files have past-dated vests, so the needs-input cards and the sidebar count appear. Use a throwaway profile; Replace deletes existing records. Never commit real award data or screenshots of it.

## Host quirks

- The addon runs in an iframe with `sandbox="allow-scripts"` only. `<form>` submission, `window.confirm` and `window.alert` do nothing. Forms are divs with an Enter handler (`submitOnEnter` in `ui/parts.tsx`) and buttons with `onClick`. Confirmations use `AlertDialog`.
- The host injects its Tailwind CSS and theme into the iframe. Only utility classes present in the host's compiled CSS work. Use logical ones (`text-end`, `ps-*`, `ms-*`).
- `@wealthfolio/ui` is built on Base UI, not Radix: use `render` instead of `asChild`.
- Charts use `var(--chart-N)` colours.
- The manifest has no `contributes.routes`, so the addon boots eagerly when a profile opens. The route is added at runtime.
- There is no badge API. The sidebar item is re-added with the same id and a new label to show "Equity (N)".
- `quotes.getHistory(assetId)` returns newest first, with a `timestamp` field. Pass the holding's instrument id as the asset id.
- Storage holds strings only. The host caps the whole serialized `{addon_id, key, value}` row at 250,000 bytes and its error is generic, so `equity-core` checks the size itself and throws `ValueTooLargeError`. There is no list-keys API, hence the `eq:index` key.
- Uninstalling wipes addon storage. Updating keeps it.
- `portfolio.getHoldings` can throw while the host is recalculating. The price adapter then reads quotes by the stored asset id (`eq:assets`).
