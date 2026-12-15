# Retina Inventory migration checklist

## Phase 1 source audit

- [x] Inspect the Vite entry points, active departments and assets, reference/alternate frontend builds, Vercel action dispatcher, six Apps Script files, server stores, config names and workbook template.
- [x] Document source tables, register envelopes, reads/writes/deletes, action/role permissions, external dependencies, attachment operations, calculations, defects, and the missing-source and export list. [Audit](MIGRATION_AUDIT.md) · [Database](DATABASE_MAPPING.md) · [API](API_MAPPING.md) · [Plan](MIGRATION_PLAN.md)
- [x] Limit this phase to repository documentation, with code implementation and production operations deferred.
- [ ] Compare source snapshot with actual production Vercel/Apps Script versions and list external writers and runtime callers.
- [ ] Obtain owner sign-off on the audit, keep/deliberately correct matrix and the outstanding inputs listed in the plan.

## Data, isolation and security gates

- [ ] Approve data-transfer and redaction policy for workbook exports and Drive metadata, provision independent Retina staging credentials and confirm branch preview isolation. Keep all project IDs and config scopes separate from production and Enlighten.
- [ ] Validate tab headers, formula evidence, register revision/chunk integrity, mismatched side revisions, Accounts fallback data and authoritative stock source. Resolve aliases and legacy invoices. Record every excluded or quarantined row and reproducible disposition.
- [ ] Capture immutable source manifest and counts per tab/register/revision. Reconcile stock openings, movements and snapshots per SKU/unit/location/lot; receipt and PO quantities; sales, projects, workbenches and attachments per legacy ID.
- [ ] Reconcile dated financial totals and opening balances per head, currency, bank and party. Require balanced postings, exact paise results and owner-approved treatment of any historical discrepancy or duplicate.
- [ ] Run repeat import and incremental update in staging with unchanged counts for duplicates, stable natural/source IDs, validated referential constraints and reproducible checksum results.
- [ ] Confirm protected environments, server-only credentials, restricted DB roles, TLS, access controls, redacted logs and backups. Confirm no Apps Script or Sheets calls from the staged runtime except explicitly isolated baseline comparators.

## Workflow acceptance tests

Record source snapshot/fixture ID, persona, input, expected result, observed result, and a redacted artifact or before/after query for every test. Run positive and negative variants in staging with synthetic or approved sanitized fixtures.

| Status | Workflow | Pass criteria |
| --- | --- | --- |
| Pending | UI and navigation | Desktop/mobile compare at the same viewport, roles see the same department cards/tabs, and route, sign-in, assets, Barlow/Fira/Gotu fonts, React mounts, modal transitions, print output and keyboard behavior match the agreed baseline. |
| Pending | Employee and department permissions | Admin, ordinary department users, Sales, Accounts, Purchase buyer, warehouse, manufacturing assembly, Marketing, Legal, HR, invalid and revoked identities. Test route and direct API denial, projection and company-admin constraints. Verify R&D non-member, member, distinct team, lead, bootstrap and revocation. |
| Pending | Google OAuth and cookies | Successful new and returning login, valid Gmail allowlist, wrong audience, expired/invalid token, inactive employee, cookie tampering/expiry, logout, revocation, invalid origin, and safe multiple-tab behavior. |
| Pending | Housing, variant, LED and driver | Exact fixture matrix of selected housing/variant and permissible LED/driver. Test min/max current, voltage, maximum housing heat-sink wattage, incompatible modes, conflicting driver records, casing and SKU syntax. Preserve filtered options and datasheet/print output. |
| Pending | Multi-level BOM and configuration | Recursive explosion across at least three levels, variants and substitutions, repeated components, explicit BOM revision and source snapshot, missing components, cycle rejection, revision lock, quantities/units and cost snapshot. Verify exact variant SKU and quotation/configuration snapshots. |
| Pending | Inventory, workbench and production | Check-in/out, stock adjustment/replay, reserved vs free quantities, FEFO ties, damaged stock, insufficient stock, material issue/return, multi-station allocation, competing assignment, job card, build completion, packaging and FG. Independently tie stock before/after, movement history, expiry timestamps and persisted status. |
| Pending | Estimates and order release | Draft edit/delete, issued version and revision history, HSN grouping, intrastate/IGST tax and printed totals, manual BOQ/Enlighten import, positive/overlimit/replayed advance and release to correct project/Basic/Linear/Direct drafts. Match exact SKU and cut length or display unresolved lines. |
| Pending | Invoice, payment and pickup | Generate from FG/ready dispatch, apply advance across partial invoices, issue, validate exact totals, register partial and full payments, replay same/different reference, reject overpayment, record follow-up, generate pickup and send one isolated notification. Assess both canonical and legacy bridge inputs for Accounts outstanding. |
| Pending | Dispatch and stock dispatch | FG check-in and package/rack/crate values, ready details, authorized transport handover, unpaid invoice rejection, mock-up challan, direct circuit-based stock deduction, print/reopen challan, history, proof of delivery and duplicate request protection. |
| Pending | Purchase/supplier/receiving | Supplier unlock/deny, historical purchase import/link/delete and General restriction, request→PO→release→warehouse receipt, partial/damaged/duplicate receipt, decimal unit/cost/expiry, oversupply/PO link behavior as agreed, stock reconciliation, and general bill/attachment link. |
| Pending | Chart, transactions and reconciliation | Protected core heads and CRUD/import behavior for other heads, opening balances, cash and bank views, statement formats including Kotak, add/edit/delete and categorized edit, match/unmatch/split, cash-bank contra and balanced postings. Confirm running balances and net-zero contra treatment where expected. |
| Pending | Party ledger and outstanding | Party profile match, manual debtor entry, invoice and supplier totals, linked/duplicate receipts, advances and opening amounts, invoice aging and party as-of results exact to paise; report consistency across GST/Billing/Payment dashboards. |
| Pending | Payroll and Accounts tasks | Payroll working/calendar days, leave, overtime, rounding and posting balance; recurring task status and role/manager controls; attendance, holidays and studio-day recovery. |
| Pending | Marketing, Legal and HR | Marketing receives published items and customer-visible documents only; Legal/HR directory visibility and existing empty pages match, with separately deployed workflows incorporated if evidence identifies them. |
| Pending | CRM, service and R&D | Lead/account/activity/selection/tariff transitions, geocoding fallback, service ticket/photo, warranty/approval, visit and AMC transitions, confidential team access, product onboarding/publication, reliability projection, optional family AI behavior. Test stale revisions. |
| Pending | Drive documents and attachments | Authorized and unauthorized create, size/type/extension, existing links, read visibility, owner/ACL preservation, purchase proof/opening legacy links, private vs public docs, failed/duplicate upload, stale reference and orphan handling. Verify database stores link metadata and Drive stores bytes. |
| Pending | Enlighten contract | With approved fixtures, verify read-only project list, technical tables, output normalization including lengths/circuit/floor/zone, application fitting/link response and manual JSON path. Verify Retina uses distinct connection config and never runs migrations against Enlighten. |
| Pending | Failure and load | Concurrent stock allocations, PO receipt replay, workbench reservation contention, duplicate payments, stale edits, connection exhaustion, timed-out provider and mid-transaction failure. Confirm status codes, audit visibility, consistency and exactly-once business effects. |

## Future production release gates

- [ ] Obtain explicit recorded approval, tested restore, rollback decision owner, alert thresholds, comms and a signed staging parity report from department owners.
- [ ] Rehearse final source snapshot/delta, freeze or equivalent one-writer switch, and halt criteria. Rehearse reverting before new writes and replay/reconcile after new writes.
- [ ] Confirm final import checksums, row counts, inventory totals, cash/bank, invoice payments and outstanding, active roles, and confidential/public attachment ACLs.
- [ ] Execute approved cutover, verify canonical URL smoke tests and observability, and capture old/new deployment identifiers and write watermark. Keep historical evidence and previous deployment recovery access through the acceptance window.
- [ ] Retire obsolete Apps Script/Sheets dependencies after proving zero remaining operational calls and after rollback retention is satisfied. Keep Drive, Google sign-in, the original UI and Retina’s existing read-only Enlighten interoperability.
