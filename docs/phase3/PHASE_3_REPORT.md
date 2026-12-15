# Retina Inventory Phase 3 implementation report

The migration branch implements all 57 mapped Vercel action routes without a runtime Google Sheets or Apps Script call path. The established application handler path and action names are preserved. Google remains the identity provider. The direct Google Drive integration stores file identifiers and metadata in PostgreSQL and retains the original file links and permissions. The deployed production backend remains in service.

## Verified in isolation

- The synthetic integration suite made successful Vercel handler requests for all 57 actions and exercised the authentication requirement across the original action list. The suite also tested bootstrap replay against an approved fixture, multi-level BOM arithmetic, supported housing/driver validation, stale revisions, role-gated reads, catalogue paging, receipt retry, inventory opening/movements, direct dispatch, and the pickup worker.
- Stock and document commands use PostgreSQL transactions. The synthetic invoice flow issued a tax invoice, applied an advance, recorded a cash payment and verified the matching party and cash postings. The contra test verified both Cash and Bank entries. An identical payment replay produced one receipt.
- Drive, OAuth, geocoding, AI and Enlighten calls used test adapters. The upload fixture checked accepted file bytes, metadata storage, duplicate upload response and invalid content rejection. The notification worker was tested with a local sender and a protected job request.
- PostgreSQL compatibility projections preserve revisioned register fields used by the existing UI. The normalized Phase 2 tables receive stock and finance entries and major catalogue, procurement, production, dispatch, CRM, service and R&D projections. Catalogue reads support optional keyset pagination without requiring UI changes.

## Pending production-readiness gates

Live-data migration, real provider tests, a full-checkout browser/build run, concurrent PostgreSQL load testing and production parity sign-off are pending. Legal and HR have their existing directory grants, with any off-repo department systems subject to owner confirmation. The current `productionSave` contract still accepts browser-authored workflow snapshots with server validation. Verify every existing snapshot transition and finish any remaining client-only workflow logic before claiming complete server-side business parity. The Accounts, CRM, Service and R&D fixtures cover representative subtypes. The coverage table identifies the other applicable staging cases.

The known pickup notification side effect has moved to a PostgreSQL outbox and protected Vercel worker. Automated scheduling and external legacy caller retirement require the deployed trigger inventory and separately approved hosting settings. The branch includes no active cron configuration.

## Handoff

1. Provide the [Phase 2 source and credential inputs](../phase2/REQUIRED_INPUTS.md), including the Vercel and Apps Script workbook IDs, Supplier Master and optional purchase history, the exact deployed Apps Script versions and trigger owners, Drive ACL evidence and approved finance controls.
2. Apply and reconcile the baseline in dedicated Retina staging, install the Phase 3 schema, bootstrap the runtime and configure protected Vercel Preview. [Staging runbook](STAGING_SETUP.md)
3. Verify all workflow and provider gates on staging. Keep legacy data and the backout path until a separate production approval. [57-action coverage matrix](API_COVERAGE.md)
