# Changelog

Format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [0.9.0] - 2026-12-10

### Added
- Overview: a Value over time card before Future vesting. It plots the market value of the shares you own on each day with a price, with a range switcher (3M to All). Lettered markers show RSU vests (V), ESPP purchases (P), sales (S) and moves out (T); the History button hides them. Symbols with only a manual price are left out.
- An eye button in the page header hides amounts, prices and share counts on every tab, like Wealthfolio's. Dialogs still show values, so you see what you confirm or edit. The setting is kept by the add-on; it is not linked to Wealthfolio's own eye button.

### Changed
- Awards: the Future vesting chart and the month-grouped vesting schedule card are gone (the chart is on the Overview). Each award row has a chevron that opens its upcoming vests.

### Removed
- Migration of schema 1 and 2 data. Schema 3 is the only version read; older data and exports are refused. Open and save in 0.9.0 first, or re-export from it.

## [0.8.1] - 2026-12-10

### Added
- Record actuals: a Shares deposited field (Shares kept under sell to cover) next to Shares withheld. Enter either; the other is actual shares minus it.
- Awards and ESPP tables: a linked lot shows a link icon in its Status cell, one per linked activity. Click it to open that activity in Wealthfolio.

### Changed
- Vest FMV for a past vest, or one dated today, is the close of the trading day before the vest, rounded to cents. It was the close on or before the vest date. Recorded vests keep the FMV you entered.

### Fixed
- Linking: when several awards vest on the same day and each has its own deposit, a deposit whose shares equal one award's vest now links only that vest, not every vest of the day. Unambiguous ones link automatically. Links already saved are not changed; unlink extra ones from the row's menu.

## [0.8.0] - 2026-12-08

### Added
- Settings > Data: Tax snapshot. Generates JSON of one year's RSU vests and ESPP sales for a tax tool: recorded vests with income and tax withheld by bucket, vests still to come with shares, an estimated price and the withholding election, and ESPP sales with the ordinary income each recognizes (qualifying or not). Vests after the leave date are left out. Copy it into the tax tool before each estimated payment.
- ESPP and Awards tables: each lot's menu has Go to for its linked transactions and mapped sales, opening Wealthfolio's activity list on that one transaction.
- Overview: Vest income by year, a bar chart of RSU vest income per calendar year, recorded vests at their actual value and the rest estimated, counted as the tax snapshot counts them.
- Overview: each ticker shows its name, price and day change in green or red, as Wealthfolio's holdings do, and opens its Wealthfolio holding page, with the price chart, when the price comes from Wealthfolio quotes. Manual prices show the price only.
- Tax rules setting: United States (as before) or Other. Other turns off the US-only rules: ESPP qualifying dates and status, long-term dates, possible wash sale flags and the wash windows on the timeline. An ESPP sale's income is then its purchase discount, and the rest is gain.
- Withholding bucket names: rename the three withholding buckets in Settings (for example to match your payslip). Blank uses Federal, State and Other under US rules, and Income tax, Regional and Social otherwise.
- Currencies: amounts show in your stock's currency, from its Wealthfolio holding, or the currency you give a manual price in Settings. If your symbols use different currencies, a notice says totals add them without converting.

### Changed
- Numbers, amounts and dates follow Wealthfolio's formatting settings instead of always US English.
- Data schema 3: the withholding buckets are stored as income tax, regional tax and social instead of federal, state and other. Your data moves over on first load with the same values. Exports from 0.8.0 can't be imported into 0.7.
- Tax snapshot version 2: buckets named `incomeTax`, `regionalTax` and `social`, plus the tax rules, the bucket names and each item's currency. The tax addon reads it from its next release.

### Fixed
- Overview: the total in the center of the equity donut was clipped by the ring for larger amounts. The chart is taller and the ring thinner, so the full value with cents fits.

## [0.7.0] - 2026-12-04

### Added
- ESPP offering dialog: set the offering length and purchase period, then generate the expected purchases. Dates already listed and dates before today are skipped; shares and FMV start from your latest purchase.
- Expected purchases dated after your leave date stay in the ESPP table with an "After leave date" badge. They remain out of upcoming events and owned totals.
- Award dialog: an optional FMV basis, a note on what your plan's vest price is based on (for example, closing price on vest date). It shows under the award in the Awards table. It is for reference only and doesn't change any calculation.
- Add a wash timeline view to show potential wash sale windows and how they relate to vests.

### Changed
- ESPP table: the Expected badge sits on the purchase date line.
- Award dialog schedule helper: pick a frequency (monthly, quarterly, every 6 months, yearly) and enter either the number of vests or the percent per vest; the other fills in (6.25% quarterly is 16 vests). A line shows the result, such as "16 quarterly vests over 4 years". The default is 16 quarterly vests. Every 2 and every 4 months are no longer offered.
- Award dialog: vest events scroll in their own box, so a long schedule doesn't stretch the dialog.

## [0.6.0] - 2026-12-03

### Added
- Future vesting chart: a 4Y range (today to four years out), which covers a typical four-year RSU grant.
- Withholding split: RSU withholding is now three percents of the vest value, federal, state and other (Social Security, Medicare and the like), instead of one election; the election is their sum. Set them in Settings; an award can override any of them. Recording a vest keeps the split with it (prefilled, editable to match your vest statement), and the tax by bucket is available for the tax addon.

### Changed
- Data schema 2. Your existing election moves to federal, with state and other at 0, so withheld shares don't change until you split it in Settings. An award override moves the same way. Exports from 0.6.0 can't be imported into 0.5.

## [0.5.0] - 2026-12-03

### Added
- Sell from a vest or ESPP purchase: its ⋮ menu has Sell, for all or part of the shares held. You enter date, shares, price and fee, review, and confirm; the addon adds the SELL to the equity account with the lot note in its comment and maps it to that lot. Offered only for shares in the equity account (linked or in the opening position). It records the sale; it does not place an order.
- Sell to cover: in Settings, say whether your employer withholds shares or sells shares to cover the tax. Recording a vest follows it; each vest keeps the method it was recorded with (editing a vest recorded the other way converts it, with a warning). The vest counts every share, and the shares sold to cover are a sale at the FMV (or the price you enter). Log adds the delivery and that sale; a matching sale already in Wealthfolio (same shares, within the match window) is linked automatically. A recorded vest can be edited from its menu.
- Stock splits: a split recorded in Wealthfolio's equity account for your symbol is handled automatically when Wealthfolio's holding shows how: applied if your records here are still in pre-split shares, only noted if they already are post-split. Otherwise the review list asks. A split deleted in Wealthfolio is taken back; one whose ratio changed is taken back and handled again. A split Wealthfolio doesn't have can be recorded from the ⋮ menu. Splits show in the Activity tab. Applying restates the addon's vests, purchases and sales before the date in today's shares (shares x ratio, prices / ratio), optionally including unvested vests and expected purchases entered before the split. Wealthfolio's activities are read in today's shares, and anything the addon writes (Log, Sell, lot notes) goes in the shares of its own date. Splits are listed in Settings: Undo reverses one and stops it being applied again; Apply again lets you leave unvested vests as they are.
- Ticker in Wealthfolio: in Settings, each symbol can name the ticker(s) Wealthfolio uses for it, comma-separated, current first (for a renamed or relisted stock). Prices, holdings and activities are read under all of them; Log and Sell write under the first.
- Possible wash sale flag: a sale below the lot's cost with another vest or ESPP purchase of the same symbol within 30 days before or after it (received or still expected) shows "Possible wash sale", naming that vest or purchase and its award or offering, in the Activity tab and on the lot. A vest or purchase whose shares all went in the same sale doesn't count. A flag only: the loss and basis are not adjusted.
- Hide sold: the Vested shares and ESPP Purchases tables leave out lots that are fully sold or moved out, with a checkbox (on by default) to show them.

## [0.4.0] - 2026-12-03

### Added
- Transfers out: a TRANSFER_OUT in the equity account is mapped to lots like a sale. The shares count as moved out, with no gain or loss.
- Sales and moves outside the equity account can be entered by hand from a vest's or purchase's menu, and removed there.
- Held check: the review list shows when the shares tracked here differ from Wealthfolio's holding in the equity account. You can accept a difference you expect.
- ESPP purchases whose date has passed are review items: record the actual shares and prices, or mark the purchase as not made.
- Several deposits for one vest or purchase: a delivery whose linked deposits add up to fewer shares is a "partly linked" item, with a button to link another deposit.
- Settings: match window for RSU and ESPP deposits (default 3 and 10 days).
- Activity tab: vests and purchases received, sales and moves out of them, newest first, with gain and the linked Wealthfolio activity. Filter by type and symbol.

### Changed
- The link picker no longer offers activities already linked to that delivery.
- The review list re-reads the equity account when Wealthfolio finishes recalculating after an activity change; "Check again" is no longer needed for that. New permission: `events.onUpdateComplete`.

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
