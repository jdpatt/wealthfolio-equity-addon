# Changelog

Format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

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
