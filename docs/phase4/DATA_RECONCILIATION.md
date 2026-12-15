# Data authority and reconciliation

**Live reconciliation is pending.** The repository and fixture establish schema and expected behavior. The live source IDs, row counts and balances still require owner evidence. No business data was exported or loaded during Phase 4.

## Authoritative sources to confirm

| Effective source | Tabs and authority |
| --- | --- |
| Vercel primary workbook selected by `GOOGLE_SHEET_ID` | `Users` supplies active employee roles. `Products`, `Housing`, `LED` and `Driver` supply live catalogue projections. `Stock` is read by legacy inventory. `BOM_Master`, `Dimensions`, `Variants`, `Purchases`, `Purchase_Items` and `Import_Log` are template/reference tabs. Verify their authority if present, and include every populated and hidden tab. |
| Apps Script workbook selected by `RETINA_SHEET_ID` or its bound workbook | Compare effective `Users`, product/category tabs, `Stock` and `Transactions` with the Vercel workbook when IDs differ. Source registers are `Retina Production Register`, `Retina Previous Purchases`, `Retina Sales & Billing`, `Retina Production & Purchase`, `Retina Product Catalogue`, `Retina Accounts Register`, `Retina R&D Vault`, `Retina Sales CRM`, and `Retina After Sales`. Compare the main/side revisions and Accounts fallback. |
| Effective Supplier Master workbook | `Supplier Master`, with legacy header A3:H3. Confirm the actual workbook chosen by Vercel configuration or its legacy fallback. |
| Historical purchase workbook, if configured | `M_Purchase_Detail`, historically B4:Q2500. Export the full tab and report any rows beyond the old read range. |
| Owner-confirmed reference workbooks | Additional housing, BOM, dimensions, variants, LED/driver charts, application/technical catalogue feeds or departmental registers only when still authoritative. Export as evidence and verify mappings before normalizing. |
| Google Drive | File IDs, links, metadata and permissions for product, supplier, service and proof-of-delivery attachments. Compare saved references separately from actual Viewer permissions. |

## Run on approved evidence

1. Use the [read-only export and inspection steps](MANUAL_SETUP.md). Attach the deployed Apps Script and trigger evidence, and capture a consistent cutoff. The inspection report retains candidate decisions and flagged records.
2. Have the stock and Finance owners resolve overlaps in authority and approve alias choices, source register precedence, historical payment interpretations and receipt links. Retain the rejected alternatives. Obtain explicit approval for the exact snapshot, policy and staging project before applying the baseline.
3. Apply and bootstrap the approved baseline. Reconcile before any staging workflow write.

```powershell
node --env-file="$retinaPrivate/retina.env" scripts/retina-migration/phase4-reconcile.mjs "$retinaPrivate/source.json" "$retinaPrivate/policy.json" "$retinaPrivate/phase4-reconciliation" "$retinaPrivate/drive.json" "$retinaPrivate/phase4-controls.json"
```

Use `-` for the optional Drive manifest if that matches the import. Start from `scripts/retina-migration/phase4-controls.example.json`. Use the same cutoff in `asOf`. `stockClosing` uses `itemId`, optional `locationId` and exact `quantity`. `partyControl` uses `partyId`, `currency`, `side` (`receivable` or `payable`) and `amountMinor`. Receivables are debit less credit and payables are credit less debit. `postedAmounts` uses `kind` (`cash`, `bank`, `contra` or `invoice_payment`), `currency`, `debitMinor` and `creditMinor`. Supply exact strings and independent owner values. The Phase 2 invoice, account and party closing maps are also accepted.

| Area | Comparisons |
| --- | --- |
| Counts and provenance | Workbook/tab rows, raw record counts and hashes, normalized table counts and typed fields, runtime baseline identity, source revisions and compatibility collection counts. |
| Catalogue and production | Product/component IDs and quantities, BOM nodes and revisions, configurations, production sheets, workbenches, jobs and dispatch records. |
| Stock and purchase | Approved stock opening by SKU/location, current on-hand at baseline, physical closing controls, historic movement chain, ordered and received units, purchase and receipt links. |
| Billing and Accounts | Estimates and invoices, payment/advance references, outstanding receivables and payables, Cash/Bank, party ledgers, contra entries, posted journals and bank reconciliation. |
| Access and Drive | Employee identity, active role and department values, reference/file IDs, and coverage of ACL evidence. Check actual Drive visibility with authorized test personas. |

`baseline-private.json` holds the discrepancies and may contain sensitive identifiers or values. Keep it outside Git. `RECONCILIATION.md`, `INVENTORY_RECONCILIATION.md` and `ACCOUNTS_RECONCILIATION.md` contain aggregate summaries. Missing independent controls or Drive evidence remain readiness gaps when counts agree.

## Isolated result

The synthetic baseline selected the approved stock quantity of **7**, preserving the alternative source quantity of **8** as evidence. The Phase 4 run matched normalized data and bootstrapped registers. It flagged an independent stock control changed to 8 and a one-paise receivable discrepancy. These findings concern test records.
