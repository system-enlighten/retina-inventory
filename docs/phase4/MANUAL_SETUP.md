# Retina Inventory staging setup and access

Use the existing [supabase-migration branch](https://github.com/system-enlighten/retina-inventory/tree/supabase-migration) and a dedicated Vercel staging project. Follow steps 1–5 before approving a data import. The runtime deliberately rejects Vercel Production deployments. The test target must be a **protected Preview deployment**, even in the dedicated test project.

## 1. Create and identify the Supabase project

1. In the authorized Supabase organization, select **New project** and name it `retina-inventory-staging`. Create a unique database password and put it in the approved secret manager. Confirm the new project is separate from the production and Enlighten projects.
2. For India-based testers or India data residency, select the specific **South Asia (Mumbai)** region `ap-south-1`. Use the matching Vercel Function region **Mumbai `bom1`**. The recommendation assumes your users or approved data location are in India. If the owner requires another geography, choose that specific Supabase region and its closest Vercel Function region before provisioning. Supabase project region cannot be changed in place. [Supabase regions](https://supabase.com/docs/guides/platform/regions) · [Vercel regions](https://vercel.com/docs/regions)
3. Copy the project's reference from the new project dashboard. In **Connect**, copy the dashboard-provided **Session pooler** URL for the migration operator if it uses IPv4. A direct URL works for an IPv6-capable operator. For Vercel choose the shared **Transaction pooler** URL for the tested serverless runtime, or Session pooler if your environment requires it. Use the dashboard's exact host. The pooled username for the runtime login is `retina_runtime.<staging-ref>`. The scripts require database `/postgres` and a URL without query parameters. Percent-encode password characters and keep TLS verification enabled. [Supabase connection modes](https://supabase.com/docs/guides/database/connecting-to-postgres)

## 2. Apply the migrations to the staging project only

Open the **new project's SQL Editor** and run these files in order, once on a fresh database. If using a tracked Supabase CLI migration workflow, confirm the project ref shown by the CLI before running it.

1. [20261215000100_retina_schema.sql](https://github.com/system-enlighten/retina-inventory/blob/supabase-migration/supabase/migrations/20261215000100_retina_schema.sql)
2. [20261215000200_retina_integrity.sql](https://github.com/system-enlighten/retina-inventory/blob/supabase-migration/supabase/migrations/20261215000200_retina_integrity.sql)
3. [20261215000300_retina_runtime.sql](https://github.com/system-enlighten/retina-inventory/blob/supabase-migration/supabase/migrations/20261215000300_retina_runtime.sql)

Set the staging marker, replacing the placeholder with the reference copied in step 1.

```sql
INSERT INTO retina_inventory.migration_environment(project_ref, purpose)
VALUES ('<staging-project-ref>', 'retina-inventory-staging');
```

Provision two dedicated PostgreSQL login roles, `retina_runtime` and `retina_reconciler`, with unique staging-only credentials. Set passwords in an approved PostgreSQL client/secret workflow. Run [retina-runtime-grants.sql](https://github.com/system-enlighten/retina-inventory/blob/supabase-migration/supabase/retina-runtime-grants.sql) as the owner and grant read access for the restricted reviewer.

```sql
GRANT USAGE ON SCHEMA retina_inventory TO retina_reconciler;
GRANT SELECT ON ALL TABLES IN SCHEMA retina_inventory TO retina_reconciler;
```

Keep `retina_inventory` outside the Supabase Data API exposed schemas. The reconcile login can see private source evidence. Store that credential separately from the Vercel runtime login.

From the SQL Editor, confirm the staging marker and the Phase 3 tables before touching business data.

```sql
SELECT project_ref, purpose FROM retina_inventory.migration_environment WHERE singleton;
SELECT to_regclass('retina_inventory.api_registers') AS api_registers,
       to_regclass('retina_inventory.api_bootstrap') AS api_bootstrap,
       to_regclass('retina_inventory.stock_movements') AS stock_movements;
SELECT has_table_privilege('retina_runtime', 'retina_inventory.api_registers', 'SELECT') AS runtime_can_read_registers,
       has_table_privilege('retina_runtime', 'retina_inventory.source_records', 'SELECT') AS runtime_can_read_source_evidence;
```

Expect the correct staging project reference, three relation names, `true` for runtime register access, and `false` for source-evidence access.

## 3. Create the Vercel staging Preview

1. Import the GitHub repository into a **separate Vercel project**, for example `retina-inventory-staging`. Keep that project's Production settings empty. Set **Functions Region** to `bom1` if using the Mumbai database. Use **Deployments → Create Deployment** or an approved Git preview workflow on `supabase-migration`, targeting **Preview**. Check that the selected deployment details show that branch and Preview. Use the stable branch Preview URL as the origin and keep Deployment Protection enabled. [Vercel Function regions](https://vercel.com/docs/functions/configuring-functions/region)
2. Under **Settings → Environment Variables**, select **Preview** and scope each value to `supabase-migration` when the dashboard offers a Git branch selector. In a dedicated project with no other testing branches, Preview-only scope is sufficient. Avoid all Production selections and the existing live domain. Redeploy the Preview after changing values. The sole database integration is the server-side PostgreSQL URL. [Vercel environment settings](https://vercel.com/docs/environment-variables)
3. Give the existing OAuth owner the exact Preview origin. If already authorized, use the corresponding client ID. Otherwise configure an approved staging-only OAuth client/origin and use that client on both sides. Do not edit the production OAuth configuration. No client secret is used by this GIS ID-token flow. [Google OAuth browser client setup](https://developers.google.com/identity/gsi/web/guides/get-google-api-clientid)

### Exact Vercel Preview variable names

| Access needed | Variables implemented by the runtime |
| --- | --- |
| Core database and session | `RETINA_STAGING_PROJECT_REF`, `RETINA_STAGING_RUNTIME_DATABASE_URL`, `RETINA_STAGING_ORIGIN`, `RETINA_STAGING_SESSION_SECRET`. Use a random staging session secret of at least 32 characters. Set `RETINA_PRODUCTION_PROJECT_REF` when known as an exclusion guard. `RETINA_STAGING_RUNTIME_DB_CA` is an optional inline PEM if the default trust store is insufficient. Vercel supplies `VERCEL_ENV`. |
| Google login | `GOOGLE_CLIENT_ID` and `VITE_GOOGLE_CLIENT_ID` must match. Only `VITE_GOOGLE_CLIENT_ID` belongs in client-side configuration. |
| Drive upload | `RETINA_STAGING_DRIVE_SERVICE_ACCOUNT_EMAIL`, `RETINA_STAGING_DRIVE_PRIVATE_KEY`, `RETINA_STAGING_DRIVE_FOLDER_ID`. Authorize creation in the test folder, and provide staging test users with intended Drive Viewer permissions for download checks. |
| Finance and restricted views | `RETINA_ADVANCE_CLEARING_HEAD` is required for estimate advance posting. Review `RETINA_BANK_HEAD` (default `Kotak`), `RETINA_INVOICE_REVENUE_HEAD` (default `Luminaire Sales`), and `RETINA_ADVANCE_LIABILITY_HEAD` (default `Customer Advances`). `RETINA_SUPPLIER_MASTER_PASSWORD` is required to unlock the staged supplier view. `RETINA_RD_ID` and `RETINA_RD_PASSWORD` are optional legacy bootstrap settings. |
| Optional integrations | `RETINA_GEOCODING_KEY`; `OPENAI_API_KEY`, `OPENAI_PRODUCT_MODEL`, `OPENAI_MOM_MODEL`; approved read-only `ENLIGHTEN_API_URL` and `ENLIGHTEN_CONNECTOR_SECRET`, or `ENLIGHTEN_SUPABASE_DATABASE_URL` and `ENLIGHTEN_DB_CA` (the code also accepts `SUPABASE_DB_CA` for that connector's certificate). Fixtures can stand in for these services. |
| Optional pickup worker | `CRON_SECRET`, `RETINA_STAGING_NOTIFICATION_URL`, `RETINA_STAGING_NOTIFICATION_TOKEN`, `RETINA_STAGING_PICKUP_RECIPIENT`. Use a test recipient and a relay that honors the job's idempotency key. Preview jobs are tested by direct authorized invocation or a separately approved external scheduler. |

## 4. Grant source access and capture a read-only export

- **Sheets Viewer**. Give the existing authorized service account Viewer access where its current policy permits reuse. Prefer approved Application Default Credentials or a credential file kept outside Git. The exporter requests `https://www.googleapis.com/auth/spreadsheets.readonly`. Supply the exact effective Vercel workbook selected by `GOOGLE_SHEET_ID`, the actual Apps Script backing workbook selected by `RETINA_SHEET_ID` or the bound workbook, the effective Supplier Master workbook, and the historical purchase workbook if configured. The Vercel and Apps Script IDs may be identical. Provide extra reference workbook IDs only when owner-confirmed as active authority.
- **Apps Script read access**. Supply the deployed project ID, deployment ID, version numbers, manifest and named owner. Export deployed `Code.gs`, `Production.gs`, `Accounts.gs`, `Crm.gs`, `Rnd.gs`, `Service.gs`, `appsscript.json`, any extra deployed files and external library versions. Each trigger owner supplies the handler, type, workbook/timezone, schedule, enabled state, last-run evidence and external caller inventory, or confirms none. With an owner-authorized OAuth identity, the version exporter uses `script.projects.readonly`. It cannot enumerate another owner's triggers.
- **Drive metadata and test users**. Supply the production folder/file identity map and existing ACL evidence through an authorized metadata reader using `drive.metadata.readonly`. Include files outside the configured folder and customer-visible documents. The test writer operates only in the separate staging folder, and staging personas need the relevant Drive Viewer grants. Keep the existing folder, file IDs, links and ACLs unchanged.
- **Testing identities and control totals**. Provide approved Gmail identities for Admin, Manufacturing assembly and warehouse/store, Marketing, Sales, Purchase, Accounts, Patent & Legal, and HR. Include R&D lead/member, distinct teams and a revoked employee, plus Finance/stock owner-approved snapshot cutoff and independent control totals. Share IDs, approvals and vault grants through approved private channels.

Local export/import settings are **separate** from Vercel. Use `RETINA_EXPORT_PRIMARY_SHEET_ID`, `RETINA_EXPORT_SCRIPT_SHEET_ID`, `RETINA_EXPORT_SUPPLIER_SHEET_ID`, and either `RETINA_EXPORT_PURCHASE_HISTORY_SHEET_ID` or `RETINA_EXPORT_HISTORY_DISABLED=true`. Optional `RETINA_EXPORT_REFERENCE_SHEET_IDS` is a comma-separated list. `GOOGLE_APPLICATION_CREDENTIALS` is optional when ADC is already configured. Local PostgreSQL scripts use `RETINA_STAGING_PROJECT_REF`, `RETINA_STAGING_DATABASE_URL` for authorized administration, `RETINA_STAGING_RECONCILE_URL` for read-only review, optional `RETINA_PRODUCTION_PROJECT_REF`, and optional `RETINA_STAGING_DB_CA_FILE`. [Local environment template](https://github.com/system-enlighten/retina-inventory/blob/supabase-migration/scripts/retina-migration/.env.example)

From the checkout, run `npm ci`. Keep the environment file and outputs in a private directory outside Git.

```powershell
$retinaPrivate = 'C:/RetinaStagingPrivate'
node --env-file="$retinaPrivate/retina.env" scripts/retina-migration/export-sheets.mjs "$retinaPrivate/source.json" --verify
node scripts/retina-migration/inspect-snapshot.mjs "$retinaPrivate/source.json" "$retinaPrivate/policy.json" "$retinaPrivate/review"
node scripts/retina-migration/export-google-evidence.mjs drive "$retinaPrivate/review/drive-request.json" "$retinaPrivate/drive.json"
node scripts/retina-migration/export-google-evidence.mjs script "$retinaPrivate/script-request.json" "$retinaPrivate/script-evidence.json"
```

Set the owner-approved `openingAsOf` and required decisions in the private import policy. The planner writes a private discrepancy list and derives the Drive request from recognized file references. The Apps Script request JSON contains `scriptId` and `versionNumbers`. The optional `--verify` rereads all authorized workbooks and flags differences. It cannot freeze cells. Use an owner-approved immutable snapshot if a consistent live read cannot be obtained.

## 5. Connectivity and approval

Before import, open `https://<protected-preview-host>/api/retina-staging-ready` using your authorized Vercel Preview access. Expect HTTP 503 with `environment: "retina-staging-preview"`, `databaseConnected: true` and `baselineReady: false` after the staging pooler, grants and marker are valid. If `databaseConnected` is false, check the project ref, TLS, role grants and URL in the private Preview settings. After approved bootstrap the same endpoint should return 200 with both flags true. The endpoint returns 404 on Production targets.

**Approval gate**. Provide explicit approval for the exact staging project reference, snapshot and policy digest, approved source cutoff and Finance/stock owner decisions before running either database-loading command. The local read-only export and planner do not enter business data into staging.

Once approved, run the [Phase 2 import and reconciliation commands](https://github.com/system-enlighten/retina-inventory/blob/supabase-migration/docs/phase2/SUPABASE_SETUP.md#3-inspect-resolve-and-stage-the-baseline), then the [Phase 3 runtime bootstrap](https://github.com/system-enlighten/retina-inventory/blob/supabase-migration/docs/phase3/STAGING_SETUP.md#1-prepare-the-approved-staging-baseline). Finally sign in as a staged user and verify `me` returns the correct name, role and departments. Run the protected Preview tests with isolated fixtures before proposing cutover.

Before the first workflow write, run the [Phase 4 reconciliation](DATA_RECONCILIATION.md) using the same snapshot, policy and Drive manifest. Follow the [end-to-end Preview checklist](END_TO_END.md) to collect OAuth, Drive and workflow evidence.
