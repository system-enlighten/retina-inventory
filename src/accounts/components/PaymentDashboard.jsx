import React, { useMemo, useRef, useState } from 'react';
import { Download, Plus, Search, Trash2, Upload } from 'lucide-react';
import { formatMoney, todayIst } from '../lib/accounting.js';
import { readDebtorLedgerFile } from '../lib/kotakStatement.js';

export default function PaymentDashboard({
  data,
  bridge,
  initialTab = 'debtors',
  onSaveMutation,
  onNavigate,
  readOnly,
  busy
}) {
  const [tab, setTab] = useState(initialTab);
  const [query, setQuery] = useState('');
  const [selectedParty, setSelectedParty] = useState('');
  const [debtorDraft, setDebtorDraft] = useState(null);
  const [receiptDraft, setReceiptDraft] = useState(null);
  const [milestoneDraft, setMilestoneDraft] = useState(null);
  const [importPreview, setImportPreview] = useState(null);
  const [error, setError] = useState('');
  const fileRef = useRef(null);

  const records = data?.records || [];
  const invoices = bridge.invoices || [];
  const bills = bridge.bills || [];
  const projects = bridge.projects || [];
  const milestones = records.filter(r => r.kind === 'milestone');
  const debtorEntries = records.filter(r => r.kind === 'debtorEntry');

  // Consolidate Debtor balances per client across Retina Invoices + Google Sheet-format Debtor Entries
  const debtorsByParty = useMemo(() => {
    const map = new Map();
    const ensure = name => {
      const cleanName = String(name || 'Walk-in Client').trim();
      const key = cleanName.toLowerCase();
      if (!map.has(key)) {
        map.set(key, {
          key,
          partyName: cleanName,
          bankTotal: 0,
          cashTotal: 0,
          freightTotal: 0,
          receivedBank: 0,
          receivedCash: 0,
          rateDiff: 0,
          entries: [],
          invoices: []
        });
      }
      return map.get(key);
    };

    for (const inv of invoices) {
      const row = ensure(inv.client);
      row.bankTotal += inv.amountPaise;
      row.receivedBank += inv.paidPaise;
      row.invoices.push(inv);
    }

    for (const entry of debtorEntries) {
      const row = ensure(entry.partyName);
      row.bankTotal += Number(entry.bankAmount) || 0;
      row.cashTotal += Number(entry.cashAmount) || 0;
      row.freightTotal += Number(entry.freightAmount) || 0;
      row.receivedBank += Number(entry.receivedBank) || 0;
      row.receivedCash += Number(entry.receivedCash) || 0;
      row.rateDiff += Number(entry.rateDiff) || 0;
      row.entries.push(entry);
    }

    return [...map.values()].map(d => {
      const grandValue = d.bankTotal + d.cashTotal + d.freightTotal;
      const bankDue = Math.max(0, d.bankTotal - d.receivedBank);
      const cashDue = Math.max(0, d.cashTotal - d.receivedCash);
      const netBalance = grandValue - d.receivedBank - d.receivedCash - d.rateDiff;
      return { ...d, grandValue, bankDue, cashDue, netBalance };
    });
  }, [invoices, debtorEntries]);

  const activeDebtor = debtorsByParty.find(d => d.key === selectedParty) || null;
  const q = query.trim().toLowerCase();
  const visibleDebtors = debtorsByParty.filter(d => !q || d.partyName.toLowerCase().includes(q));
  const visibleBills = bills.filter(
    b => !q || [b.supplier, b.invoice, b.description, b.sourceKind].some(v => String(v || '').toLowerCase().includes(q))
  );

  const totals = useMemo(
    () => ({
      debtorValue: debtorsByParty.reduce((s, d) => s + d.grandValue, 0),
      debtorReceived: debtorsByParty.reduce((s, d) => s + d.receivedBank + d.receivedCash, 0),
      debtorDue: debtorsByParty.reduce((s, d) => s + d.netBalance, 0),
      creditorTotal: bills.reduce((s, b) => s + b.amountPaise, 0),
      creditorDue: bills.reduce((s, b) => s + b.outstandingPaise, 0)
    }),
    [debtorsByParty, bills]
  );

  async function handleImportDebtorSheet(e) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setError('');
    try {
      const parsed = await readDebtorLedgerFile(file);
      if (!parsed.rows.length) throw Error('No bill/ledger rows detected in this file.');
      setImportPreview(parsed);
    } catch (err) {
      setError(err.message);
    }
  }

  async function saveDebtorImport() {
    if (!importPreview?.rows.length) return;
    await onSaveMutation({ type: 'importDebtorEntries', rows: importPreview.rows });
    setSelectedParty(importPreview.partyName.toLowerCase());
    setImportPreview(null);
  }

  async function submitDebtorEntry(e) {
    e.preventDefault();
    if (!debtorDraft) return;
    await onSaveMutation({ type: 'saveDebtorEntry', ...debtorDraft });
    setSelectedParty(debtorDraft.partyName.trim().toLowerCase());
    setDebtorDraft(null);
  }

  async function submitReceipt(e) {
    e.preventDefault();
    if (!receiptDraft) return;
    await onSaveMutation({ type: 'saveReceipt', ...receiptDraft });
    setReceiptDraft(null);
  }

  async function submitMilestone(e) {
    e.preventDefault();
    if (!milestoneDraft) return;
    const proj = projects.find(p => p.id === milestoneDraft.projectId);
    await onSaveMutation({
      type: 'saveMilestone',
      ...milestoneDraft,
      projectName: proj?.name || ''
    });
    setMilestoneDraft(null);
  }

  function exportDebtorsCsv() {
    const headers = ['Party', 'Bank Billed (+GST)', 'Cash Component', 'Freight', 'Total Value', 'Bank Received', 'Cash Received', 'Rate Difference', 'Net Balance Due'];
    const rows = visibleDebtors.map(d => [
      `"${d.partyName}"`,
      (d.bankTotal / 100).toFixed(2),
      (d.cashTotal / 100).toFixed(2),
      (d.freightTotal / 100).toFixed(2),
      (d.grandValue / 100).toFixed(2),
      (d.receivedBank / 100).toFixed(2),
      (d.receivedCash / 100).toFixed(2),
      (d.rateDiff / 100).toFixed(2),
      (d.netBalance / 100).toFixed(2)
    ]);
    const url = URL.createObjectURL(new Blob([[headers.join(','), ...rows.map(r => r.join(','))].join('\n')], { type: 'text/csv;charset=utf-8' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `Retina_Debtors_${todayIst()}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  return (
    <div>
      <nav className="accounts-banking-tabs" aria-label="Payment dashboard views">
        <button type="button" aria-pressed={tab === 'debtors'} onClick={() => setTab('debtors')}>
          Debtors ({debtorsByParty.length})
        </button>
        <button type="button" aria-pressed={tab === 'creditors'} onClick={() => setTab('creditors')}>
          Creditors ({bills.length})
        </button>
        <button type="button" aria-pressed={tab === 'schedule'} onClick={() => setTab('schedule')}>
          Milestones &amp; Invoices ({milestones.length + invoices.length})
        </button>
      </nav>

      <div className="payment-kpis">
        <div className="payment-kpi">
          <small>Total Debtors Receivable</small>
          <strong>{formatMoney(totals.debtorDue)}</strong>
        </div>
        <div className="payment-kpi">
          <small>Collections Received</small>
          <strong>{formatMoney(totals.debtorReceived)}</strong>
        </div>
        <div className="payment-kpi">
          <small>Total Creditors Payable</small>
          <strong>{formatMoney(totals.creditorDue)}</strong>
        </div>
      </div>

      {error && <p className="accounts-error">{error}</p>}

      <div className="accounts-toolbar">
        <label>
          <Search size={14} aria-hidden="true" />
          <input type="search" placeholder="Search party, invoice or bill..." value={query} onChange={e => setQuery(e.target.value)} />
        </label>
        {tab === 'debtors' && (
          <>
            {!readOnly && (
              <>
                <button
                  type="button"
                  className="accounts-overview-primary"
                  onClick={() =>
                    setDebtorDraft({
                      partyName: activeDebtor?.partyName || '',
                      date: todayIst(),
                      billNo: '',
                      category: 'Product',
                      bankAmount: '',
                      cashAmount: '',
                      freightAmount: '',
                      receivedBank: '',
                      receivedCash: '',
                      rateDiff: '',
                      notes: ''
                    })
                  }
                >
                  <Plus size={14} /> Add Debtor Bill / Adjustment
                </button>
                <button type="button" onClick={() => fileRef.current?.click()}>
                  <Upload size={14} /> Import Consolidated Sheet (CSV/XLSX)
                </button>
                <input ref={fileRef} hidden type="file" accept=".csv,.xls,.xlsx" onChange={handleImportDebtorSheet} />
              </>
            )}
            <button type="button" onClick={exportDebtorsCsv}>
              <Download size={14} /> Export Debtors CSV
            </button>
          </>
        )}
        {tab === 'creditors' && !readOnly && (
          <>
            <button type="button" className="accounts-overview-primary" onClick={() => onNavigate(19)}>
              Open Supplier Bills
            </button>
            <button type="button" onClick={() => onNavigate(22)}>
              General Purchase Requests
            </button>
          </>
        )}
        {tab === 'schedule' && !readOnly && (
          <button type="button" className="accounts-overview-primary" onClick={() => setMilestoneDraft({ projectId: '', date: todayIst(), description: '', amount: '' })}>
            <Plus size={14} /> Schedule Milestone
          </button>
        )}
      </div>

      {importPreview && (
        <div className="transaction-import">
          <h3>
            Preview Consolidated Debtor Ledger · {importPreview.partyName} ({importPreview.rows.length} rows)
          </h3>
          <div className="accounts-scroll">
            <table>
              <thead>
                <tr>
                  <th>Date</th>
                  <th>Bill No.</th>
                  <th>Category</th>
                  <th>Bank (+GST)</th>
                  <th>Cash</th>
                  <th>Freight</th>
                  <th>Notes</th>
                </tr>
              </thead>
              <tbody>
                {importPreview.rows.map((r, i) => (
                  <tr key={i}>
                    <td>{r.date}</td>
                    <td>{r.billNo}</td>
                    <td>{r.category}</td>
                    <td>{r.bankAmount}</td>
                    <td>{r.cashAmount}</td>
                    <td>{r.freightAmount}</td>
                    <td>{r.notes || '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="accounts-actions">
            <button type="button" disabled={busy} onClick={saveDebtorImport}>
              {busy ? 'Importing...' : `Import ${importPreview.rows.length} rows`}
            </button>
            <button type="button" onClick={() => setImportPreview(null)}>
              Cancel
            </button>
          </div>
        </div>
      )}

      {debtorDraft && (
        <form className="accounts-form" onSubmit={submitDebtorEntry}>
          <h3>Consolidated Debtor Entry (Bank / Cash / Freight / Rate Diff)</h3>
          <div className="accounts-fields">
            <label>
              Party / Client Name
              <input required value={debtorDraft.partyName} onChange={e => setDebtorDraft({ ...debtorDraft, partyName: e.target.value })} />
            </label>
            <label>
              Date
              <input type="date" required value={debtorDraft.date} onChange={e => setDebtorDraft({ ...debtorDraft, date: e.target.value })} />
            </label>
            <label>
              Bill / Estimate No.
              <input value={debtorDraft.billNo} placeholder="e.g. RP/016/26-27" onChange={e => setDebtorDraft({ ...debtorDraft, billNo: e.target.value })} />
            </label>
            <label>
              Category
              <select value={debtorDraft.category} onChange={e => setDebtorDraft({ ...debtorDraft, category: e.target.value })}>
                <option value="Product">Product</option>
                <option value="Furniture Product">Furniture Product</option>
                <option value="Other / Adjustment">Other / Adjustment</option>
              </select>
            </label>
            <label>
              Bank Payment (+GST) INR
              <input type="number" step="0.01" min="0" value={debtorDraft.bankAmount} onChange={e => setDebtorDraft({ ...debtorDraft, bankAmount: e.target.value })} />
            </label>
            <label>
              Cash Component INR
              <input type="number" step="0.01" min="0" value={debtorDraft.cashAmount} onChange={e => setDebtorDraft({ ...debtorDraft, cashAmount: e.target.value })} />
            </label>
            <label>
              Freight (Cash) INR
              <input type="number" step="0.01" min="0" value={debtorDraft.freightAmount} onChange={e => setDebtorDraft({ ...debtorDraft, freightAmount: e.target.value })} />
            </label>
            <label>
              Received (Bank) INR
              <input type="number" step="0.01" min="0" value={debtorDraft.receivedBank} onChange={e => setDebtorDraft({ ...debtorDraft, receivedBank: e.target.value })} />
            </label>
            <label>
              Received (Cash) INR
              <input type="number" step="0.01" min="0" value={debtorDraft.receivedCash} onChange={e => setDebtorDraft({ ...debtorDraft, receivedCash: e.target.value })} />
            </label>
            <label>
              Rate Difference / Waiver INR
              <input type="number" step="0.01" min="0" value={debtorDraft.rateDiff} onChange={e => setDebtorDraft({ ...debtorDraft, rateDiff: e.target.value })} />
            </label>
            <label>
              Notes
              <input value={debtorDraft.notes} onChange={e => setDebtorDraft({ ...debtorDraft, notes: e.target.value })} />
            </label>
          </div>
          <div className="accounts-actions">
            <button type="submit" disabled={busy}>
              Save Entry
            </button>
            <button type="button" onClick={() => setDebtorDraft(null)}>
              Cancel
            </button>
          </div>
        </form>
      )}

      {receiptDraft && (
        <form className="accounts-form" onSubmit={submitReceipt}>
          <h3>Record Receipt · {receiptDraft.number || receiptDraft.client}</h3>
          <div className="accounts-fields">
            <label>
              Date
              <input type="date" required value={receiptDraft.date} onChange={e => setReceiptDraft({ ...receiptDraft, date: e.target.value })} />
            </label>
            <label>
              Source Account
              <select value={receiptDraft.bank} onChange={e => setReceiptDraft({ ...receiptDraft, bank: e.target.value })}>
                <option value="Kotak">Kotak Mahindra Bank</option>
                <option value="Cash">Cash in Hand</option>
              </select>
            </label>
            <label>
              Amount (INR)
              <input type="number" required step="0.01" min="0.01" value={receiptDraft.amount} onChange={e => setReceiptDraft({ ...receiptDraft, amount: e.target.value })} />
            </label>
            <label>
              UTR / Reference
              <input value={receiptDraft.reference} onChange={e => setReceiptDraft({ ...receiptDraft, reference: e.target.value })} />
            </label>
          </div>
          <div className="accounts-actions">
            <button type="submit" disabled={busy}>
              Save Receipt
            </button>
            <button type="button" onClick={() => setReceiptDraft(null)}>
              Cancel
            </button>
          </div>
        </form>
      )}

      {milestoneDraft && (
        <form className="accounts-form" onSubmit={submitMilestone}>
          <h3>Schedule Billing Milestone</h3>
          <div className="accounts-fields">
            <label>
              Due Date
              <input type="date" required value={milestoneDraft.date} onChange={e => setMilestoneDraft({ ...milestoneDraft, date: e.target.value })} />
            </label>
            <label>
              Project
              <select value={milestoneDraft.projectId} onChange={e => setMilestoneDraft({ ...milestoneDraft, projectId: e.target.value })}>
                <option value="">General / Non-project</option>
                {projects.map(p => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Milestone Description
              <input required value={milestoneDraft.description} onChange={e => setMilestoneDraft({ ...milestoneDraft, description: e.target.value })} />
            </label>
            <label>
              Amount (INR)
              <input type="number" required step="0.01" min="0.01" value={milestoneDraft.amount} onChange={e => setMilestoneDraft({ ...milestoneDraft, amount: e.target.value })} />
            </label>
          </div>
          <div className="accounts-actions">
            <button type="submit" disabled={busy}>
              Save Milestone
            </button>
            <button type="button" onClick={() => setMilestoneDraft(null)}>
              Cancel
            </button>
          </div>
        </form>
      )}

      {tab === 'debtors' && (
        <>
          <div className="payment-sheet-scroll">
            <table className="payment-sheet">
              <thead>
                <tr>
                  <th>Party / Debtor</th>
                  <th>Bank (+GST)</th>
                  <th>Cash Comp.</th>
                  <th>Freight (Cash)</th>
                  <th>Grand Total</th>
                  <th>Bank Recd.</th>
                  <th>Cash Recd.</th>
                  <th>Rate Diff.</th>
                  <th>Net Balance Due</th>
                  <th>Action</th>
                </tr>
              </thead>
              <tbody>
                {visibleDebtors.map(d => (
                  <tr key={d.key} data-status={d.netBalance <= 0 ? 'settled' : 'outstanding'}>
                    <th>
                      <button type="button" className="trial-head-link" onClick={() => setSelectedParty(selectedParty === d.key ? '' : d.key)}>
                        {d.partyName}
                      </button>
                    </th>
                    <td>{formatMoney(d.bankTotal)}</td>
                    <td>{formatMoney(d.cashTotal)}</td>
                    <td>{formatMoney(d.freightTotal)}</td>
                    <td>{formatMoney(d.grandValue)}</td>
                    <td>{formatMoney(d.receivedBank)}</td>
                    <td>{formatMoney(d.receivedCash)}</td>
                    <td>{formatMoney(d.rateDiff)}</td>
                    <td>
                      <strong>{formatMoney(d.netBalance)}</strong>
                    </td>
                    <td>
                      <button type="button" onClick={() => setSelectedParty(selectedParty === d.key ? '' : d.key)}>
                        {selectedParty === d.key ? 'Close Ledger' : 'Consolidated Ledger'}
                      </button>
                    </td>
                  </tr>
                ))}
                {!visibleDebtors.length && (
                  <tr>
                    <td colSpan={10} style={{ textAlign: 'center' }}>
                      No debtors recorded yet. Issue Tax Invoices or import a Debtor sheet CSV/XLSX above.
                    </td>
                  </tr>
                )}
              </tbody>
              {visibleDebtors.length > 0 && (
                <tfoot>
                  <tr className="payment-sheet-totals">
                    <th>Total ({visibleDebtors.length} parties)</th>
                    <td>{formatMoney(visibleDebtors.reduce((s, d) => s + d.bankTotal, 0))}</td>
                    <td>{formatMoney(visibleDebtors.reduce((s, d) => s + d.cashTotal, 0))}</td>
                    <td>{formatMoney(visibleDebtors.reduce((s, d) => s + d.freightTotal, 0))}</td>
                    <td>{formatMoney(totals.debtorValue)}</td>
                    <td>{formatMoney(visibleDebtors.reduce((s, d) => s + d.receivedBank, 0))}</td>
                    <td>{formatMoney(visibleDebtors.reduce((s, d) => s + d.receivedCash, 0))}</td>
                    <td>{formatMoney(visibleDebtors.reduce((s, d) => s + d.rateDiff, 0))}</td>
                    <td>{formatMoney(totals.debtorDue)}</td>
                    <td />
                  </tr>
                </tfoot>
              )}
            </table>
          </div>

          {activeDebtor && (
            <section className="accounts-form">
              <header style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                <h2>{activeDebtor.partyName} — Consolidated Ledger</h2>
                <button type="button" onClick={() => setSelectedParty('')}>
                  Close
                </button>
              </header>
              <div className="accounts-scroll">
                <table>
                  <thead>
                    <tr>
                      <th>Date</th>
                      <th>Bill / Invoice No.</th>
                      <th>Category</th>
                      <th>Bank (+GST)</th>
                      <th>Cash</th>
                      <th>Freight</th>
                      <th>Recd (Bank)</th>
                      <th>Recd (Cash)</th>
                      <th>Rate Diff</th>
                      <th>Notes</th>
                      <th>Action</th>
                    </tr>
                  </thead>
                  <tbody>
                    {activeDebtor.invoices.map(inv => (
                      <tr key={inv.id}>
                        <td>{inv.date}</td>
                        <td>{inv.number}</td>
                        <td>Retina Invoice</td>
                        <td>{formatMoney(inv.amountPaise)}</td>
                        <td>—</td>
                        <td>—</td>
                        <td>{formatMoney(inv.paidPaise)}</td>
                        <td>—</td>
                        <td>—</td>
                        <td>{inv.status}</td>
                        <td>
                          {!readOnly && inv.outstandingPaise > 0 && (
                            <button
                              type="button"
                              onClick={() =>
                                setReceiptDraft({
                                  invoiceId: inv.id,
                                  number: inv.number,
                                  client: inv.client,
                                  projectId: inv.projectId,
                                  projectName: inv.projectName,
                                  date: todayIst(),
                                  bank: 'Kotak',
                                  amount: (inv.outstandingPaise / 100).toFixed(2),
                                  reference: ''
                                })
                              }
                            >
                              Record Receipt
                            </button>
                          )}
                        </td>
                      </tr>
                    ))}
                    {activeDebtor.entries.map(e => (
                      <tr key={e.id}>
                        <td>{e.date}</td>
                        <td>{e.billNo || '—'}</td>
                        <td>{e.category}</td>
                        <td>{e.bankAmount ? formatMoney(e.bankAmount) : '—'}</td>
                        <td>{e.cashAmount ? formatMoney(e.cashAmount) : '—'}</td>
                        <td>{e.freightAmount ? formatMoney(e.freightAmount) : '—'}</td>
                        <td>{e.receivedBank ? formatMoney(e.receivedBank) : '—'}</td>
                        <td>{e.receivedCash ? formatMoney(e.receivedCash) : '—'}</td>
                        <td>{e.rateDiff ? formatMoney(e.rateDiff) : '—'}</td>
                        <td>{e.notes || '—'}</td>
                        <td>
                          {!readOnly && (
                            <button type="button" onClick={() => onSaveMutation({ type: 'deleteDebtorEntry', id: e.id })}>
                              <Trash2 size={13} />
                            </button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}
        </>
      )}

      {tab === 'creditors' && (
        <div className="accounts-scroll">
          <table>
            <thead>
              <tr>
                <th>Supplier / Vendor</th>
                <th>Source</th>
                <th>Bill / PO No.</th>
                <th>Date</th>
                <th>Total Amount</th>
                <th>Paid</th>
                <th>Balance Due</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {visibleBills.map(b => (
                <tr key={b.id} data-status={b.outstandingPaise <= 0 ? 'settled' : 'outstanding'}>
                  <th>{b.supplier}</th>
                  <td>{b.sourceKind}</td>
                  <td>{b.invoice}</td>
                  <td>{b.date}</td>
                  <td>{formatMoney(b.amountPaise)}</td>
                  <td>{formatMoney(b.paidPaise)}</td>
                  <td>
                    <strong>{formatMoney(b.outstandingPaise)}</strong>
                  </td>
                  <td>{b.status}</td>
                </tr>
              ))}
              {!visibleBills.length && (
                <tr>
                  <td colSpan={8}>No supplier bills or purchase orders found.</td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}

      {tab === 'schedule' && (
        <div className="accounts-scroll">
          <table>
            <thead>
              <tr>
                <th>Project / Client</th>
                <th>Milestone / Invoice</th>
                <th>Due Date</th>
                <th>Amount</th>
                <th>Received</th>
                <th>Outstanding</th>
                <th>Status</th>
                <th>Action</th>
              </tr>
            </thead>
            <tbody>
              {milestones.map(m => (
                <tr key={m.id}>
                  <td>{m.projectName || 'General'}</td>
                  <td>{m.description}</td>
                  <td>{m.date}</td>
                  <td>{formatMoney(m.amount)}</td>
                  <td>—</td>
                  <td>—</td>
                  <td>Scheduled</td>
                  <td>
                    <button type="button" onClick={() => onNavigate(9)}>
                      Open Invoices
                    </button>
                  </td>
                </tr>
              ))}
              {invoices.map(inv => (
                <tr key={inv.id} data-status={inv.outstandingPaise <= 0 ? 'settled' : 'outstanding'}>
                  <td>{inv.client}</td>
                  <td>{inv.number}</td>
                  <td>{inv.dueDate}</td>
                  <td>{formatMoney(inv.amountPaise)}</td>
                  <td>{formatMoney(inv.paidPaise)}</td>
                  <td>{formatMoney(inv.outstandingPaise)}</td>
                  <td>{inv.outstandingPaise <= 0 ? 'Settled' : inv.dueDate < todayIst() ? 'Overdue' : 'Awaiting Payment'}</td>
                  <td>
                    {!readOnly && inv.outstandingPaise > 0 && (
                      <button
                        type="button"
                        onClick={() =>
                          setReceiptDraft({
                            invoiceId: inv.id,
                            number: inv.number,
                            client: inv.client,
                            projectId: inv.projectId,
                            projectName: inv.projectName,
                            date: todayIst(),
                            bank: 'Kotak',
                            amount: (inv.outstandingPaise / 100).toFixed(2),
                            reference: ''
                          })
                        }
                      >
                        Record Receipt
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
