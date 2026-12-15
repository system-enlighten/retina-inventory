# Retina Inventory Phase 2 staging setup

This phase adds the isolated database, Google evidence export, baseline import and reconciliation tools. The existing Vercel function and frontend continue to use their current backend. Phase 2 does not include application routing, live credentials, a production import, or production workflow certification. See the [Phase 1 plan](../MIGRATION_PLAN.md) and [required owner inputs](REQUIRED_INPUTS.md).

## 1. Create the isolated project

1. Create a **new Supabase project exclusively for Retina Inventory staging**. Confirm the staging project reference on the Supabase Connect page. It must differ from every production project and the Enlighten project. Use a test Drive folder in a separate test or approved staging shared drive for any later upload tests. Use an access-restricted directory outside the Git checkout for credentials, snapshots, policies and raw reports.
2. In the staging project SQL editor, or with `psql` using its direct/session-pooler connection, execute [the schema migration](../../supabase/migrations/20261215000100_retina_schema.sql) then [the integrity migration](../../supabase/migrations/20261215000200_retina_integrity.sql). Each is transactional. Apply once to a clean project using the SQL editor, or use the Supabase CLI migration ledger on a checkout linked **only** to the new staging project. The files assume the standard Supabase roles `anon`, `authenticated` and `service_role`.
3. In the same staging project, set the marker once using the verified staging project reference. Keep the schema out of the Data API's exposed schemas. Browser roles, including the Supabase API service role, have no grants on the schema or routines.

```sql
INSERT INTO retina_inventory.migration_environment(project_ref,purpose)
VALUES ('<staging-project-ref>', 'retina-inventory-staging');
```

4. Obtain the staging migration connection with rights to the schema. The migration owner (for example the staging project SQL owner) can perform the first baseline import. Create a staging-only read login for reconciliation. Provision its password with Supabase's approved credential process outside scripts and SQL history. The reconciliation role needs read access to the raw evidence, including sensitive source data, so restrict access to authorized reviewers. Grant only the read permissions required.

```sql
GRANT USAGE ON SCHEMA retina_inventory TO retina_reconciler;
GRANT SELECT ON ALL TABLES IN SCHEMA retina_inventory TO retina_reconciler;
```

5. Use TLS with certificate verification. On an IPv4-only client, choose the Supabase session pooler and use its project-qualified user in the connection URL. For direct access use the dedicated staging database hostname. Scripts also verify the host/username project reference and the staging marker. Set `RETINA_PRODUCTION_PROJECT_REF` when known as an additional separation check. Keep the database URL free of query parameters. Supply the Supabase CA certificate path separately if your client trust store requires it. [Supabase PostgreSQL connections](https://supabase.com/docs/guides/database/connecting-to-postgres)

## 2. Prepare the migration workspace

Use Node.js 22 or newer. Check out `supabase-migration` and run `npm ci` in the checkout. The migration scripts use the repository's existing `google-auth-library` and `pg` dependencies. They do not require Vercel development mode or Vercel environment sync.

To reproduce the synthetic verification in a disposable checkout, run `npm install --no-save --package-lock=false @electric-sql/pglite` followed by `node scripts/retina-migration/verify-synthetic.mjs`. It uses an in-memory PostgreSQL runtime and makes no Google or Supabase calls. The fixtures cover both SQL migrations, raw and typed import, rollback on blocked evidence, same-input replay, different-baseline rejection, permissions, opening stock, dispatch constraints, posted journal immutability and atomic invoice receipt posting.

Copy the [environment template](../../scripts/retina-migration/.env.example), [import policy](../../scripts/retina-migration/import-policy.example.json) and [finance controls](../../scripts/retina-migration/finance-controls.example.json) to the restricted directory. Outside the checkout, fill the required workbook IDs and staging URLs. Use viewer access for Google Sheets and approved Application Default Credentials (ADC) or the `GOOGLE_APPLICATION_CREDENTIALS` file path. If using ADC for a different Google identity on the evidence step, authenticate as that identity before running the command.

The examples below run in PowerShell from the repository root. Choose a private directory whose ACLs allow only the migration operators. Keep files outside Git even when using a service account and Unix file mode 0600.

```powershell
$retinaPrivate = 'C:/RetinaStagingPrivate'
node --env-file="$retinaPrivate/retina.env" scripts/retina-migration/export-sheets.mjs "$retinaPrivate/source.json"
```

`export-sheets.mjs` performs read-only Sheets API GETs across all tabs of each authorized workbook, including hidden tabs with grid data. It retains row numbers and columns, entered/effective/formatted values, formulas, dates, notes, hyperlinks, named ranges and workbook structure. Confirm a consistent source window with the owner. The structure check can detect tab/schema changes during extraction. Cell-only changes or independent Apps Script writes across pages can still produce inconsistent data. Capture a second read-only snapshot and compare data or use an owner-provided immutable copy when concurrent writes are possible. [Sheets API](https://developers.google.com/workspace/sheets/api/reference/rest/v4/spreadsheets/get)

For Apps Script evidence, provide a private JSON document with `scriptId` and `versionNumbers` (positive integer list). The script uses an interactive owner-authorized Google identity with the Apps Script read scope. Obtain the deployed version numbers and trigger inventories from the owners as described in [required inputs](REQUIRED_INPUTS.md). The code exports the exact versioned project files and metadata.

```powershell
node scripts/retina-migration/export-google-evidence.mjs script "$retinaPrivate/script-request.json" "$retinaPrivate/script-evidence.json"
```

## 3. Inspect, resolve and stage the baseline

1. Set `openingAsOf` to the approved local business date. Run the private source planner. It produces candidate rows, blocking issues and a Drive file-ID request derived from the recognized attachment references. A nonzero exit after writing the plan indicates unresolved issues. Inform the attachment owner of unrecognized URL formats and additional files/folders; extend the private request accordingly. For shared Drive files, run the read-only metadata export with an identity that can list permissions. A viewer may not be able to enumerate ACLs. Obtain owner evidence for any unavailable ACL.

```powershell
node scripts/retina-migration/inspect-snapshot.mjs "$retinaPrivate/source.json" "$retinaPrivate/policy.json" "$retinaPrivate/review-initial"
node scripts/retina-migration/export-google-evidence.mjs drive "$retinaPrivate/review-initial/drive-request.json" "$retinaPrivate/drive.json"
```

2. Review discrepancies with stock, finance and access owners. Update a private copy of the policy only with approved decisions. Rerun the planner with the Drive evidence and choose a new output directory. Examples of policy choices:

   - `stockBySku` maps the canonical SKU to `{"model":"register","reason":"<owner approval>" }` or to `legacy`. Exactly one model supplies opening lots for each overlapping SKU. Where primary and Apps Script workbooks differ, set `legacyStockWorkbook` to `primary` or `script`, with `legacyStockDecision`. `skuAliases` maps known aliases to a canonical SKU. Do not approve duplicate stock or mismatched units by aggregation.
   - `accountsSource` can be `dedicated` or `fallback`, with `accountsDecision`. For a side-register revision mismatch, `sideRevisions` requires an owner note keyed by the exact side tab title before selecting the side data, matching legacy read precedence. If that precedence would drop correct history, obtain a consistent replacement export for staging.
   - `invoiceReceipts` is keyed by the exact Accounts receipt ID. An approved `matched` disposition requires `invoicePaymentReference` with the same amount and a `reason`. `counted` records an independent Accounts receipt exactly once when the journal and reference are present and counting it will fit the verified invoice amount. `outside_invoice` leaves the original receipt and its postings as evidence, with an explicit reason. No source row is rewritten. Conflicting invoice totals, malformed IDs, unbalanced journals and unknown source shapes require evidence or a reviewed mapping change.
   - Independent finance controls use exact minor-unit decimal strings. Key `invoiceOutstandingMinor` by original invoice number. Key `accountClosingMinor` by JSON-stringified `[currency,accountName]` and `partyLedgerClosingMinor` by `[currency,partyId]`. Provide `asOf` in ISO local date format and have the owner verify the reconciliation date and control values.

3. Stage immutable raw evidence first. Apply once the policy and source mappings are ready. Apps Script blobs and further exports stay in restricted storage. Use `--evidence` if Drive metadata is pending and omit the optional final parameter.

```powershell
node --env-file="$retinaPrivate/retina.env" scripts/retina-migration/import-postgres.mjs --evidence "$retinaPrivate/source.json" "$retinaPrivate/policy.json" "$retinaPrivate/drive.json"
node --env-file="$retinaPrivate/retina.env" scripts/retina-migration/import-postgres.mjs --apply "$retinaPrivate/source.json" "$retinaPrivate/policy.json" "$retinaPrivate/drive.json"
```

The same snapshot, destination and policy can be retried safely. The identity includes the bundled reference inputs and Drive manifest. An import lock serializes baseline writers. The typed baseline is committed together after constraints pass. Blocking conflicts or SQL row failures leave a raw evidence run and issue records, with the typed transaction rolled back. `--apply` exits 2 in that case. A changed snapshot or policy is a new rehearsal. Use a fresh staging project/schema once a baseline has already applied. There is no incremental merge or historical overwrite in Phase 2.

## 4. Run validation and reconciliation

```powershell
node --env-file="$retinaPrivate/retina.env" scripts/retina-migration/reconcile.mjs "$retinaPrivate/source.json" "$retinaPrivate/policy.json" "$retinaPrivate/results-01" "$retinaPrivate/drive.json" "$retinaPrivate/controls.json"
```

Use `-` in place of the Drive JSON if supplying finance controls without Drive evidence. The read-only transaction checks database contents against raw hashes and typed field projections, inventory openings against the approved single source, legacy stock balance continuity where the history supports it, invoice outstanding, bank reconciliation, balanced postings and finance owner controls. It writes `INVENTORY_RECONCILIATION.md`, `ACCOUNTS_RECONCILIATION.md` and `validation-private.json`. Treat the JSON as sensitive. Exit 2 means the baseline is incomplete or a blocking discrepancy was detected. A zero exit with unsupplied owner controls or review-only findings does not establish production parity.

Post-import invoice receipt posting is disabled on every imported invoice. After approval, an Accounts-authorized trusted server can use `post_invoice_payment` for an explicitly enabled issued invoice whose party, A/R opening and source balance have been reconciled. The routine locks and revises the invoice row, verifies unique reference and amount, writes the cash/bank debit and party A/R credit to one posted journal, updates the receipt evidence through `invoice_payments`, and returns the existing payment for an exact replay. Run live-like concurrency, service-role denial, stock count and historical receipt fixtures in staging before enabling any application route. Issuance, full job commands, notifications, OAuth and Vercel API wiring stay with the next application phase.
