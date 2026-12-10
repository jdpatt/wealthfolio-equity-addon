# Model

Derived from `packages/equity-core/src` and `packages/equity-addon/src/viewModel.ts`. If this file and the code disagree, the code wins.

## Conventions

- Dates are ISO `YYYY-MM-DD` strings, compared as strings. No time zones. "Today" is the local date.
- Percent fields hold percent numbers (22 means 22%).
- Money rounds to 2 decimals, prices to 4, half away from zero.
- Adding years clamps Feb 29 to Feb 28 in non-leap years.
- Display: numbers, money and dates follow Wealthfolio's formatting locale. Amounts show in the tracked symbols' currency: a quoted symbol's Wealthfolio holding currency, else the manual price's currency (`Settings.manualCurrencies`), else USD. When symbols use more than one currency, the most used one is shown and a notice says totals add them without converting. Nothing is converted.

## Tax rules

- `Settings.taxRules`: `us` (default) or `none`.
- `us`: ESPP qualifying dates and the qualifying/disqualifying income split, long-term dates (more than 1 year), and possible wash sales (30 days), as below.
- `none`: none of those. No qualifying dates, long-term dates, wash-sale flags or wash windows are derived or shown. An ESPP sale's ordinary income is the purchase discount, (purchase FMV - purchase price) x shares; the rest of the gain is capital gain. Holding period is `none`.

## Vest statuses

- `forecast`: scheduled, not yet due.
- `awaiting-confirmation`: a forecast vest dated strictly before today. Set by a scan at boot and when an award is saved. A vest dated today stays `forecast`.
- `confirmed`: you recorded the actuals.
- `skipped`: you skipped it. Counted nowhere.

## Needs input

- Prompted: `awaiting-confirmation` and not snoozed, oldest first.
- Record actuals: status becomes `confirmed`. Any actual you leave blank falls back to an earlier actual, then to the estimate (shares, FMV, shares withheld). Enter shares withheld or shares deposited (shares kept, for sell to cover); the other is actual shares minus it.
- Not yet: snoozes for 7 days. Snoozed while `snoozedUntil` is after today. The status does not change.
- Skip: status becomes `skipped`.
- The sidebar shows "Equity (N)" with N = prompted vests (snoozed ones are not counted).
- Awaiting vests are in neither owned nor unvested until you record or skip them. Overview shows how many are waiting.
- Editing an award keeps `confirmed` and `skipped` vests (date and shares may change, actuals stay). A snooze is kept only if the vest date did not change.

## Withholding

- Withholding is split into three buckets, each a percent of the vest value: income tax (`incomeTaxPct`; US federal), regional tax (`regionalTaxPct`; US state) and social (`socialPct`; Social Security, Medicare and the like). `Settings.withholdingLabels` names them; a blank name uses the default for the tax rules (`us`: Federal, State, Other; `none`: Income tax, Regional, Social). `Settings.withholding` holds the global split; an award may override any bucket (`Award.withholding`, a blank bucket uses the global one). Each bucket and the total are 0 to 100.
- Election = income tax + regional tax + social, a percent of gross shares.
- Recording a vest stores the split with it (`VestEvent.withholding`), prefilled from the award's split in effect and editable to match the vest statement. A vest recorded before 0.6.0 has none and uses the award's split in effect.
- Tax by bucket for a vest (`withholdingAmounts`, `TaxEvent.withheldSplit`) = vest value x each bucket's percent, to the cent. `TaxEvent.withheld` stays the value of the shares withheld, so the two can differ by the rounding of withheld shares.
- Election is clamped to 0 to 100. Withheld shares = shares x election, rounded to a whole number by the rounding rule, then clamped to 0 to shares.
- Rounding rules: `nearest` (half up), `floor`, `ceil`.
- Net shares = shares - withheld shares. Values use the vest FMV.
- A confirmed vest uses its actuals: actual shares, actual FMV, actual shares withheld.

## Current price

- Possible wash sale (`washSales`, derived, never stored; tax rules `us` only): a sale (not a move or a sale before tracking) whose price is below its lot's cost, with another vest or ESPP purchase of the symbol (any status but skipped, not after the leave date, not the sold lot itself) within 30 days of the sale date, unless all of its received shares (net of any sold to cover) went in the same sale: the same Wealthfolio activity, or for records without one the same day. The nearest one is named, with its award or offering. A flag only; no loss is disallowed and no basis is adjusted.
- Ticker alias (`Settings.tickers`, symbol -> tickers, current first): a symbol is looked up in Wealthfolio under each of its tickers, then under itself. Holdings and activities under any of them count as the symbol; the addon writes under the first. With none set, the symbol is its own ticker.
- Source order for a symbol: the quote history of a held instrument (holdings are searched across all accounts, case-insensitive symbol match, by ticker alias first), taking the newest quote; else your manual price for that symbol; else none.
- If the quote lookup fails (for example during a recalculation), cached prices are used before the manual price. If the symbol is cleanly not held, the manual price comes before cached prices.
- The price cache (`eq:cache:prices`) is disposable and not indexed.
- No price: values show as missing, and sums that include that symbol are missing too. A sum is never understated.

## Price for a vest

- A vest dated today or earlier: the last close before the vest date (the prior trading day); else the manual price.
- A future vest: the current price. There is no price projection (removed in 0.2.0).
- Overview, the Awards chart and table, Next vest and Coming up value shares at the current price.

## Leave date

- Optional. Forecast vests and forecast ESPP purchases dated after it are dropped. An event on the leave date is included.
- Confirmed items are never dropped.
- The count of dropped events is shown.

## Owned and unvested

- Owned = shares held across lots: confirmed RSU net shares (shares - withheld) and confirmed ESPP purchase shares, minus mapped sales and shares sold or moved before tracking.
- Unvested = forecast RSU vests on or before the leave date, gross shares, valued at the current price.
- Total = owned + unvested. Prices are per symbol.
- These figures exist only inside the addon. Unvested and forecast shares are never written to Wealthfolio.

## Vest income by year

- Per calendar year, RSU vest income as the tax snapshot counts it (`vestIncomeByYear`): recorded vests at shares x FMV at vest; other vests at shares x the vest-table estimate (close the trading day before a past date, else the current price). Skipped vests are left out. Unrecorded vests after the leave date are kept apart as `afterLeave` (shaded, with a leave-date line on the year it falls in); the tax snapshot leaves them out. A vest with no price is counted as unpriced and adds nothing.
- Years run from two years before the current one (or the first vest year, if later) to the last vest year; years with no vests in between show as zero. Future years are not capped: a vest far ahead just adds bars.

## Next vest and coming up

- Next vest: the earliest forecast vest dated today or later, summed across awards vesting that day.
- Coming up (up to 6, soonest first): later forecast RSU vests (the next-vest day is left out), forecast ESPP purchases dated today or later, and qualifying dates of purchases already made, if today or later.
- The future-vesting chart is a stepped cumulative series: zero today, a step on each vest date in range (3M, 6M, 1Y, 2Y, 3Y, 4Y, All), ending on the range end. Unpriced vests add shares but no value.

## ESPP

- One offering per subscription. A reset or a new subscription is a new offering.
- Subscription price (`offeringFmv`) is the price at offering. Purchase FMV is the price at purchase.
- Purchase price = (1 - discount%) x base, rounded to 4 decimals.
  - Lookback on: base = lower of subscription price and purchase FMV.
  - Lookback off: base = purchase FMV.
- You may enter a purchase price yourself. A blank field uses the formula.
- Amount paid = shares x purchase price, rounded to 2 decimals.
- Qualifying date (tax rules `us` only) = later of (offering date + 2 years) and (purchase date + 1 year), plus 1 day. A sale qualifies on or after that date. This matches the IRS "more than 2 years / more than 1 year" tests.
- Status: "Qualified" when today is on or after the qualifying date, else "Not yet (N days)".
- Gain = current value - amount paid.
- Skipped purchases are hidden. Rows are sorted newest purchase first.

## RSU holding period

- Tax rules `us` only: a sale is long-term only if it is more than 1 year after the vest date (the "Long-term from" column is vest date + 1 year + 1 day), else short-term.
- `equity-core` also contains tax and sell-or-wait helpers. The UI does not use them. Tax rates were removed from settings in 0.2.0.

## Lots and Wealthfolio

- A lot is a confirmed vest (net shares, cost = FMV at vest) or a confirmed ESPP purchase (shares, cost = price paid). Lots of one RSU vest date and FMV form one delivery.
- Equity account: the account your shares arrive in (Settings). It must be active and in transactions mode.
- A lot is in Wealthfolio when it is linked to one of that account's activities. Link candidates are a transfer in or buy of the symbol within the match window of the lot date (Settings; default 3 days for RSU vests, 10 for ESPP purchases). In a delivery of several same-day vests, a candidate whose quantity equals one vest's shares links that vest only (one deposit per award). An exact-quantity candidate, for the whole delivery or one vest, is linked automatically when its activity is exact for nothing else and its vests have no other exact candidate. In the review list, Link is one click only for a single exact match; otherwise you choose from all transfers in and buys of the symbol, nearest date first. Linking changes only the addon. A delivery can be linked to several deposits; while the linked deposits add up to fewer shares than the delivery (and none is shared with another delivery), it is a "partly linked" review item.
- Log adds an external transfer in at the vest FMV or ESPP price, after a confirmation, and links it. Wealthfolio skips a row it already imported from the addon, but not a duplicate of a hand-entered row, so link those instead.
- Don't track in Wealthfolio (`notTracked`): the lot is never offered for linking or logging. "Keep skipped" sets the same flag on a skipped vest or purchase. Both can be restored.
- History start: the date of the symbol's first activity in the account. Lots before it (not-tracked lots excepted) are settled once: say how many shares of each were in the account at the start (the opening position); the rest are recorded as sold or moved before tracking, with no sell price and no realized gain. The opening position is the transfers in and buys on that date, leaving out activities linked to later lots and same-day deliveries of later lots. A lot must have been held at the start for at least the shares already mapped to later sales.
- Sales: each SELL or TRANSFER_OUT of the symbol in the account is mapped to lots. A transfer out is recorded as moved (`kind: "moved"`): the shares leave held and owned, with no sell price and no realized gain. A comment note `lot:RSU:<vest date>=<shares>` or `lot:ESPP:<purchase date>=<shares>` (several separated by commas) maps it automatically; otherwise pick lots by hand. A value that is not a positive number, an ESPP date matching purchases from more than one offering, or lots of one date at different costs, make the note unusable. When exactly one lot holds exactly the sold quantity it is suggested. There is no FIFO default.
- Sell to cover (`Settings.rsuTaxMethod`, stored per vest as `VestEvent.sellToCover` when it is recorded): the lot is all actual shares; the withheld shares are a derived sale (`coverSales`, never stored) on the vest date at the cover price (default FMV), so held is still net. Log writes the TRANSFER_IN of all shares and a SELL of the withheld shares with its lot note. A SELL of exactly the withheld shares within the RSU match window, matching one cover sale only, is linked to the vest instead of being mapped. Removing that mapping only unlinks it; the cover sale stays.
- Stock splits (`Settings.splits`; ratio = new shares per old share, effective on its date, so shares acquired on the date are post-split): the addon keeps records in today's shares. Applying a split scales vests and purchases dated before it, offering FMVs of offerings before it, and stored sales before it (shares x ratio, per-share prices / ratio); with "unvested too", forecast and awaiting vests, forecast purchases and award totals on or after the date as well. Recorded vests and purchases on or after the date are not changed. Undo applies the inverse ratio. Wealthfolio activities are read scaled by the product of later applied splits (lot-note counts too) and written back divided by it. A SPLIT activity of a tracked symbol (ratio in its amount) not in `Settings.splits` is decided after a read from the equity account's holding: the held shares of the lots in the account are computed as the records are and as restated by the split; if only the restated figure matches Wealthfolio's (post-split) holding the split is applied with unvested restated, if only the current one matches it is noted with `recordOnly` (activities are scaled, records are not changed), otherwise it stays a review item (Apply split, or "already in post-split shares") and holds back the held check for that symbol. A split from Wealthfolio keeps its `activityId`; when that activity is gone or its ratio differs, the split is taken back (inverse applied unless undone or record-only) and dropped, and a changed one is then handled as new. A split recorded in the addon matches a Wealthfolio SPLIT of the same symbol, date and ratio. Undo applies the inverse and keeps the split with `undone`, so it is neither counted nor applied again; Apply again replaces it.
- Sell (from a lot's menu): offered when the lot has shares held and is in the equity account (linked, or in its opening position). Shares up to held, price above zero, fee zero or more and not above the proceeds, date not before the lot. Writes one SELL (not external) with amount = shares x price - fee and the lot note as comment, then stores the sale record for that activity. A per-click nonce in the import id keeps two identical sales apart.
- Changes in Wealthfolio: after each read, a link to an activity no longer in the equity account, or a mapped sale whose SELL was deleted or changed (shares, date or type), becomes a review item to remove the link or mapping. A lot with more shares out than received is flagged.
- Sales and moves outside the equity account: a lot's menu can record one by hand (date, shares up to held, price for a sale, optional note). It has no activity and can be removed from the same menu.
- Past ESPP purchases: a forecast purchase whose date has passed (and is not after the leave date) is a review item. Record purchase asks for shares, purchase FMV and price paid (empty uses the discount and lookback price); "No purchase was made" marks it skipped and hides it.
- Held check: after each read, per symbol, held shares of lots linked to the account or in its opening position are compared with Wealthfolio's holding there. A difference is raised only when the symbol has no open link, mapping or history item. "This difference is expected" stores both numbers (`reconcileAck`); it comes back if either changes.
- Mark as received: a skipped vest asks for its actuals (FMV must be above zero); a skipped ESPP purchase shows its values to confirm first.
- Held = lot shares - mapped sales and moves - sold before tracking. Realized gain = (sale price - cost) x shares over mapped sales; for ESPP the ordinary-income part is shown separately.

## Storage

- Vests and purchases carry `activityIds` (linked Wealthfolio activities) and optional `notTracked`. Sales carry `activityId`, the lot (`sourceType`, `sourceId`), shares and sell price, or `beforeTracking`.
- Keys: `eq:index`, `eq:settings`, `eq:award:<id>`, `eq:espp:<id>`, `eq:sales:<year>` (further chunks `eq:sales:<year>:<n>`), `eq:cache:prices`.
- Values are JSON text. The index lists award ids, offering ids, sale chunk counts and modified stamps. Ids match `[A-Za-z0-9_.-]`, up to 64 characters.
- Size cap: 250,000 bytes for the whole serialized row `{addon_id, key, value}`, measured in UTF-8. Over it, saving throws `ValueTooLargeError` and nothing is written. Sales split into chunks to stay under it.
- Write order: records, then index. Delete order: index, then record. A crash leaves an unindexed record at worst.
- Repair index: keeps listed ids whose record exists, drops dangling ones, re-adopts named candidates, and re-counts sale chunks.
- Export is one JSON bundle: format `equity-core-export`, schema version, index, settings, awards, offerings, sales.
- Tax snapshot (`buildTaxSnapshot`) is a separate, read-only JSON: kind `equity-tax-snapshot`, version 2, `asOf`, `year`, `taxRules`, `withholdingLabels` (the three bucket names), `vests`, `excludedAfterLeave`. Each vest: id (`<award id>:<vest id>`), symbol, currency (null when unknown), date, status (`actual`, `unconfirmed` past but not recorded, `forecast`), gross shares, fmv, income, withholding percents, and for `actual` only the tax withheld by bucket (`incomeTax`, `regionalTax`, `social`). Unrecorded vests are priced like the vest table (close the trading day before a past date, else the current price; null when none) and use the award's split in effect; those after the leave date are left out and counted. Skipped vests are left out. `esppSales` lists the year's ESPP sales mapped to a purchase (moves and shares sold before tracking left out): id (`espp:<sale id>`), symbol, currency, date, shares, sale price, purchase date, qualifying, ordinary income and capital gain from `esppIncomeSplit` on the sold shares, holding period (`none` under tax rules `none`); `esppUnmatched` counts sales whose purchase is missing. Version 2 (0.8.0) renamed the buckets from `federal`, `state`, `other` and added `taxRules`, `withholdingLabels` and the currencies.
- Schema 2 (0.6.0) split the withholding election. Schema 1 data is migrated on read and on import: the settings election becomes the federal bucket (state and other 0), and an award override becomes a full override with the whole election as federal, so totals and withheld shares are unchanged. A 0.5 build refuses schema 2 data.
- Schema 3 (0.8.0) renamed the buckets `federalPct`, `statePct`, `otherPct` to `incomeTaxPct`, `regionalTaxPct`, `socialPct`. Schema 2 data is migrated on read and on import, in settings, award overrides and each recorded vest's split, with the same values. A 0.7 build refuses schema 3 data.
- Import checks format and schema version (a newer schema is refused) and the size cap before writing. Replace removes records not in the bundle. Merge keeps them. Settings are normalised: defaults filled in, unknown keys dropped.
