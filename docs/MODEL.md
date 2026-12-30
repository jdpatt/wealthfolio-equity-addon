# Model

Derived from `packages/equity-core/src` and `packages/equity-addon/src/viewModel.ts`. If this file and the code disagree, the code wins.

## Conventions

- Dates are ISO `YYYY-MM-DD` strings, compared as strings. No time zones. "Today" is the local date.
- Percent fields hold percent numbers (22 means 22%).
- Money rounds to 2 decimals, prices to 4, share quantities from arithmetic to 6, half away from zero.
- Adding months or years clamps to the end of a shorter month (Jan 31 + 1 month = Feb 28/29; Feb 29 + 1 year = Feb 28).
- Display: numbers, money and dates follow Wealthfolio's formatting locale. Amounts show in the tracked symbols' currency: a quoted symbol's Wealthfolio holding currency, else the manual price's currency (`Settings.manualCurrencies`), else USD. When symbols use more than one currency, the most used one is shown and a notice says totals add them without converting. Nothing is converted.

## Tax rules

- `Settings.taxRules`: `us` (default) or `none`.
- `us`: ESPP qualifying dates and the qualifying/disqualifying income split, long-term dates, and possible wash sales, as below.
- `none`: none of those are derived or shown. An ESPP sale's ordinary income is the purchase discount, (purchase FMV - purchase price) x shares; the rest of the gain is capital gain. Holding period is `none`.

## Vest statuses

- `forecast`: scheduled, not yet due.
- `awaiting-confirmation`: a forecast vest dated before today. Set by a scan at boot and when an award is saved. A vest dated today stays `forecast`.
- `confirmed`: you recorded the actuals.
- `skipped`: you skipped it. Counted nowhere.

## Needs input

- Prompted: `awaiting-confirmation` and not snoozed, oldest first.
- Record actuals: actual shares, FMV and shares withheld, prefilled from the estimate (or earlier actuals). Enter shares withheld or shares deposited (shares kept, for sell to cover); the other is actual shares minus it. Status becomes `confirmed`.
- Not yet: snoozes for 7 days, while `snoozedUntil` is after today. The status does not change.
- Skip: status becomes `skipped`.
- The sidebar shows "Equity (N)" with N = prompted vests (snoozed ones are not counted).
- Awaiting vests are in neither owned nor unvested until you record or skip them. Overview shows how many are waiting.
- Editing an award keeps `confirmed` and `skipped` vests (date and shares may change, actuals stay). A snooze is kept only if the vest date did not change.

## Withholding

- Three buckets, each a percent of the vest value: income tax (`incomeTaxPct`; US federal), regional tax (`regionalTaxPct`; US state) and social (`socialPct`; Social Security, Medicare and the like).
- `Settings.withholdingLabels` names them; a blank name uses the default for the tax rules (`us`: Federal, State, Other; `none`: Income tax, Regional, Social).
- Each plan holds a split (`EquityPlan.withholding`). An award may override any bucket (`Award.withholding`); the form starts at the plan's percents and stores only the ones changed, so the rest follow the plan. Each bucket and the total are 0 to 100.
- Election = income tax + regional tax + social, a percent of gross shares.
- Recording a vest stores its split (`VestEvent.withholding`), prefilled from the award's split in effect and editable to match the vest statement. A vest without one uses the award's split in effect.
- Tax by bucket for a vest (`withholdingAmounts`, `TaxEvent.withheldSplit`) = vest value x each bucket's percent, to the cent. `TaxEvent.withheld` is the value of the shares withheld, so the two can differ by the rounding of withheld shares.
- Withheld shares = shares x election, rounded to a whole number by the plan's rounding rule (`nearest` half up, `floor`, `ceil`), then clamped to 0 to shares.
- Net shares = shares - withheld shares. Values use the vest FMV.
- A confirmed vest uses its actuals: actual shares, actual FMV, actual shares withheld.

## Prices

- A symbol is the ticker Wealthfolio uses for the stock today. When you edit the symbol of an award or offering, the dialog asks whether the stock changed its ticker (the default when the record is linked) or only this record was wrong. A ticker change renames every award, offering and plan with the old symbol, and moves its splits, manual price, stored asset and accepted differences (`symbols.ts`); a correction changes only that record. Activities and holdings that Wealthfolio keeps under the old ticker still count: a ticker no record uses belongs to the symbol of the records linked to an activity under it (deposits, mapped sales, cover sales, applied splits).
- 1.0.0 had a ticker alias per symbol (`Settings.tickers`). On start or import, records with one take the alias's current ticker as their symbol.
- Current price: the newest quote of a held instrument (holdings across all accounts, case-insensitive symbol match); else your manual price; else none.
- The asset last seen for each symbol is stored (`eq:assets`: asset id, currency, name; not indexed, not exported). Quotes are always read from Wealthfolio, never stored.
- If holdings cannot be read (for example during a recalculation), quotes are read by the stored asset. If that also fails, the last quotes read stay in use until Wealthfolio finishes updating.
- If the symbol is cleanly not held, the manual price comes before the stored asset's quotes.
- No price: values show as missing, and sums that include that symbol are missing too. A sum is never understated.
- Price for a vest: dated today or earlier, the last close before the vest date (the prior trading day), else the manual price; a future vest uses the current price.
- Overview, the Awards chart and table, Next vest and Coming up value shares at the current price.

## Exclude-after date

- Optional (`Settings.leaveDate`, "Exclude after" in Settings), one for all plans; called the leave date below. Forecast vests and forecast ESPP purchases dated after it are left out of totals, Next vest, Coming up and the tax snapshot. An event on the leave date is included.
- The ESPP table still lists such purchases, flagged "Excluded"; the Future vesting chart draws such vests in a shaded region.
- Confirmed items are never left out.
- The count of left-out vests is shown.

## Plans

- A plan (`Settings.plans`: id, name, symbol, account, RSU withholding split, rounding and tax method, ESPP lookback default) is one person's equity from one employer. There is always at least one; the first (id `default`) holds every award and offering without a `planId`, or whose plan no longer exists. Settings stored before plans become the first plan when read; their withholding and ESPP defaults apply to every plan without its own.
- A new award or offering starts with its plan's symbol (when not set, that of the plan's latest record). An offering also starts with the plan's lookback default and the discount of its latest offering (else 15%). A plan added in Settings copies the first plan's withholding and ESPP defaults. Changing the plan of a new one updates the fields you haven't edited; an existing one keeps its values.
- Totals, the exclude-after date, tax rules, withholding bucket names, prices, splits and wash sales are for the household. US wash-sale rules count a spouse's purchases.
- Matching (links, deliveries, history start, sales, held check) runs once per account on that account's lots and activities (`accountViews.ts`). Plans that share an account are matched together. An account that can't be read leaves only its own lots unchecked.
- A merge import keeps the plans already stored; a plan with the same id is replaced.

## Owned and unvested

- Owned = shares held across lots: confirmed RSU net shares and confirmed ESPP purchase shares, minus mapped sales and shares sold or moved before tracking.
- Unvested = forecast RSU vests on or before the leave date, gross shares, valued at the current price.
- Total = owned + unvested. Prices are per symbol.
- These figures exist only inside the addon. Unvested and forecast shares are never written to Wealthfolio.

## Vest income by year

- Per calendar year, RSU vest income as the tax snapshot counts it (`vestIncomeByYear`): recorded vests at shares x FMV at vest; other vests at shares x the vest price above. Skipped vests are left out. Unrecorded vests after the leave date are kept apart as `afterLeave` (shaded, with a leave-date line on its year); the tax snapshot leaves them out. A vest with no price is counted as unpriced and adds nothing.
- Years run from two years before the current one (or the first vest year, if later) to the last vest year; empty years in between show as zero.

## Next vest and coming up

- Next vest: the earliest forecast vest dated today or later, summed across awards vesting that day.
- Coming up (up to 6, soonest first): later forecast RSU vests (the next-vest day is left out), forecast ESPP purchases dated today or later, and qualifying dates of purchases already made, if today or later.
- The future-vesting chart is a stepped cumulative series: zero today, a step on each vest date in range (3M, 6M, 1Y, 2Y, 3Y, 4Y, All), ending on the range end. Unpriced vests add shares but no value.

## ESPP

- One offering per subscription. A reset or a new subscription is a new offering.
- Subscription price (`offeringFmv`) is the price at offering. Purchase FMV is the price at purchase.
- Purchase price = (1 - discount%) x base, rounded to 4 decimals. Lookback on: base = lower of subscription price and purchase FMV. Lookback off: base = purchase FMV.
- You may enter a purchase price yourself. A blank field uses the formula.
- Amount paid = shares x purchase price, rounded to 2 decimals.
- Qualifying date (tax rules `us` only) = later of (offering date + 2 years) and (purchase date + 1 year), plus 1 day. A sale qualifies on or after that date, matching the IRS "more than 2 years / more than 1 year" tests.
- Status: "Qualified" when today is on or after the qualifying date, else "Not yet (N days)".
- Gain = current value - amount paid.
- Skipped purchases are hidden. Rows are sorted newest purchase first.

## Holding period and wash sales

Tax rules `us` only.

- RSU: a sale is long-term only if it is more than 1 year after the vest date (the "Long-term from" column is vest date + 1 year + 1 day), else short-term.
- Possible wash sale (`washSales`, derived, never stored): a sale (not a move or a sale before tracking) below its lot's cost, with another vest or ESPP purchase of the symbol (any status but skipped, not after the leave date, not the sold lot) within 30 days of the sale date, unless all of that lot's received shares (net of any sold to cover) went in the same sale: the same Wealthfolio activity, or for records without one the same day. The nearest one is named, with its award or offering. A flag only; no loss is disallowed and no basis is adjusted.

## Lots and Wealthfolio

### Lots and the equity account

- A lot is a confirmed vest (net shares, cost = FMV at vest) or a confirmed ESPP purchase (shares, cost = price paid). Lots of one RSU vest date and FMV form one delivery.
- Equity account: the account your shares arrive in (its plan's, in Settings). It must be active and in transactions mode.
- Held = lot shares - mapped sales and moves - sold before tracking. Realized gain = (sale price - cost) x shares over mapped sales; for ESPP the ordinary-income part is shown separately.

### Linking and logging

- A lot is in Wealthfolio when it is linked to one of the account's activities. Linking changes only the addon.
- Link candidates: a transfer in or buy of the symbol within the match window of the lot date (Settings; default 3 days for RSU vests, 10 for ESPP purchases). In a delivery of several same-day vests, a candidate whose quantity equals one vest's shares links that vest only (one deposit per award).
- Automatic link: an exact-quantity candidate, for the whole delivery or one vest, when its activity is exact for nothing else and its vests have no other exact candidate.
- In the review list, Link is one click for a single exact match; otherwise you choose from all transfers in and buys of the symbol, nearest date first.
- A delivery can be linked to several deposits; while they add up to fewer shares than the delivery (and none is shared with another delivery), it is a "partly linked" review item.
- Log adds an external transfer in at the vest FMV or ESPP price, after a confirmation, and links it. Wealthfolio skips a row it already imported from the addon, but not a duplicate of a hand-entered row, so link those instead.
- Don't track in Wealthfolio (`notTracked`): the lot is never offered for linking or logging. "Keep skipped" sets the same flag on a skipped vest or purchase. Both can be restored.

### History start

- The date of the symbol's first activity in the account. Lots before it (not-tracked lots excepted) are settled once: say how many shares of each were in the account at the start (the opening position); the rest are recorded as sold or moved before tracking, with no sell price and no realized gain.
- The opening position is the transfers in and buys on that date, leaving out activities linked to later lots and same-day deliveries of later lots. A lot must have been held at the start for at least the shares already mapped to later sales.

### Sales

- Each SELL or TRANSFER_OUT of the symbol in the account is mapped to lots. A transfer out is recorded as moved (`kind: "moved"`): the shares leave held and owned, with no sell price and no realized gain.
- A comment note `lot:RSU:<vest date>=<shares>` or `lot:ESPP:<purchase date>=<shares>` (several separated by commas) maps it automatically; otherwise pick lots by hand. A value that is not a positive number, an ESPP date matching purchases from more than one offering, or lots of one date at different costs make the note unusable. When exactly one lot holds exactly the sold quantity it is suggested. There is no FIFO default.
- Sell (from a lot's menu): offered when the lot has shares held and is in the equity account (linked, or in its opening position). Shares up to held, price above zero, fee zero or more and not above the proceeds, date not before the lot. Writes one SELL (not external) with amount = shares x price - fee and the lot note as comment, then stores the sale record for that activity. A per-click nonce in the import id keeps two identical sales apart.
- Sales and moves outside the equity account: a lot's menu can record one by hand (date, shares up to held, price for a sale, optional note). It has no activity and can be removed from the same menu.

### Sell to cover

- `Settings.rsuTaxMethod`, stored per vest as `VestEvent.sellToCover` when it is recorded. The lot is all actual shares; the withheld shares are a derived sale (`coverSales`, never stored) on the vest date at the cover price (default FMV), so held is still net.
- Log writes the TRANSFER_IN of all shares and a SELL of the withheld shares with its lot note.
- A SELL of exactly the withheld shares within the RSU match window, matching one cover sale only, is linked to the vest instead of being mapped. Removing that mapping only unlinks it; the cover sale stays.

### Stock splits

- `Settings.splits`; ratio = new shares per old share, effective on its date (shares acquired on the date are post-split). The addon keeps records in today's shares.
- Applying a split scales vests and purchases dated before it, offering FMVs of offerings before it, and stored sales before it (shares x ratio, per-share prices / ratio). With "unvested too", forecast and awaiting vests, forecast purchases and award totals on or after the date as well. Recorded vests and purchases on or after the date are not changed.
- Wealthfolio activities are read scaled by the product of later applied splits (lot-note counts too) and written back divided by it.
- A SPLIT activity of a tracked symbol (ratio in its amount) not in `Settings.splits` is decided after a read from the holdings of the equity accounts that record it. The held shares of the lots in the account are computed as recorded and as restated by the split:
  - only the restated figure matches Wealthfolio's holding: applied, with unvested restated;
  - only the current figure matches: kept with `recordOnly` (activities are scaled, records are not changed);
  - otherwise: a review item (Apply split, or "already in post-split shares"), holding back the held check for that symbol.
- A split from Wealthfolio keeps its `activityId`. When that activity is gone or its ratio differs, the split is taken back (inverse applied unless undone or record-only) and dropped; a changed one is then handled as new. A split recorded in the addon matches a Wealthfolio SPLIT of the same symbol, date and ratio.
- Wealthfolio records a split in each account. Activities of one symbol and ratio within 7 days of each other are one split, applied once; it is taken back only when every account has been read and none has it.
- Undo applies the inverse and keeps the split with `undone`, so it is neither counted nor applied again; Apply again replaces it.

### Review items

- Changes in Wealthfolio: after each read, a link to an activity no longer in the equity account, or a mapped sale whose SELL was deleted or changed (shares, date or type), becomes a review item to remove the link or mapping. A lot with more shares out than received is flagged.
- Past ESPP purchases: a forecast purchase whose date has passed (and is not after the leave date). Record purchase asks for shares, purchase FMV and price paid (empty uses the discount and lookback price); "No purchase was made" marks it skipped and hides it.
- Held check: after each read, per symbol, held shares of lots linked to the account or in its opening position are compared with Wealthfolio's holding there. A difference is raised only when the symbol has no open link, mapping or history item. "This difference is expected" stores both numbers (`reconcileAck`, per account); it comes back if either changes.
- Mark as received: a skipped vest asks for its actuals (FMV must be above zero); a skipped ESPP purchase shows its values to confirm first.

## Storage

- Vests and purchases carry `activityIds` (linked Wealthfolio activities) and optional `notTracked`. Sales carry `activityId`, the lot (`sourceType`, `sourceId`), shares and sell price, or `beforeTracking`.
- Keys: `eq:index`, `eq:settings`, `eq:award:<id>`, `eq:espp:<id>`, `eq:sales:<year>`, `eq:assets`.
- Values are JSON text. The index lists award ids, offering ids, sale years and modified stamps. Ids match `[A-Za-z0-9_.-]`, up to 64 characters.
- Size cap: 250,000 bytes for the whole serialized row `{addon_id, key, value}`, measured in UTF-8. Over it, saving throws `ValueTooLargeError` and nothing is written.
- Write order: records, then index. Delete order: index, then record. A crash leaves an unindexed record at worst.
- Repair index: keeps listed ids whose record exists, drops dangling ones, re-adopts named candidates, and re-checks sale years.
- Data schema is 3. Stored data and imports of any other schema are refused; only a replace import can overwrite stored data of an older schema.

## Export, import and tax snapshot

- Export is one JSON bundle: format `equity-core-export`, schema version, index, settings, awards, offerings, sales.
- Import checks format, schema version and the size cap before writing. Replace removes records not in the bundle, also when the stored data is of an older schema (only its ids are read); merge keeps them and needs stored data of the current schema. Settings are normalised: defaults filled in, unknown keys dropped.
- Tax snapshot (`buildTaxSnapshot`): a read-only JSON for one year. Kind `equity-tax-snapshot`, version 2, `asOf`, `year`, `taxRules`, `withholdingLabels` (the three bucket names), `vests`, `excludedAfterLeave`, `esppSales`, `esppUnmatched`.
  - Each vest: id (`<award id>:<vest id>`), symbol, currency (null when unknown), date, status (`actual`, `unconfirmed` past but not recorded, `forecast`), gross shares, fmv, income, withholding percents, and for `actual` only the tax withheld by bucket (`incomeTax`, `regionalTax`, `social`).
  - Unrecorded vests are priced like the vest price above (null when none) and use the award's split in effect; those after the leave date are left out and counted. Skipped vests are left out.
  - `esppSales`: the year's ESPP sales mapped to a purchase (moves and shares sold before tracking left out): id (`espp:<sale id>`), symbol, currency, date, shares, sale price, purchase date, qualifying, ordinary income and capital gain from `esppIncomeSplit` on the sold shares, holding period (`none` under tax rules `none`). `esppUnmatched` counts sales whose purchase is missing.
