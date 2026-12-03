# Changelog

Format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [0.3.1] - 2026-12-03

### Fixed
- Editing an ESPP offering dropped its purchases' Wealthfolio links and "not tracked" flags, so they could be logged a second time.
- "Mark as received" on a skipped vest used the stored estimate (possibly $0) as cost; it now asks for the actuals. A skipped ESPP purchase shows its values to confirm first.
- The opening position counted same-day deliveries of later vests and activities already linked to later lots.
- A before-history answer could leave fewer shares than later sales already used. It is now refused, and any lot with more shares out than received is flagged.
- Not-tracked vests and purchases from before the account's history were forced into that settlement.
- An ESPP lot note could pick the wrong offering when two purchases shared a date and price; it now asks you to pick.
- Lot note values such as `=0` or `=abc` were read as "all shares"; they are now refused. `=.5` is half a share.
- Moving a vest or purchase into another year stored its "sold before tracking" record twice.
- One-click Link linked to a partial or larger activity. It now needs a single exact match; otherwise you choose.

### Added
- Review items for links to activities no longer in the equity account and for mapped sales deleted or changed in Wealthfolio.
- Link picker for a delivery, nearest date first.

## [0.3.0] - 2026-12-03

### Added
- Wealthfolio sync for shares you actually received. Choose the equity account in Settings; the addon reads its activities and links each vest and ESPP purchase to the transfer in or buy that recorded it (automatically when the match is unambiguous). Log adds a transfer in for shares not yet in Wealthfolio, after a confirmation.
- Sales mapped to lots: a lot note in the sale's comment (`lot:RSU:2026-03-15=40`) maps it automatically, or pick the lots by hand. Shares held, sale dates and realized gain per vest and purchase.
- Lots from before the account's history: say which made up the opening position; the rest count as sold or moved before tracking.
- Review list on the Overview behind an amber banner: vests to record, shares to link or log, sales to map, skipped items. "Don't track in Wealthfolio" and "Keep skipped" hide an item; hidden items can be restored.
- Awards: Vested shares table. ESPP: Held column, held value and gain including mapped sales.
- ⋮ menu: Review Wealthfolio items, and a link to the equity account in Wealthfolio.
- New permissions: `activities` (search, checkImport, import, update).

### Changed
- Owned shares on the Overview subtract mapped sales.
- The per-vest "Needs your input" cards are now rows in the review list; Record actuals opens a dialog.

## [0.2.2] - 2026-12-02

### Fixed
- Awards table: the Vested and Unvested columns counted vest events, not shares. They are now "Vested shares" and "Unvested shares": gross shares whose vest date has come (recorded, skipped or awaiting input) and forecast shares, matching the broker's award totals.

## [0.2.1] - 2026-12-02

### Added
- Public docs (README, docs/DEVELOPMENT.md, docs/MODEL.md), MIT license and this changelog.

### Changed
- Addon description updated: it was out of date (said "v1" and mentioned ESPP planning, which was removed).

### Removed
- Future price assumption (flat, growth, haircut). It only reached past-dated vests, so it had no visible effect; future shares are valued at today's price.

## [0.2.0] - 2026-12-02

### Added
- Native Wealthfolio look.
- Overview: owned vs unvested donut and breakdown, next vest, coming up, future-vesting chart.
- Awards: future-vesting chart and month-grouped vesting table.
- ESPP: table with subscription price, purchase FMV, purchase price, amount paid and qualifying status.
- Settings and data tools moved into the ⋮ menu.

### Changed
- Tax and ESPP rate settings removed. They belong to a future tax addon. Old settings and exports drop them on load.

### Removed
- What-if tab.

### Fixed
- Save buttons did nothing. The addon iframe blocks form submission, so forms now use an Enter handler and button clicks.

## [0.1.0]

First read-only version: awards, vests, ESPP, JSON import and export, needs-input prompts, sidebar count.
