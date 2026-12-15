# Production cutover and rollback plan

This is a future runbook. Phase 4 does not approve production deployment, configuration changes, routing, database import, write freeze, legacy retirement or cutover. Keep the current application and domain operating until separately authorized.

## Acceptance and ownership

- Name one release owner, one rollback decision maker, one stock owner, one Finance owner and the owners of OAuth, Drive, infrastructure and every known writer. Confirm the status of the production Apps Script/Sheets deployments, delayed jobs and external connector consumers. Record expected recovery time, recovery point and escalation contacts.
- Sign the exact authorized production source and staging evidence. Require clean structural and identity checks, owner disposition of all known discrepancies, signed opening and closing stock and general ledger controls, unchanged Drive access, full protected Preview/browser parity and suitable capacity. Validate all 57 actions, previously deployed triggers/callers and workflows in all seven departments. Any missing launch-critical evidence postpones promotion.
- Prepare a dedicated **production Retina** database and production-specific guard/configuration change for review. The current runtime intentionally refuses Vercel Production and requires a staging marker. A deliberate code change must add reviewed, distinct production allowlisting and provisioning before launch. Keep separate staging and production identities and prohibit fallback to the Enlighten database.
- Rehearse the irreversible boundaries with fixtures. Verify backup restoration, opening stock counts, exact finance and party controls, concurrent posting, attachment permissions, idempotent job delivery, and a fallback demonstration including the case where PostgreSQL has new writes.

## Approved cutover sequence

1. Record the old application build and routing/aliases, deployment IDs, Apps Script version and triggers, Google/Drive settings, workbook revision cutoffs, project refs, authorized production roles and file ACL manifest. Retain the legacy deployment and recoverable backups.
2. Apply reviewed SQL to the dedicated production database under its own production role. Capture the target restore point. Set up an isolated validation endpoint and new runtime configuration without changing the live domain.
3. Announce the approved change window. Put legacy writer paths in the agreed coordinated write hold, including direct users editing Sheets and scheduled jobs. Keep a single data writer throughout. Record the last accepted legacy write and job cursor, and export the final consistent snapshot. Compare it with the rehearsal and re-review any differences.
4. Apply only the approved snapshot and policy, with restricted secrets and rows. Bootstrap the runtime and reconcile the exact final source. Revalidate active employee grants, signed Finance controls, all opening stock, pending receipts and jobs, and customer/private attachments. Require written release-owner sign-off before switching traffic.
5. Route the live domain to the authorized production build after the staging-only guard has been replaced through reviewed production code. Verify real sign-in and read/write smoke against the production target with agreed safe cases. Observe API failure rate, lock waits, p95 latency, outstanding ledgers, stock, job deliveries, unauthorized access attempts and Drive error rate.
6. Keep legacy data, scripts and deployment recoverable with writes disabled only as authorized for the agreed observation window. Replace approved triggers, verify one job scheduler, and retire the legacy caller only after observing zero operational dependencies and receiving owner approval.

## Trigger rollback

Rollback or stop promotion when critical routes fail, roles or attachments are exposed incorrectly, independent stock or finance controls diverge, new postings duplicate or disappear, dispatch/purchase transitions break, job notifications re-fire, or error/latency exceeds the release thresholds agreed before the window.

### Before PostgreSQL has accepted new production writes

The release owner can restore the previous build and routing under the recorded authorization, confirm legacy data is still authoritative, resume its approved writers once, and verify Google sign-in, stock, finance and pending dispatch/receipt state. Keep the rejected PostgreSQL attempt and logs intact for diagnosis. Confirm the pickup worker is not delivering from two systems.

### After PostgreSQL has accepted new production writes

1. Freeze further production mutations and pause notification delivery. Capture the last accepted journal/movement/request IDs, invoice payment references, job delivery states, new file IDs and deployment metadata. Preserve a PostgreSQL backup and transactional audit records.
2. Quantify new changes per workflow and classify exactly-once effects. Stock movements and invoice payments need explicit reconciliation. Drive file references retain their IDs and existing ACLs. A delivered notice must not be sent again. Do not restore legacy application traffic to a writers-enabled Sheets state until the delta is accounted for.
3. Decide between a forward fix and a staged replay into the legacy recovery target. Any replay must be owner-approved, preserve IDs and dates, retain historical journals and use balanced corrections or reversal entries. Have Finance and stock owners sign currency/head/party and SKU/location balances, and prove no duplicate payments or receipts.
4. Restore the selected route, record the accepted checkpoint, enable only one writer and one notification scheduler, and run the agreed smoke tests. Document all accepted discrepancies, decisions and operator actions.
