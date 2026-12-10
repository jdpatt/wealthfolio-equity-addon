# Equity Compensation for Wealthfolio

![Licence: MIT](https://img.shields.io/badge/licence-MIT-blue.svg)
![Wealthfolio 3.13+](https://img.shields.io/badge/Wealthfolio-%E2%89%A5%203.13-informational.svg)

A Wealthfolio addon that tracks RSU awards and ESPP purchases, and forecasts what vests next.

<div align="center">
  <img src="docs/wealthfolio-equity.png" alt="Example" width="75%">
</div>

- Overview: owned vs unvested shares (donut and breakdown), next vest, coming up, vest income by year (recorded and estimated), the value of your owned shares over time with vests, purchases and sales marked, and a future-vesting chart.
- Awards: vested shares, and your awards with each one's upcoming vests tucked under its row.
- An eye button that hides amounts, prices and share counts on screen (dialogs still show them).
- ESPP: offerings and purchases with subscription price, purchase FMV, purchase price, amount paid and qualifying status.
- Needs-input prompts for vests whose date has passed: record actuals, snooze 7 days, or skip. The sidebar shows "Equity (N)".
- Withholding split into three percents, income tax, regional tax and social (US: federal, state and other, such as Social Security and Medicare), with names you can change: global, with a per-award override of any of them, and kept with each recorded vest. The election is their sum. Share rounding.
- Works outside the US: amounts in your stock's currency and dates and numbers in Wealthfolio's format, and a tax rules setting that turns off the US-only rules (see [Outside the US](#outside-the-us)).
- Manual prices for symbols you do not hold, and a leave date that drops later events.
- JSON export and import with a preview.
- Tax snapshot: one year's RSU vests (recorded and upcoming) and ESPP sales as JSON for a tax tool.

**These are estimates for your own overview. They are not tax or financial advice.**

## Install

1. Build the zip (see [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md)) or download `equity-comp.zip` from Releases once published.
2. In Wealthfolio, open Settings, then Add-ons, and install from file.
3. Review the permissions and approve. "Equity" appears in the sidebar.

Needs Wealthfolio 3.13.0 or later.

Installing a newer zip over the old one keeps your data. Uninstalling deletes it, so export first (⋮ > Settings > Data).

## Using it

Tabs: Overview, Awards, ESPP, Activity. "Add award" and "Add ESPP" are at the top right. Settings, Data, "Review Wealthfolio items" and a link to your equity account are in the ⋮ menu.

When something needs you, the Overview shows an amber banner. Review opens one list: vests to record, received shares not yet in Wealthfolio (link to an existing activity or log a transfer in), past ESPP purchases to record, sales and transfers out to map to the vests or purchases they came from, skipped items, and any difference between the shares tracked here and Wealthfolio's holding in the equity account. Each row has one main button and a ⋮ menu (snooze, skip, don't track, keep skipped). If your employer sells shares to cover the tax instead of withholding them, set that in Settings. A vest or purchase's own ⋮ menu has Sell, which records a sale of all or part of it in the equity account with its lot note, and can also record a sale or move that Wealthfolio has no activity for. The Awards tab lists vested shares and the ESPP tab lists purchases, each with shares held, sale dates, gain and whether Wealthfolio has them. Activity lists everything received, sold and moved out, newest first, with the Wealthfolio activity each one is linked to; filter by type or symbol.

A stock split you add to the equity account in Wealthfolio is handled automatically: the addon checks Wealthfolio's holding to see whether your records here are still pre-split (it restates them) or already post-split (it only notes the split), and asks when that isn't clear. Undo is in Settings; a split Wealthfolio doesn't have can be recorded from the ⋮ menu.

A sale below the lot's cost within 30 days of another vest or ESPP purchase of the same symbol (received or still expected) is marked "Possible wash sale" (a vest or purchase whose shares all went in the same sale doesn't count). It is only a flag; the loss and cost basis are not adjusted.

Settings: tax rules (United States or other) and the names of the withholding buckets, leave date, withholding split and rounding, whether your employer withholds shares or sells to cover, manual prices (with their currency), the ticker(s) Wealthfolio uses for each symbol (current first, for a renamed stock), ESPP defaults, equity account (where your shares arrive; an active account in transactions mode) and how many days around a vest or purchase to look for its deposit. Applied stock splits, with Undo. Data: export, tax snapshot, import with preview, repair index.

## Outside the US

The addon tracks awards, purchases, vests, sales and withholding the same way wherever you are. Three things adapt:

- **Tax rules** (Settings): *United States* adds ESPP qualifying dates and the qualifying/disqualifying income split, long-term dates (more than a year) and possible wash sale flags (30 days). *Other* turns all of these off; an ESPP sale's income is then its purchase discount (purchase FMV minus the price you paid), and the rest is gain.
- **Withholding names**: the three buckets default to Federal, State and Other under US rules and Income tax, Regional and Social otherwise. Rename them in Settings to match your payslip.
- **Currency and format**: amounts show in the currency of your stock's Wealthfolio holding (or the currency you give a manual price), and numbers and dates follow Wealthfolio's formatting settings. Nothing is converted: if your symbols use different currencies, the Overview says so and totals add them as they are.

The UI is in English.

## Privacy and permissions

Everything is stored in Wealthfolio's per-addon storage on your machine. The addon makes no network requests.

| Permission | Why |
|---|---|
| `accounts.getAll` | List accounts to find holdings of your employer stock, and to pick a default account (stored only). |
| `portfolio.getHoldings` | Find the holding that matches an award or ESPP symbol, so its quotes can be used as the share price, and compare the equity account's shares with the ones tracked here. |
| `quotes.getHistory` | Read the price history of a held stock for vest-date FMV and the current price. |
| `activities.search` | Read the equity account's activities to link vests and purchases and to find sales. |
| `activities.checkImport`, `activities.import` | Log: add a transfer in for shares you received. Sell: add a sale of shares you hold. Only when you click and confirm. |
| `activities.update` | Optional: add a lot note (`lot:RSU:2026-03-15=40`) to a sale's comment when you pick its lots. Off by default. |
| `events.onSyncComplete` | Refresh share prices when Wealthfolio finishes a market data sync. |
| `events.onUpdateComplete` | Re-read the equity account after its activities change, so the review list is current. |

Writes happen only when you click and confirm: Log adds a transfer in of shares you actually received (net of tax withholding for RSUs), Sell adds a sale of all or part of a vest or purchase that is in the equity account (it records the sale; it does not place an order), and the optional lot note changes only that sale's comment. Linking, mapping sales, "don't track" and everything else change only the addon's own storage. Forecast and unvested equity is never written to Wealthfolio, so your net worth does not include it.

## How the numbers are made

- The current price is the newest quote of a held symbol, else your manual price.
- Unvested and future shares are valued at today's price, as a broker's equity page does. There is no price forecast.
- Withheld shares are rounded from your election percent (the sum of the three buckets); net shares are the rest.
- ESPP purchase price is the discounted lower of subscription price and purchase FMV (with lookback).

Full rules: [docs/MODEL.md](docs/MODEL.md).

## Develop

pnpm monorepo: `packages/equity-core` (calculations and storage, no SDK) and `packages/equity-addon` (the addon).

```
pnpm install
pnpm test
pnpm typecheck
pnpm build
```

See [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md). Changes are listed in [CHANGELOG.md](CHANGELOG.md).

## Licence

MIT, see [LICENSE](LICENSE). Not affiliated with Wealthfolio.
