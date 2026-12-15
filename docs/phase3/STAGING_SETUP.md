# Retina Inventory Phase 3 staging runbook

Phase 3 changes the Vercel handler in the migration branch. It installs no production routing, scheduler, secrets or Google configuration. The runtime explicitly refuses a Vercel production target and only connects to a matching Retina staging project with an initialized database marker. Keep the existing domain, production environment and live backend in service until a later approved cutover.

## 1. Prepare the approved staging baseline

1. Create or identify a **dedicated Retina Supabase staging project**. Follow the [Phase 2 runbook](../phase2/SUPABASE_SETUP.md) and collect the [exact source access and finance inputs](../phase2/REQUIRED_INPUTS.md). Obtain the deployed version of the six Apps Script files and manifest, project/deployment versions, and an owner-by-owner trigger and external caller inventory. The Git source does not establish the installed production trigger list.
2. Apply the Phase 2 migrations. Read/export the Vercel primary inventory workbook, the deployed Apps Script backing workbook (same ID if confirmed), Supplier Master, and optional `M_Purchase_Detail` workbook. Include hidden tabs, raw register revisions, rows and Drive evidence. The Phase 2 exporter uses read-only access. Use a consistent snapshot and keep all output in restricted storage.
3. Fill the Phase 2 import policy and independent controls. Approve the source of overlapping stock, previous invoice payments and Accounts discrepancies. Apply the exact baseline and run Phase 2 validation, inventory and Accounts reconciliation. A blocking discrepancy prevents use of that baseline. Preserve the private source, policy and Drive evidence files used for the exact applied run.
4. Apply [the Phase 3 runtime migration](../../supabase/migrations/20261215000300_retina_runtime.sql) to the **same staging project**. The migration adds runtime register records, durable request references, attachment upload reservations, operational retirement markers and the pickup outbox. The original documents and opening journals remain historical evidence.
5. Run the runtime bootstrap with the same environment, snapshot and policy as the applied Phase 2 run. The command validates that the exact run was applied. Repeating it on that baseline is safe. It copies the approved live register shapes and original revisions into PostgreSQL, without moving the historical Accounts fallback into the Manufacturing read model.

```powershell
$retinaPrivate = 'C:/RetinaStagingPrivate'
node --env-file="$retinaPrivate/retina.env" scripts/retina-migration/bootstrap-runtime.mjs --apply "$retinaPrivate/source.json" "$retinaPrivate/policy.json" "$retinaPrivate/drive.json"
```

Use `-` or omit the last argument if the approved Phase 2 run had no Drive evidence manifest. Writer/reader credentials from Phase 2 stay separate from the Vercel runtime login.

## 2. Configure an isolated Vercel Preview deployment

1. Create a separate staging Vercel project or protected preview environment with explicitly isolated secrets. Point it to `supabase-migration`. Deploy to **Preview**, with stable staging URL, access protection and no production domain attachment. Avoid deploying a preview that inherits production integration settings. Verify actual target database project and Drive folder before testing the route.
2. Provision a staging PostgreSQL login named `retina_runtime`. Run [the staging grants file](../../supabase/retina-runtime-grants.sql) as the staging schema owner. Keep the schema out of the Supabase Data API allowlist. The runtime role has no access to private raw import evidence. Use the direct connection or session pooler with certificate verification. Pooler usernames must carry the staging project suffix. [Supabase PostgreSQL connections](https://supabase.com/docs/guides/database/connecting-to-postgres)
3. Fill the [server and public configuration template](../../.env.retina-staging.example) in the protected Preview settings. Provide `RETINA_STAGING_PROJECT_REF`, `RETINA_STAGING_RUNTIME_DATABASE_URL`, exact `RETINA_STAGING_ORIGIN` and a unique random `RETINA_STAGING_SESSION_SECRET` of at least 32 characters. Optionally set the known production reference as a rejection guard and the staging connection's CA. No front-end variables should contain database or service account credentials.
4. Configure `GOOGLE_CLIENT_ID` and public `VITE_GOOGLE_CLIENT_ID` with the audience approved for this staging origin. Confirm the exact staging origin is already authorized by the owner, or obtain a separate staging-approved OAuth client/origin configuration. Keep the original production OAuth credentials and domain bindings as they are. Verify Gmail eligibility, active employee and department grants, session revocation and R&D membership.
5. Provide a **separate staging Drive identity** and write-enabled staging folder through `RETINA_STAGING_DRIVE_SERVICE_ACCOUNT_EMAIL`, `RETINA_STAGING_DRIVE_PRIVATE_KEY` and `RETINA_STAGING_DRIVE_FOLDER_ID`. Use the approved shared drive or delegated identity, with API access to create files and fetch metadata on its own uploads. Retain old Drive IDs and ACLs. Bring the Phase 2 ACL evidence to verify access for private, internal and customer-visible links. [Google Drive resumable and multipart uploads](https://developers.google.com/workspace/drive/api/guides/manage-uploads)
6. Set the staged Supplier Master password if the workspace uses it. Confirm existing R&D hashes and test identities, and supply optional staging bootstrap settings only if needed. For Maps, AI draft and Enlighten tests use fixtures first. Provide approved staging service credentials or a read-only connector separately. A PostgreSQL URL for Retina must never reference the Enlighten database.
7. Have Finance approve the actual Cash, Bank, Accounts Receivable, sales revenue, GST output, and Customer Advances head mappings in the staged chart. Set an explicit `RETINA_ADVANCE_CLEARING_HEAD` for the legacy estimate advance flow because its request carries no payment method. Record the associated control and how this mapping applies to mixed Bank/Cash advances. Imported invoices start with payment authorization disabled. Enable a reconciled issued invoice in staging only after confirming its party, A/R opening, existing receipts and exact outstanding. A new invoice that draws on an imported advance requires Finance to establish the approved deposit liability evidence before issue. There is no automatic reconstruction of historical posting.

## 3. Validate before any cutover proposal

```powershell
npm ci
npm install --no-save --package-lock=false @electric-sql/pglite
node tests/retina-api.test.mjs
npm run build
```

Run the [coverage and parity checks](API_COVERAGE.md) on the protected preview with sanitized or approved staging fixtures. The committed tests use an in-memory PostgreSQL runtime. They do not reach Google, Vercel, Supabase or Enlighten. For true concurrent staging verification, submit simultaneous receipt/payment/update requests from two independent sessions and independently check balances, request replay, reference uniqueness, immutable posted journals and receipt history. Run package/Vite build and browser smoke tests against the full checkout and both sign-in and application entry points. Review workspace reload behavior with the existing UI. JSON sign-in and logout still navigate through their established pages.

Perform source-to-PostgreSQL validation at baseline before the first test mutation and repeat after reseeding a disposable staging project. Run checks for existing Google Drive files with a test Google user matching the intended permissions. For reports and reconciliation, inspect both the legacy compatibility view and normalized finance/stock data. Any unresolved mismatch blocks production activation.

The read-only staging diagnostics replace the legacy setup and health utilities. After applying Phase 3, grant the designated Phase 2 reconcile login the required read access to the new runtime tables. Run `node --env-file="<private Retina env>" scripts/retina-migration/runtime-diagnostics.mjs test`. The `sync` and `getInventory` diagnostics require a new private output filename and include current and historical stock movements.

## 4. Verify the pickup job and inventory deployed triggers

The former inline pickup email is now written to a transactional PostgreSQL outbox. The worker endpoint is `GET /api/retina-pickup-jobs`. Use a random server-only `CRON_SECRET`, a staging mail relay that honors the per-job `Idempotency-Key` and a test recipient. Before enabling anything recurring, invoke the endpoint from an approved staging client with `Authorization: Bearer <secret>`, verify one delivery, then repeat and verify no second delivery. Failed deliveries are retried with bounded backoff; exhausted rows require authorized review.

Use a stage-specific scheduler that can invoke the protected preview endpoint, or a read-restricted staging database scheduler with an approved HTTP client and vault-backed credentials. Vercel's built-in Cron runs on production deployments. The branch intentionally includes no automatic schedule. When a future production cutover is approved, choose a hosting plan based on the verified delivery SLA. Hobby supports daily runs with timing within the scheduled hour. Pro supports per-minute scheduling. [Vercel Cron limits](https://vercel.com/docs/schedules/cron-jobs/usage-and-pricing) · [Vercel Cron operations](https://vercel.com/docs/schedules/cron-jobs/manage-cron-jobs)

Compare the deployed trigger inventory with the code review. For each missing time-driven, edit/open, submission or external caller, capture its handler, deployment version, authorization, input/output, side effects, retry behavior and SLA. Obtain owner approval for its replacement before the Sheets/Apps Script retirement.
