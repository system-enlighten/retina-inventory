# Retina Inventory Phase 4 staging readiness

**Ready to provision and test privately. Approval and access are still required for a live-source staging import.** The Phase 4 work adds a protected Preview readiness check, private source/discrepancy tooling, fixture-based comparison and load tests, real multi-session local PostgreSQL concurrency tests, and server validation for workbench material issues.

| Gate | Result |
| --- | --- |
| Dedicated Supabase project and protected Vercel Preview | Setup documented. Actual staging project ref, Preview origin and role grants still needed. Current runtime allows an isolated Preview and refuses a Production target. |
| Read-only Google data and deployed script evidence | Export and optional second-pass verification available. Authorized workbook IDs/Viewer access, deployed versions, owner trigger inventories, and Drive metadata are pending. No live export was run. |
| Staging import and authoritative reconciliation | Synthetic import, bootstrap and discrepancy detection passed. An exact live-source snapshot, policy digest, cutoff, Finance/stock controls and explicit import approval are required. No staging business records were loaded. |
| API, inventory and finance | 57 successful synthetic action requests and isolated server guards passed. Native PostgreSQL confirmed competing invoice/stock, receipt replay and workbench revision behavior. Actual cloud/provider and browser tests still need approved staging access. |
| Runtime dependency audit | Reached 40 application source files and found no runtime Google Sheets or Apps Script call patterns. Deployed legacy trigger and external-caller parity cannot be certified until owners provide evidence. |
| Performance | Smaller scoped register reads and changed-row writes verified locally. Actual cold/warm Preview page loads and network/SQL p95 and p99 still need measurements. |
| Go-live and rollback | Future plans provided. Production release still needs explicit cutover authorization and a reviewed production-specific runtime guard. |

## Next authorized handoff

1. Use the [manual setup and permissions checklist](MANUAL_SETUP.md) to create the dedicated projects and grant staging-only access. Supply the authorized Preview origin and project reference through the approved workspace, with credentials placed in the appropriate secret manager.
2. Capture the [private read-only export and source controls](DATA_RECONCILIATION.md). Provide evidence of deployed script versions and each trigger owner's installed jobs or written none. Review source conflicts before approving any database loading.
3. Once the snapshot is approved and the Preview is initialized, execute the [role, Drive, OAuth, workflow and performance checks](END_TO_END.md). Use the [cutover and rollback plan](CUTOVER_ROLLBACK.md) only after the staging gates are signed.
