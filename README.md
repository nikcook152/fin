# Fin

Single-owner finance tracker for one Node.js web process and PostgreSQL 18. The first GitHub login opens an empty vault setup screen. There is no account or data migration from the old service.

## Working with entries

After unlocking, type a title, Tab to the amount, then Tab to the category. Use the arrow keys to browse matches. Enter chooses the highlighted category or confirms a new one. Press Enter again to save, or use Ctrl+Enter to accept and save together. The date and entry type stay selected for the next entry. Positive expenses reduce the balance. A negative expense records a refund.

While typing in a new or existing entry, use **Alt+E** for expense or **Alt+I** for income without leaving the field. Escape dismisses suggestions, cancels an edit or leaves the form. Outside fields, use **E** for expense, **I** for income, **N** for the entry form, **/** for search and **?** for shortcuts. Use the pencil to edit any entry. Settings contains CSV import, export, passphrase changes and sign-out.

**Categories → Needs review** flags names used at most twice, unused for over six months or similar to another name. Choose **Replace** to preview a rename or merge across all dates and both entry types. Each batch of up to 50 entries commits together. Keep the vault open until the operation finishes. Use the status bar to finish interrupted changes or undo the last replacement before another write, dismissal, reload or lock. If the vault locks, check the remaining source entries and repeat the replacement. Undo only applies to the original entries in this session.

## Develop and test

Use current Node 24, npm, PostgreSQL 18 and Chromium. Run the tests as an unprivileged user on Linux or macOS.

```sh
npm ci
npm test
npx playwright install chromium
PGBIN="$(pg_config --bindir)" npm run test:integration
```

The integration tests use synthetic data. Each test creates a short-lived PostgreSQL cluster on a private Unix socket, applies the provisioning SQL without password prompts, races two migrations and runs a loopback web server. It simulates the GitHub token exchange and user endpoint. No account, external database, or real CSV is required. The server and test harness share a 128 MiB V8 old-space cap. This does not cap total process memory or simulate a production VM.

For interactive development use a separate local OAuth app and database. Use `http://localhost:3000` for the origin, append `/auth/github/callback` for the callback and use a loopback database host. Build with `npm run build` before `npm start`. Only the allowlisted built assets are served. The root index is a GitHub Pages transition notice.

## Upgrading an existing vault

Apply `002_entry_updates.sql` through the private migration runner before starting the new web release. It registers existing encryption nonces, including deleted entries, and introduces a vault-wide entry generation for conflict detection. Existing entries need no reimport. A stale edit triggers a refresh so the owner can review the latest data. Reimporting the original unchanged CSV leaves edited entries intact, so a comparison can legitimately show differences.

## Private database setup

1. Check the existing database's project, EU Central region, public-access toggle, private route, transport protection and backup scope. Confirm that additional logical databases can be restored. Keep previews off. A trial restore should target an isolated instance. Verify selective recovery of Fin without rolling back another app. [Nodion database documentation](https://www.nodion.com/en/docs/databases/).
2. On the private network, connect as the administrator to the existing maintenance database with psql. Run `\i db/provision.sql` once from the repository root. Supply distinct generated passwords at the two hidden prompts. This creates a separate database named `fin` and two login roles. It does not change existing database ACLs. Regrant any necessary provider monitoring or backup access explicitly. Never attach an administrator URL to the web process.
3. In an isolated private release environment with the exact code to deploy, install the locked dependencies and run `npm run migrate` with only the migration database credential. Stop on failure. The runner takes a transaction advisory lock, checks the ordered SHA-256 ledger and applies outstanding SQL atomically. Use a new numbered migration for changes and maintain compatibility with the prior release. Never set the migrator secret in a shared web environment.
4. As administrator on `fin`, run `\i db/verify.sql`. Check role attributes, TLS, connections, size and initial zero counts. Confirm actual connection denial to each sibling app's database for both Fin roles and in reverse. Each new sibling database must also revoke PUBLIC connection rights. [PostgreSQL grants CONNECT to PUBLIC by default](https://www.postgresql.org/docs/18/ddl-priv.html). Review any remaining access to provider databases separately with the provider.

## Configuration

Enter secrets directly in the appropriate service. Never commit them, include them in command arguments or put them in chat. URL-encode password components. Database URLs must have no query string.

| Setting | Where | Value |
| --- | --- | --- |
| FIN_DATABASE_URL | Web only | PostgreSQL URL for fin_app at main-db.internal, database fin |
| FIN_MIGRATION_URL | Migration only | PostgreSQL URL for fin_migrator at main-db.internal, database fin |
| FIN_DB_CA | Either process if needed | PEM trust anchor for verified TLS |
| FIN_ORIGIN | Web | https://fin.euc.nodionapp.net |
| GITHUB_CLIENT_ID, GITHUB_CLIENT_SECRET | Web | Dedicated GitHub OAuth app credentials |
| FIN_SESSION_SECRET | Web | Independent random 32 bytes or more, base64 encoded |
| PORT | Web | Supplied by Nodion |

Verified TLS is the default for the private hostname. Only if the provider confirms equivalent transport protection and no internal TLS, set `FIN_DB_TRANSPORT=verified-private-network` to explicitly disable database TLS. Loopback development connections use no TLS. Remove inherited database settings, including `DATABASE_URL`, `PGPASSWORD` and provider administrator attachments.

Register the production callback as **https://fin.euc.nodionapp.net/auth/github/callback**. The [GitHub OAuth authorization code flow](https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/authorizing-oauth-apps) uses single-use state, S256 PKCE and no scopes. Fin checks the numeric account ID from GitHub and discards the token. [Better Auth's GitHub provider](https://better-auth.com/docs/authentication/github) also requests email access, which Fin does not need. Keep deployment access separate. Use strong GitHub two-factor authentication, protect main and review releases.

## Cutover and verification

- After the private migration, merge to main for the existing GitHub-connected Nodion app. Keep one DS-G2-256MB process. The [Node buildpack](https://www.nodion.com/en/docs/nodejs/) runs the build and starts the server on PORT. Check `GET /ready` returns 204, anonymous `GET /api/vault` returns 401 and the public site serves only the new local assets. Ensure proxy logs omit OAuth query strings, cookies, credentials and request bodies. Check RSS, connection count, latency and disk during deployment and import. The runtime pool allows two connections per process.
- Confirm GitHub Pages serves only the transition notice. Avoid writes on any cached old page. Sign in with the owner account and check the explicit setup screen before creating a vault. Benchmark unlock on the intended devices. Lost passphrases cannot be reset. Preserve a protected independent backup.
- Choose **Settings → Import or verify CSV**. Review the local preview and fix invalid records. Use UTF-8 CSV, semicolon-separated text or TSV with the legacy columns `Date,Title,Amount,Category,Expense/Income`. ISO and day-first dates, signed dot or comma decimals and quoted multiline fields are supported. Empty categories become Misc. Signed cents are preserved. Balance is income minus expenses, so negative expenses are refunds. Limit each file to 10 MiB and 50,000 rows.
- Imports use 50-row atomic batches. Retry the same normalized file in the same order after an interruption. Vault-keyed identifiers preserve repeated rows and suppress retries even after passphrase changes. Reordering or editing the file creates a different import. Deleted rows retain only their identifiers, format and nonce. A retry will not resurrect them.
- Log out, open a fresh browser, unlock and select the file again **without importing**. Confirm zero missing and extra rows. The comparison checks all five normalized fields including multiplicities. Check dates, income, expenses, balance, filters, monthly cash flow and both category breakdowns against independent records. CSV exports are unencrypted. Protect them and open as text to avoid executing spreadsheet formulas.
- After acceptance, retire Pages. The owner handles retirement of the old backend. If checks fail, pause writes, preserve both stores and the original CSV and use a compatible release or an isolated restore. The legacy frontend cannot read this vault.

## Privacy limits

Sessions are opaque, host-only, HttpOnly and Secure. They expire after 30 minutes or process restart. The browser locks after 10 idle minutes. A locked browser still has a session until sign-out or expiry. A stolen session may permit destructive changes. Keep backups.

The local worker derives a wrapping key using the [64 MiB Argon2id profile](https://www.rfc-editor.org/rfc/rfc9106.html#section-4). The browser encrypts each new or edited record with a fresh nonce using [AES-256-GCM](https://developer.mozilla.org/en-US/docs/Web/API/AesGcmParams) and authenticates the vault, row and version. Passphrase changes rewrap the same data key. Old key backups remain decryptable with the old passphrase. The service sees identity, encrypted sizes, counts and access patterns. Database copies allow offline passphrase guesses. The browser and deployed JavaScript must be trusted.
