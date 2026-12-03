# wealthfolio-equity

Wealthfolio addon for equity compensation (RSU + ESPP).

- `docs/scope/equity-plugin-scope.md`: scoping doc (sanitized; fictional issuer ACME)
- `docs/decisions/equity.md`: binding design decisions after Phase 0
- `docs/phase-0-results.md`: runtime evidence behind those decisions (Wealthfolio 3.13.1)
- `docs/sdk-facts.md`: verified SDK/host facts for Wealthfolio 3.13.1
- `packages/equity-core`: framework-free calc + storage model (no SDK)
- `packages/equity-addon`: the addon (Phase 1, read-only)

Never commit real award data, share counts, account ids or screenshots.
