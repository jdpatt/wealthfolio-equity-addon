# Phase 0 probe runbook

Throwaway addon pair: `equity-probe-a` (no `contributes`, registers nav and route at runtime) and `equity-probe-b` (declares route + sidebar link). Both install side by side. Record everything in `docs/phase-0-results.md`.

## 0. Build
```
pnpm install
pnpm --filter probe build
```
Outputs `packages/probe/dist-zips/equity-probe-a.zip` and `equity-probe-b.zip` (entries `manifest.json`, `dist/addon.js`). Note the Wealthfolio version (Settings > About) in the results file.

## 1. Scratch profile and seed data
1. Profile menu > **Add profile** (name it `Scratch`). It opens with its own empty dashboard. Never run this against the live profile. (Exact menu labels are unverified; adapt.)
2. Create accounts, all names starting `SCRATCH-` (writes are locked to those):
   - `SCRATCH-Cash` - cash account.
   - `SCRATCH-Hold` - **Holdings** mode taxable account with 100 shares of a real ticker (e.g. VTI) so a quote exists.
   - `SCRATCH-Txn` - **Transactions** mode taxable account: two BUY lots of the same (or another) real ticker at different prices/dates (e.g. 10 sh 14 months ago, 10 sh 6 months ago).
   - In `SCRATCH-Txn` also add one DIVIDEND and one INTEREST activity (for P7).
3. Create a goal titled `SCRATCH-Retirement` (type retirement) and fund it from `SCRATCH-Hold` in the UI (for P6).
4. Let the app fetch quotes. Take a backup now (name it `pre-probe`) for P5 restore.

## 2. Install
Settings > Add-ons > install from file. Install `equity-probe-a.zip`, approve the permission dialog (**P10: screenshot it**: note risk levels, the category list, any "detected" markers), then the same for `equity-probe-b.zip`.
Variant A should boot immediately after install. Open the panel from the sidebar item (A: "Probe A", B: "Probe B").

## 3. Probes
Each button appends a result to the on-screen log and to storage `probe:results`. Use **Copy results as markdown table** / **Export JSON** and paste into `docs/phase-0-results.md`. (If the clipboard is blocked in the sandbox, select text in the box that appears.)

- **P1 Launch.** With A installed: fully quit the app, start it, open the dashboard only (never the probe page). Did a toast "probe-a booted at HH:MM:SS" appear? Time from window shown to toast. Repeat for B (expected: no toast until you click "Probe B"). Also switch profiles away and back and note whether A boots again. Press **P1 boot status** in the panel: `probe:boots` lists every boot with timestamps.
- **P2 Runtime route.** In A open the sidebar page (does it open, survive navigating away and back, survive app restart?). Press **P2**: records ctx keys (confirm `sidebar` and `router` are top-level, not `ctx.api.ui`), the exact error for a wrong-namespace route, and whether a route id not in `contributes.routes` is accepted under its own namespace.
- **P3 Badge.** A: 3 s after boot the sidebar label should change to "Probe A (2)". Observe live relabel (no restart). Press **P3 relabel sidebar** repeatedly and see the label update (A and B; B tests a runtime add over a declared id). Press **P3 toast**. Record that no badge API exists.
- **P4 Quotes.** Select nothing special; press **P4 run**. Record asset id format, history length, `firstIsNewer`, first/last dates and closes versus the price shown in the app, elapsed ms, and what the bogus id did (returned `[]` or threw, with name/message).
- **P5 Storage.** Press **P5 write sizes** once. Expect 50k/100k/200k/max written and verified, `max+1` and `300k` rejected (record error text), key-rule table. Then press **P5 verify persisted** after each step, and record the result each time:
  1. Immediately (baseline).
  2. After fully quitting and restarting the app.
  3. After reinstalling the same zip over the top (update path; storage should be kept).
  4. After a backup then restore: Settings > backup the profile (note which backup type), make a change (**P5 clean**, then verify shows no index), restore the backup, reopen the probe, verify. Also restore into a second new scratch profile if possible.
  5. After uninstall then reinstall: verify (expected: empty, `NO INDEX FOUND`). Re-run **P5 write sizes** afterwards to continue.
  Also check `probe:results` and `probe:boots` survive the same steps (they are written automatically).
- **P6 Goals.** Press **P6 read goals + funding** and save the shape for the retirement goal. Then select `SCRATCH-Retirement`, a funding account, a percent, and press **P6 saveFunding** (confirm dialog). Open the goal / retirement projection in the app and note whether it changed. Record that no extra-income input exists.
- **P7 Income.** Press **P7 income summary**. Record period labels, `byType` keys (DIVIDEND/INTEREST), per-account split (there is none in the call), and whether the HOLDINGS-mode account shows any income.
- **P8 Activities.** Select account `SCRATCH-Txn` and one of its held assets. Run candidates one at a time (each confirms; each takes snapshots before and after and waits 3 s). The log shows a diff of quantity, cost basis, market value, returns and activity count. After each, **also note the app's own net contribution, TWR and MWR** (Performance page; the SDK exposes only simple gain/return) and note whether the recalculation needed a manual refresh (press **Snapshot state** again later). **Delete the created activities in the app** (comment tag `probe-p8-*`) before the next candidate, so results are not cumulative. Also record whether `metadata.flow.is_external` was honored for (b) vs (b2).
- **P9 Mode switch (manual in the app).** Select `SCRATCH-Hold`. 1) **Snapshot state** with label `hold-before`. 2) In the app, switch the account Holdings > Transactions (note any warning text). 3) **Snapshot state** `txn-after-switch`; press **Diff last two**. Check dashboard valuation history before/after the switch date. 4) Add opening BUY lots dated before the first snapshot, snapshot `opening-lots`. 5) Add a partial SELL, snapshot `after-sell`; compare `realized` with a hand calculation (FIFO). 6) Switch back if the app allows; snapshot again. Note whether lots are exposed (`lots` count) or only totals. Snapshots live in memory for diffing, but every snapshot is also in the persisted results log.
- **P10 Permissions.** Press **P10**: it calls `settings.get`, which is not declared. Expect an `AddonPermissionDenied` error and one host toast. Also record the install dialog contents from step 2.

## 4. Cleanup
Uninstall both addons (clears their storage), delete the scratch profile when finished. Nothing here touches the live profile.
