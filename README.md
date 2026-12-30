# Equity Compensation for Wealthfolio

![Licence: MIT](https://img.shields.io/badge/licence-MIT-blue.svg)
![Wealthfolio 3.13+](https://img.shields.io/badge/Wealthfolio-%E2%89%A5%203.13-informational.svg)

A [Wealthfolio](https://github.com/wealthfolio/wealthfolio) addon that tracks RSU awards and ESPP purchases, and forecasts what vests next. **These are estimates for your own overview. They are not tax or financial advice.**

- **Overview**: owned and unvested shares, next vest, what's coming up, vest income by year, the value of your owned shares over time, and a future-vesting chart.
- **Awards** and **ESPP**: your vested shares and purchases, with shares held, gain and whether Wealthfolio has them; your awards and offerings with their schedules.
- **Activity**: everything received, sold and moved out, with the Wealthfolio activity it is linked to.
- **Review list**: vests and purchases to record, shares to link or log in Wealthfolio, sales to map to the lots they came from, and stock splits.
- Withholding in three buckets you can rename, set per plan or per award; sell to cover; manual prices; an exclude-after date for forecasts (e.g. if you plan to leave); US or other tax rules.
- JSON export and import, and a yearly tax snapshot for a tax tool.
- An eye button that hides amounts on screen.

<div align="center">
  <img src="docs/wealthfolio-equity.png" alt="Example" width="60%">
</div>

## Install

1. Build the zip (see [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md)) or download `equity-comp.zip` from Releases.
2. In Wealthfolio, open Settings, then Add-ons, and install from file.
3. Review the permissions carefully and approve. "Equity" appears in the sidebar.

Needs [Wealthfolio](https://github.com/wealthfolio/wealthfolio) [3.13.0](https://github.com/wealthfolio/wealthfolio/releases/tag/v3.13.0) or later.

Installing a newer zip over the old one keeps your data. Uninstalling an add-on deletes it storage, so export first (⋮ > Settings > Data).

## Using it

Tabs: Overview, Awards, ESPP, Activity. "Add award" and "Add ESPP" are at the top right. The ⋮ menu has "Review Wealthfolio items", a link to your equity account, "Record a stock split..." and Settings (with Data: export, import, tax snapshot, repair index).

Start in Settings: in the Default Plan, pick the equity account your shares arrive in (an active account in transactions mode), your withholding split and whether your employer withholds shares or sells to cover. Then set your tax rules.

If two people in your household receive equity, or you have a second employer, add a plan in Settings with its own symbol, account, withholding and ESPP defaults. Then choose it on its awards and ESPP offerings; they use the Default Plan otherwise.

When something needs you, the Overview shows a banner. Review opens one list; each row has one main button and a ⋮ menu (snooze, skip, don't track). A vest or purchase's own ⋮ menu has Sell, which adds a sale to the equity account, and can record a sale or move that Wealthfolio has no activity for.

If a stock changes ticker, edit the symbol on one of its awards or ESPP offerings and keep "changed its ticker" on. The others follow, and links, sales and splits stay.

Stock splits added in Wealthfolio are handled automatically: the addon compares its records with Wealthfolio's holding and restates them if needed, and asks when it can't tell. Undo is in Settings.

## Outside the US

Everything is tracked the same way wherever you are. Set **tax rules** to *Other* to turn off the US-only rules (ESPP qualifying dates, long-term dates, wash sale flags), rename the **withholding buckets** to match your payslip, and amounts show in your **stock's currency** in Wealthfolio's number and date format. Nothing is converted: if your symbols use different currencies, the Overview says so. The UI is in English.

## Privacy and permissions

Everything is stored in Wealthfolio's per-addon storage on your machine. The addon makes no network requests.

| Permission | Why |
|---|---|
| `accounts.getAll` | List accounts to find holdings of your employer stock, and to pick each plan's account (stored only). |
| `portfolio.getHoldings` | Find the holding that matches an award or ESPP symbol, so its quotes can be used as the share price, and compare the equity account's shares with the ones tracked here. |
| `quotes.getHistory` | Read the price history of a held stock for vest-date FMV and the current price. |
| `activities.search` | Read the equity account's activities to link vests and purchases and to find sales. |
| `activities.checkImport`, `activities.import` | Log: add a transfer in for shares you received. Sell: add a sale of shares you hold. Only when you click and confirm. |
| `activities.update` | Optional: add a lot note (`lot:RSU:2026-03-15=40`) to a sale's comment when you pick its lots. Off by default. |
| `events.onSyncComplete` | Refresh share prices when Wealthfolio finishes a market data sync. |
| `events.onUpdateComplete` | Re-read the equity account after its activities change, so the review list is current. |

Writes happen only when you click and confirm: Log adds a transfer in of shares you actually received (net of tax withholding for RSUs), Sell adds a sale of all or part of a vest or purchase that is in the equity account (it records the sale; it does not place an order), and the optional lot note changes only that sale's comment. Linking, mapping sales, "don't track" and everything else change only the addon's own storage. Forecast and unvested equity is never written to Wealthfolio, so your net worth does not include it.

## How the numbers are made

Unvested shares are valued at today's price; there is no price forecast. How every figure is worked out: [docs/MODEL.md](docs/MODEL.md).

## Future Plans

Once retirement goals allows dated and signed events, have this add-on manage and update vest events.  To do that, ideally upstream will need to support:

- [Dated Income and Expenses](https://github.com/wealthfolio/wealthfolio/issues/2639)
- Add-ons and MCP should be able to create/update/delete retirement "events". So it can forecast events and then when logged remove so the totals are right.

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
