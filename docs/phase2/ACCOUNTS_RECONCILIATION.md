# Accounts reconciliation

**Live source and staging status**. Pending the deployed Accounts version, authorized source export, a dedicated staging database and independent finance controls. No live party ledger, invoice, cash or bank balance was calculated during Phase 2 implementation.

## Synthetic PostgreSQL verification

The fixture's invoice total was **11,800 paise**. A **2,000 paise** advance and a **1,000 paise** historical receipt yielded **8,800 paise** outstanding. The Accounts and invoice records referred to the same receipt and it contributed once to outstanding. The separate dated historical cash and bank transfer remained a balanced contra entry.

| Check at baseline | Result |
| --- | ---: |
| Invoice amount or outstanding mismatches | 0 |
| Per-head, currency and day debit/credit differences | 0 |
| Unbalanced posted journals | 0 |
| Duplicate bank statement fingerprints | 0 |
| Unmatched statement lines in fixture | 0 |
| Independent controls checked | 4 |
| Independent control discrepancies | 0 |

In a transactional test after the baseline, a **2,800 paise** cash receipt left **6,000 paise** outstanding. The receipt debited Cash and credited the party's Accounts Receivable in one journal. Replaying the request posted it once. A changed amount using the same reference, an overpayment, an unauthorized Finance call, an unbalanced journal and an edit to a posted journal were rejected.

## First live-data run

Reconcile the dedicated Accounts register and any fallback. Obtain the Finance owner's invoice aging, head and party closing balances, source statement totals and receipts for the same cutoff. Run `reconcile.mjs` with the controls file. Review the private discrepancy report, including imported amounts that disagree with receipts or the canonical invoice shapes. Do not post new payments to imported invoices before approving their baseline and party allocation. [Staging commands](SUPABASE_SETUP.md#4-run-validation-and-reconciliation)
