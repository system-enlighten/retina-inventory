# End-to-end and performance validation

## Verified in isolation

- The Vercel-handler integration suite passed a successful synthetic request for each of the 57 mapped actions. It also checked authentication and selected failure paths. OAuth, geocoding, Drive, AI and Enlighten used fixtures.
- A native loopback PostgreSQL 17 instance passed independent two-session races for stock deduction, invoice overpayment, exact payment replay, purchase receipt retry and stale production saves. The second incompatible operation failed or returned the existing result. The stock balance remained nonnegative and each posted payment appeared once in Cash and the party ledger.
- The baseline rehearsal applied synthetic records, bootstrapped the registers and ran reconciliation. Readiness/Preview tests verified that an unrecognized deployment cannot receive application requests from the test runner.
- The active browser and server dependency walk reached 40 source files with zero unresolved entry/import paths and zero matching Sheets endpoint, Apps Script endpoint, deprecated service/config or legacy SDK call patterns. The legacy Apps Script files and read-only migration exporters remain in the repository. The test covers the reachable source graph and the exercised routes.
- Server checks now verify warehouse material selection against the current workbench recipe and FEFO lots. Tests rejected incorrect quantities and a valid amount chosen from the wrong lot. Scoped register queries and delta writes keep the existing frontend contract.
- A local Vite build completed using the branch's locked dependencies and exact application HTML. The source mirror excluded some repository visual assets, so Vite reported unresolved local font/CSS assets in that mirror. The size warning for the largest JavaScript chunk remains. Visual and download parity require the full Preview.

## Protected Preview validation still pending

First use [manual setup](MANUAL_SETUP.md) to give the actual protected Preview its isolated database, approved OAuth client/origin and Drive test folder. Verify the readiness endpoint before using any session. Use approved identities for the following role checks:

| Department or persona | Actual browser and data checks |
| --- | --- |
| Manufacturing and warehouse | Verify separate roles. Configure housing/variant/LED/driver, BOM expansion and revision. Exercise workbench reservation, material challan, scrap and relocation, FG check-in, direct stock dispatch and blocked over-issue. Verify batch/ledger balances after each transition. |
| Marketing | Check published catalogue and customer-visible files. Confirm requests for Accounts and warehouse data are denied. |
| Sales & Distribution | Check CRM and service, estimates/revisions, order release and advance, invoice/dispatch links and denied Accounts access. Exercise Basic, Linear and manual order fixtures. |
| Purchase & Supply Chain | Unlock Supplier Master with the approved test secret. Check requests, PO release, partial/damaged stock receipts, duplicate references and restricted general expenses. |
| Accounts | Reconcile independent cash, bank and party results. Test invoice issue/advance/payment, Cash and Bank, contra, statement import and split/matched reconciliation, expense and historical receipt paths. Test all native Accounts mutation subtypes on the staged variant. |
| Patent & Legal and HR & Team Building | Match existing directory visibility and verify denied cross-department data access. Request evidence of any external screens proactively identified by owners. |
| Company Admin, R&D and revoked user | Verify active Admin capability, R&D lead/member team scoping, revocation, Google allowlisting and sign-out. Try an authorized and unauthorized confidential project access. |

In the real browser, exercise successful OAuth login on the Preview origin, unauthenticated redirect, logout and revoked access. Upload a synthetic image and document to the test Drive folder. Reopen and download them with an authorized persona and verify an unauthorized persona is denied. Check existing migrated links using the approved ACL evidence. Use two independently connected Preview sessions for the concurrency cases. Confirm the database posting, receipt, dispatch and job IDs afterward.

For scripted route smoke and load checks, copy `scripts/retina-migration/preview-config.example.json` to restricted storage. Set the exact Preview origin and authorized test session cookies on your device. If enabled, supply the staging Vercel Protection bypass in that private file. Never include these values in a report or commit. The runner validates the Preview readiness response before sending any inventory requests.

```powershell
node scripts/retina-migration/preview-validate.mjs "$retinaPrivate/preview.json" "$retinaPrivate/preview-results"
```

The default runner checks the pages, signed session, roles and read/deny probes. A supplied `cases` list can exercise the rest of the [57-action checklist](https://github.com/system-enlighten/retina-inventory/blob/supabase-migration/docs/phase3/API_COVERAGE.md). Enter each case's `persona`, `action`, `body`, expected `status` and optional `requiredFields`. Mutations and external integrations require the separate **synthetic-only** staging fixture dataset, a case-specific `operationKey`, and the `--synthetic` flag. Run dependent actions in order with owner-approved fixtures. Collect one passing positive and the applicable negative result per workflow, including real browser and provider checks. Record deployment ID, staging project, action, fixture, persona, observed status and private evidence reference.

Installed Apps Script triggers remain unknown until the deployment and each owner's inventory arrive. Compare the version evidence against tracked source with:

```powershell
node scripts/retina-migration/audit-script-evidence.mjs "$retinaPrivate/script-evidence.json" "$retinaPrivate/triggers.json" "$retinaPrivate/trigger-review.json"
```

Use `trigger-inventory.example.json` for owners to record their installed triggers and external callers. Any deployed source drift, undocumented browser transition or additional enabled job needs a verified equivalent before cutover.

## Local performance measurements

The benchmark used 5,741 synthetic register records, 18 measured warm handler requests per role, and five single-field production saves in each run. Times are milliseconds and include local query processing and handler code without a network or provider call. This is an isolated comparison of Phase 3 and Phase 4, not a production latency estimate.

| Operation | Queries before → after | Register records before → after | p50 ms before → after | p95 ms before → after |
| --- | ---: | ---: | ---: | ---: |
| Marketing load | 3 → 2 | 5,741 → 40 | 80.34 → 3.96 | 129.18 → 6.62 |
| Sales load | 3 → 2 | 5,741 → 1,440 | 68.78 → 18.89 | 82.74 → 27.32 |
| Accounts load | 4 → 3 | 5,741 → 1,441 | 69.82 → 15.82 | 90.36 → 27.76 |
| Purchase load | 4 → 4 | 5,741 → 4,041 | 70.18 → 41.56 | 92.08 → 61.23 |
| Manufacturing load | 3 → 3 | 5,741 → 5,741 | 67.44 → 51.30 | 94.77 → 71.69 |
| One-field production save | | | 371.45 → 204.93 | 435.09 → 272.48 |

The register-write SQL payload for the fixture edit fell from **1,998,670 to 174 bytes**. Each public response byte size in the role-paired fixture stayed the same. Use query counts and bytes as the more stable comparison. Production saves still send the existing frontend snapshot over HTTP. Manufacturing still needs the entire active working register.

Native two-request completion times were approximately 117 ms for the payment balance race, 102 ms for exact payment replay, 18 ms for the stock issue race, 119 ms for purchase receipt retry and 37 ms for the production revision race. These are simultaneous pairs on a loopback fixture database.

To reproduce the local checks on Windows with Node.js 22+, install optional test packages in a disposable checkout. The native suite uses PostgreSQL 17.12 and leaves its generated database under the checkout's ignored or untracked `work/retina-native-test` directory for inspection. Stop using that checkout after testing and keep the fixture files out of Git.

```powershell
npm ci
npm install --no-save --package-lock=false @electric-sql/pglite embedded-postgres@17.12.0-beta.19
node tests/retina-stage-tools.test.mjs
node scripts/retina-migration/verify-synthetic.mjs
node tests/retina-api.test.mjs
$env:RETINA_ASSERT_SCOPED_READS = '1'
node tests/retina-load.test.mjs
$env:RETINA_RUN_NATIVE_TESTS = '1'
node tests/retina-native-concurrency.test.mjs
```

The local source build produced about **2.48 MB** of root HTML (1.28 MB gzipped) and a **619 KB** application JavaScript chunk (194 KB gzipped). For the real Preview measure cold and warm page loads, browser request waterfall, time to session restore, API p50/p95/p99 by role, SQL and lock time, write duration and concurrent request errors at agreed user levels. Browser and cloud measurements remain pending.
