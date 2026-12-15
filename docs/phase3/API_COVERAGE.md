# Retina Inventory Phase 3 API coverage

All 57 actions mapped in [Phase 1](../API_MAPPING.md) have a Vercel route implementation and a successful request assertion in the synthetic PostgreSQL integration test. The test also requests every authenticated action without a session. **None of these rows certifies deployed production parity.** The remaining column lists the live staging evidence needed. The [staging runbook](STAGING_SETUP.md) contains the exact setup and verification sequence.

| Original action | Vercel/PostgreSQL replacement | Automated test status | Remaining dependency or parity check |
| --- | --- | --- | --- |
| `me` | Google token verification, stable subject link, active employee/role lookup | Passed with token verifier fixture | Approved Google OAuth origin, client and every deployed role |
| `logout` | Clears both signed session cookies | Passed | Real browser sign-out and navigation |
| `catalog` | PostgreSQL catalogue and on-hand query with Sales projection | Passed | Full legacy field/row parity and large catalogue latency |
| `saveProduct` | Normalized category and catalogue write in one transaction | Passed | Approved live SKU/serial and archived-variant cases |
| `move` | Atomic on-hand lot movements with request ID and FEFO deduction | Passed including replay and conflicting replay | Production stock authority, reconciliation, multi-session contention |
| `productionLoad` | Scoped compatibility read model and canonical stock hydration | Passed including Marketing visibility | Deployed department projections and real register size |
| `productionSave` | Revision-checked snapshot delta with server stock, BOM, workbench, FG and dispatch validation | Passed including stale write, BOM and direct dispatch | Full historical compatibility matrix and remaining client-authored workflow transitions |
| `salesProjectCreate` | Sales project command and typed project projection | Passed | Approved live project identifiers and duplicates |
| `estimateSave` | Draft estimate command and version projection | Passed | Legacy BOQ and printed draft parity |
| `estimateEdit` | Editable draft mutation | Passed | Alternate checkout and unusual legacy rows |
| `estimateIssue` | Issue immutable revision and GST line totals | Passed | Golden estimate revisions, GST and printing |
| `estimateDelete` | Guarded draft deletion with retirement evidence | Passed | Linked and issued historical edge cases |
| `estimatePayment` | Advance deposit journal, sales order and production sheet release in one transaction | Passed | Approved clearing/liability heads, legacy deposit evidence and basic/linear split |
| `invoiceGenerate` | FG-linked tax invoice draft with typed lines | Passed | Legacy and partial-dispatch invoice examples |
| `invoiceEdit` | Invoice draft/note mutation | Passed for notes | Legacy untaxed draft-line edit and its ledger policy |
| `invoiceIssue` | Issue invoice, post receivable/revenue/output GST and apply advance | Passed | Approved finance heads and independent controls for historical advances |
| `invoicePayment` | Canonical payment journal, Cash/Bank and party ledger projection; enqueue pickup on full payment | Passed including exact replay | Live-like concurrent references, historical A/R posting approval and bank account mapping |
| `invoiceFollowUp` | Invoice-linked follow-up writing through production mutation | Passed | Dated follow-ups and legacy invoice IDs |
| `fgCheckIn` | FG inbox-to-ready transition with rack, crate and package data | Passed | Physical Warehouse handover, attendance and workbench replay |
| `saveDispatchDetails` | Validate payment gate or mock-up challan before saving details | Passed with mock-up | Tax invoice and historical transport cases |
| `readyDispatch` | Atomic completion, dispatch record and linked job state | Passed with mock-up | Fully paid invoice scenarios and concurrent handover |
| `pickupUpdate` | Validate handover/delivery status, store dispatch and proof reference | Passed for pickup | Delivered transition, native proof files and external courier timing |
| `generalPurchaseRequest` | Expense request command and normalized request record | Passed | Finance-approved general categories |
| `generalPurchaseBill` | General bill projected through the released PO | Passed | Tax and historical supplier bill reconciliation |
| `purchaseOrderSave` | Draft with keyed lines and requests | Passed for component and expense | Supplier aliases and actual PO document parity |
| `purchaseOrderRelease` | Released order and request status transaction | Passed | Same-reference contention under staging concurrency |
| `purchasePrepare` | Validate PO, supplier, remaining units and queue receipt | Passed | Partials, unmatched legacy POs and imported history |
| `purchaseReceive` | Receipt, lot association and stock credit in the same transaction | Passed including replay | Live-like receipt concurrency and opening quantities |
| `purchaseHistoryImport` | Import historical line with source identifiers and validation | Passed | External history workbook and independently matched costs |
| `purchaseHistoryLinkSku` | Link approved inventory/catalogue SKU | Passed | Historical alias crosswalk and Accounts-only distinctions |
| `purchaseHistoryDelete` | Guarded removal from active data with retained evidence | Passed | Verified legacy receipt and General-only removal cases |
| `supplierMasterUnlock` | Password-gated stored header and row projection | Passed including rejection | Same eight columns and approved unlock secret |
| `accountsLoad` | Accounts register, active employees and posted payment records | Passed | Dedicated/fallback Accounts parity and Finance controls |
| `accountsSave` | Native Accounts domain mutations, journal reversals, canonical invoice receipt path and bank reconciliation | Passed for contra and journal views | All subtypes, payroll, GST, protected head history and legacy posting adjustments |
| `crmLoad` | Revisioned PostgreSQL CRM records | Passed | Live lead and activity comparison |
| `crmSave` | Lead, account, tariff, stage, activity and selection commands | Passed for lead creation | Complete existing CRM subtype walk-through |
| `crmLocation` | Authorized server-side Maps request | Passed with geocode fixture | Staging key and no-result/timeout behavior |
| `serviceLoad` | Revisioned after-sales records | Passed | Historical tickets, contracts and notes |
| `serviceSave` | After-sales lifecycle commands | Passed for project creation | Warranty, AMC, visit, approval and evidence permutations |
| `productReliability` | Limited service projection for Manufacturing or active R&D | Passed | Restricted fields and real diagnosis history |
| `intakeUpload` | Direct Drive upload with PostgreSQL file metadata and retry reservation | Passed with Drive adapter | Isolated Drive writer and inherited ACL check |
| `servicePhotoUpload` | Direct Drive photo path with type checks and replay | Passed with Drive adapter including rejection | Actual photo and folder ACL tests |
| `rdStatus` | Active vault and secondary session status | Passed | Deployed role data and disabled members |
| `rdBootstrap` | Company-admin creation of initial R&D lead | Passed | Exact approved bootstrap policy and password storage |
| `rdLogin` | Second signed session and existing scrypt credential validation | Passed | Legacy hashes and approved R&D staging logins |
| `rdLogout` | Clears R&D session | Passed | Independent sign-out in browser |
| `rdLoad` | Team/project-scoped R&D view and catalogue context | Passed | Cross-team access fixtures and revoke behavior |
| `adminRdLoad` | Admin-only sanitized member and team projection | Passed | Deployed employee policy and historical vault parity |
| `rdSaveProject` | Revisioned project/member/team scope mutation | Passed | Separate team read/write and confidentiality coverage |
| `rdDeleteProject` | Lead-authorized project removal from active vault | Passed | Approved archival and attachment retention semantics |
| `rdSaveTeam` | Team and membership mutation | Passed | Team removal and permission propagation |
| `rdSaveMember` | Admin management of member ID, team and controlled hash | Passed | Legacy environment-master and revoked member checks |
| `rdSaveIntake` | Atomic vault link, intake publication and product/BOM projection | Passed including Marketing document filtering | Published catalogue edge cases and Drive ACL policy |
| `familyCatalogueAi` | Existing server-side draft provider | Passed with provider fixture | Optional staged AI configuration and PDF/CSV inputs |
| `enlightenProjects` | Existing read-only Retina-side connector | Passed with provider fixture | Approved read-only fixture/access; no Enlighten changes |
| `enlightenTechnicalOutput` | Existing connector/technical output adapter | Passed with provider fixture | Manual JSON handoff and real cut-length fixtures |
| `enlightenApplicationCatalog` | Existing read-only application catalogue join | Passed with empty DB fixture | Approved catalogue/links/layout fixtures |

## Apps Script function disposition

The 43 top-level functions are enumerated in the [Phase 1 function inventory](../API_MAPPING.md#apps-script-routing-and-function-inventory). The application route no longer calls an Apps Script endpoint or Google Sheets. Handler, schema and import replacements by source group:

| Source | Replacement and intentionally pending activation |
| --- | --- |
| `Code.gs` (13) | `doPost` dispatch and `reply_` replaced by the JSON Vercel handler. Sheet headers, upserts and setup are replaced by migrations and the approved bootstrap. Product/movement functions run against PostgreSQL. The `ping`, `test`, `sync` and `getInventory` capabilities are also available as read-only staging operator diagnostics. Confirm separately deployed automation before retiring the legacy HTTP caller contracts. |
| `Production.gs` (23) | Register/split tab helpers replaced by ordered record projections and revisions in PostgreSQL. Estimate, purchase, receipts, GST, FG, invoices and dispatch rules run in the ported production domain with SQL transactions. Pickup mail goes to the staging outbox and protected worker. The bulk `productionSave` contract still carries browser-authored snapshots. Staging must verify every existing snapshot transition and identify any remaining UI-only business decisions to port before claiming full server parity. |
| `Accounts.gs` (2) | Native mutation and default heads supplied through Vercel, with the existing categorized-item edit fallback logic reused. Original posted journals remain immutable. Explicit edits/deletes create reversals when the historic typed ledger is reconciled. The fixture tests contra, invoice receipt and books. Full Accounts subtype parity and finance reconciliation remain pending. |
| `Crm.gs` (2) | CRM validation and selection helpers ported into Vercel with revisioned PostgreSQL storage. |
| `Rnd.gs` (2) | Confidential vault reads/writes and atomic onboarding/publish moved to Vercel and PostgreSQL. |
| `Service.gs` (1) | Service register and nested warranty, visit and AMC mutations ported into Vercel with revisioned PostgreSQL storage. |

## Cutover evidence still required

- Dedicated staging Supabase baseline, exact deployed Apps Script source and trigger/caller list, Google OAuth accepted origin, Drive access manifest, Finance controls, and optional integrations from the [staging handoff](STAGING_SETUP.md).
- Concurrent PostgreSQL sessions testing stock, receipts, invoice payment and conflicting workbench revisions. The suite exercises database transactions with a single isolated PostgreSQL engine. Deployment and peak-load behavior require staging verification.
- Full checkout production build and cross-browser viewport parity. Layout, fonts, routes and navigation were kept as supplied. The Accounts data bridge reads canonical invoice amounts so the UI can reflect the posted ledger.
- Live source data and specialized UI transitions. Compare all seven departments, including Legal/HR directory visibility, and identify any separately deployed department modules missing from the Phase 1 tree.
- Staging recipient and scheduler approval. Run the protected pickup worker against a test-only relay and confirm no duplicate delivery. Inventory external jobs before considering retirement.
