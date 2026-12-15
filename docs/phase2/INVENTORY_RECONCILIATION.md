# Inventory reconciliation

**Live source and staging status**. Pending authorized Sheets exports, stock-owner decisions and a dedicated Retina Supabase staging connection. No live SKU quantities or discrepancies were measured during Phase 2 implementation.

## Synthetic PostgreSQL verification

Both source stock models reported the same fixture SKU at the same location. The legacy snapshot held **8 units** and its last transaction also reported 8. The register batch held **7 units**. With no authority decision, the importer preserved evidence and published zero opening movements. With the fixture's explicit register decision, PostgreSQL produced **one opening of 7 units**. It retained the legacy snapshot as evidence.

| Check | Result |
| --- | ---: |
| SKUs represented in both source models | 1 |
| Source quantity differences | 1 |
| Opening mismatch after approved source selection | 0 |
| Legacy movement chain arithmetic or closing discrepancies | 0 |
| Negative lots | 0 |

The movement test rejected a write to the evidence-only legacy lot. A two-unit dispatch and its exact replay left **5 units**. A further dispatch exceeding the balance was rejected. These checks ran in an isolated PostgreSQL runtime with generated records.

## First live-data run

Run the read-only export, inspect the candidate balances and approve stock authority and SKU alias decisions before applying to staging. Run `reconcile.mjs` to produce a fresh report and private discrepancy list by SKU/location, source model and movement history. Validate independently against the stock owner's approved openings, movements, supplier receipts and physical counts. [Staging commands](SUPABASE_SETUP.md#4-run-validation-and-reconciliation)
