# Changelog

Format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [1.1.0] - [Plans for a second person or employer](https://github.com/jdpatt/wealthfolio-equity/releases/tag/v1.1.0)

Needs Wealthfolio 3.13.0 or later, as before.

### Added
- **Plans** for a second person or employer: each has its own symbol, equity account, RSU withholding and ESPP defaults, chosen on awards and ESPP offerings. Links, logging, sales and the held check work per account, so one person's shares are never matched to the other's deposits. Your existing settings become the Default Plan. New awards and offerings start with their plan's symbol, and offerings with its lookback default and latest discount.
- **Overview**: value over time shows how much the latest price change moved the value of your owned shares, in dollars or your stock's currency, and the date it is measured from.

### Changed
- **Ticker changes** need no setting any more: change the symbol on one award or offering and the others can follow, with their splits and manual price. What is linked under the old ticker still counts. If nothing is linked yet, "Link to a Wealthfolio activity" can show other tickers. The ticker aliases in Settings are gone; symbols that had one are renamed to the ticker Wealthfolio uses.
- "Leave date" in Settings is now "Exclude after". It works the same and applies to every plan.
- **Overview**: the value over time popover shows the share price that day next to the shares owned. The future vesting and vest income popovers have the same layout, and the owned and unvested donut now has one too.
- Results of actions (saves, deletes, recording, logging and linking, splits, imports, exports, repair, copy) and their errors show as Wealthfolio toasts instead of banners on the page. Banners stay only for what still needs you, such as missing prices.
- **Activity**: an RSU vest's Gain column shows the value of the shares received at vest, uncolored, instead of blank.
- Development dependencies match Wealthfolio 3.14.0: React 19.3, Vite 8, TypeScript 6 and others.

### Fixed
- **Future vesting**: the popover's value is n/a when a symbol has no price, like the card's total, instead of counting those shares as 0.
- **Import**: Settings closes after an import, so saving it can't undo what was imported.
- **Stock splits** are applied only once every account with the stock has been read, and never compared with a holding from before the split.

### Removed
- The "Refund contributions on leave" setting: nothing used it.

## [1.0.0] - [RSU and ESPP tracking for Wealthfolio](https://github.com/jdpatt/wealthfolio-equity/releases/tag/v1.0.0)

First stable release. Needs Wealthfolio 3.13.0 or later.

### Features
- **Overview**: owned and unvested shares, next vest, coming up, vest income by year, the value of your owned shares over time with vests, purchases and sales marked, a future-vesting chart and a timeline with possible wash sale windows.
- **Awards**: vested shares with held, gain and Wealthfolio link status; awards with their upcoming vests. Schedule helper by frequency and vest count or percent.
- **ESPP**: offerings and purchases with subscription price, purchase FMV, purchase price, amount paid, gain and qualifying status. Expected purchases generated from the offering length and purchase period.
- **Activity**: everything received, sold and moved out, with the linked Wealthfolio activity; filter by type and symbol.
- **Review list**: vests and past ESPP purchases to record, shares to link to an existing Wealthfolio activity or log as a transfer in, sales and transfers out to map to lots (automatically from a lot note), lots from before the account's history, stock splits, and differences from Wealthfolio's holding.
- **Sell** from a vest or purchase, and sales or moves outside the equity account entered by hand.
- **Withholding** in three buckets you can rename, global with a per-award override and kept with each recorded vest; share rounding; withhold or sell to cover.
- **Stock splits** detected from Wealthfolio and applied or noted automatically, with Undo.
- **Tax rules**: United States (qualifying dates, long-term dates, possible wash sales) or Other.
- Amounts in your stock's currency, numbers and dates in Wealthfolio's format; manual prices; ticker aliases; leave date; an eye button that hides amounts.
- **Data**: JSON export and import with a preview, a yearly tax snapshot for a tax tool, repair index.

Pre-1.0 releases (0.1.0 to 0.9.0) are in the git history.
