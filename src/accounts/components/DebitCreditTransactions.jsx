import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Download, Filter, Plus, RotateCcw, Upload } from 'lucide-react';
import { BANK_ACCOUNTS, formatMoney, isCashPosting, reconciliationIds, todayIst } from '../lib/accounting.js';
import { downloadDebitCreditTemplate, readDebitCreditImportFile } from '../lib/kotakStatement.js';

const MODES = ['Cash', 'UPI', 'NEFT/RTGS/IMPS', 'Cheque', 'Debit Card', 'Credit Card', 'Bank Charge', 'Other'];

function TransactionReviewTable({ children }) {
  const viewport = useRef(null);
  const table = useRef(null);
  const [pos, setPos] = useState({ offset: 0, max: 0 });
  useEffect(() => {
    const el = viewport.current;
    if (!el || !table.current) return;
    const sync = () => setPos({ offset: el.scrollLeft, max: Math.max(0, el.scrollWidth - el.clientWidth) });
    const observer = new ResizeObserver(sync);
    observer.observe(el);
    observer.observe(table.current);
    el.addEventListener('scroll', sync, { passive: true });
    sync();
    return () => {
      observer.disconnect();
      el.removeEventListener('scroll', sync);
    };
  }, []);
  return (
    <div className="transaction-review-grid">
      {pos.max > 0 && (
        <label className="transaction-review-scroll-control">
          <span>Scroll columns</span>
          <input
            type="range"
            min="0"
            max={pos.max}
            step="any"
            value={Math.min(pos.offset, pos.max)}
            onChange={e => {
              viewport.current.scrollLeft = Number(e.target.value);
            }}
          />
        </label>
      )}
      <div className="transaction-review-viewport" ref={viewport} tabIndex={0} role="region" aria-label="Import review table">
        <table ref={table}>{children}</table>
      </div>
    </div>
  );
}

export default function DebitCreditTransactions({
  records,
  projects,
  heads,
  onSaveMutation,
  readOnly,
  onReconcile,
  initialEdit = null,
  onCloseEditor,
  busy
}) {
  const [filters, setFilters] = useState({});
  const [oldestFirst, setOldestFirst] = useState(false);
  const [selectedIds, setSelectedIds] = useState(() => new Set());
  const [deleteTarget, setDeleteTarget] = useState(null);
  const [form, setForm] = useState(null);
  const [preview, setPreview] = useState(null);
  const [transferReview, setTransferReview] = useState(null);
  const [autoMatch, setAutoMatch] = useState(true);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const fileRef = useRef(null);
  const [categorizedEdit, setCategorizedEdit] = useState(null);

  const patch = (key, value) => setForm(f => ({ ...f, [key]: value }));

  function begin() {
    setCategorizedEdit(null);
    setError('');
    setMessage('');
    setForm({
      id: crypto.randomUUID(),
      entryType: 'Payment',
      fromAccount: 'Kotak',
      toAccount: 'Cash',
      direction: 'Outflow',
      date: todayIst(),
      projectId: '',
      projectName: '',
      paymentMode: 'UPI',
      amount: '',
      description: '',
      head: '',
      bank: 'Kotak',
      beneficiary: '',
      billNumber: '',
      paymentType: '',
      reference: '',
      attachmentUrl: ''
    });
  }

  function edit(row) {
    setCategorizedEdit(null);
    setError('');
    setMessage('');
    setForm({
      ...row,
      entryType: row.entryType || 'Payment',
      amount: (Number(row.amount || 0) / 100).toFixed(2),
      isEdit: true,
      projectId: row.projectId || '',
      projectName: row.projectName || '',
      paymentMode: row.paymentMode || 'UPI',
      fromAccount: row.fromAccount || 'Kotak',
      toAccount: row.toAccount || 'Cash'
    });
  }

  useEffect(() => {
    if (initialEdit) edit(initialEdit);
  }, [initialEdit]);

  async function saveCategorizedTransaction(e) {
    e.preventDefault();
    setError('');
    setMessage('');
    try {
      const { id, head, beneficiary, projectId, description } = categorizedEdit;
      const projectName = projects.find(project => project.id === projectId)?.name || '';
      await onSaveMutation({ type: 'editCategorizedTransaction', id, head, beneficiary, projectId, projectName, description });
      setCategorizedEdit(null);
      setMessage('Transaction updated.');
    } catch (err) {
      setError(err.message);
    }
  }

  async function handleUpload(e) {
    const files = [...(e.target.files || [])];
    e.target.value = '';
    if (!files.length) return;
    setError('');
    setMessage('');
    try {
      const allRows = [];
      let isKotak = false;
      for (const file of files) {
        const res = await readDebitCreditImportFile(file, heads);
        if (res.sourceType === 'kotak') isKotak = true;
        allRows.push(...res.rows);
      }
      if (!allRows.length) throw Error('No transactions found in the selected file.');
      if (allRows.length > 500) {
        throw Error(`This upload contains ${allRows.length} rows. Import up to 500 at a time so every row can be reviewed.`);
      }
      setPreview({ rows: allRows, isKotak });
    } catch (err) {
      setError(err.message);
    }
  }

  async function postRows(rows, isEdit = false) {
    setError('');
    setMessage('');
    const normalized = rows.map(r => {
      const cashMode = r.entryType !== 'Contra' && /^cash$/i.test(String(r.paymentMode || '').trim());
      return { ...r, bank: cashMode ? 'Cash' : r.bank || 'Kotak' };
    });
    try {
      if (isEdit) {
        await onSaveMutation({ type: 'editTransaction', row: normalized[0] });
        setMessage('Transaction updated.');
      } else {
        const res = await onSaveMutation({ type: 'importTransactions', rows: normalized, autoMatch });
        setMessage(`${res.imported ?? normalized.length} transaction(s) saved · ${res.duplicates || 0} duplicates skipped · ${res.matched || 0} bank lines matched.`);
      }
      setForm(null);
      setPreview(null);
      onCloseEditor?.();
    } catch (err) {
      setError(err.message);
    }
  }

  function validateFormRow(r) {
    if (r.entryType === 'Contra') {
      if (!BANK_ACCOUNTS.includes(r.fromAccount) || !BANK_ACCOUNTS.includes(r.toAccount) || r.fromAccount === r.toAccount) return 'Choose different From and To accounts.';
    } else {
      if (!r.head) return 'Select a Payment Head.';
    }
    if (r.entryType !== 'Contra' && !heads.some(([head]) => head === r.head && !BANK_ACCOUNTS.includes(head))) {
      return `“${r.head}” is missing from Chart of Accounts. Choose a listed Payment Head before saving.`;
    }
    if (!r.date || !/^\d{4}-\d{2}-\d{2}$/.test(r.date)) return 'Enter a valid date.';
    if (!(Number(r.amount) > 0)) return 'Enter a positive amount.';
    return '';
  }

  async function submitForm(e) {
    e.preventDefault();
    const err = validateFormRow(form);
    if (err) {
      setError(err);
      return;
    }
    const proj = projects.find(p => p.id === form.projectId);
    await postRows([{ ...form, projectName: proj?.name || form.projectName || '' }], Boolean(form.isEdit));
  }

  function reviewTransfers() {
    const txs = (records || []).filter(r => r.kind === 'transaction' && r.entryType !== 'Contra');
    const outflows = txs.filter(r => r.direction === 'Outflow');
    const inflows = txs.filter(r => r.direction === 'Inflow');
    const pairs = [];
    for (const out of outflows) {
      const match = inflows.find(
        inp => inp.date === out.date && inp.amount === out.amount && inp.bank !== out.bank
      );
      if (match) pairs.push({ bank: out.bank === 'Kotak' ? out : match, cash: out.bank === 'Cash' ? out : match });
    }
    setTransferReview(pairs);
  }

  async function convertPair(pair) {
    await onSaveMutation({ type: 'convertContraTransfer', bankId: pair.bank.id, cashId: pair.cash.id });
    setTransferReview(rows => rows.filter(r => r.bank.id !== pair.bank.id));
    setMessage('Converted paired entries into a Contra transfer.');
  }

  async function confirmDelete() {
    if (!deleteTarget?.length) return;
    await onSaveMutation({ type: 'deleteTransaction', transactions: deleteTarget.map(r => ({ id: r.id })) });
    setDeleteTarget(null);
    setSelectedIds(new Set());
    setMessage('Selected transaction(s) deleted.');
  }

  const used = useMemo(() => reconciliationIds(records), [records]);
  const entries = useMemo(() => (records || []).filter(r => r.kind === 'transaction' || r.kind === 'receipt' || r.kind === 'invoicePayment' || (r.kind === 'reconciliation' && r.postings?.length > 0)), [records]);
  const isMatched = row => used.has(row.id) || row.kind === 'reconciliation';

  const fieldFilters = useMemo(
    () => [
      ['Head', row => (row.entryType === 'Contra' ? 'Contra transfers' : row.head?.trim() || 'Uncategorised')],
      ['Debit / Credit', row => (row.entryType === 'Contra' ? 'Contra' : row.direction === 'Inflow' ? 'Credit' : 'Debit')],
      ['Account', row => row.bank || 'Kotak'],
      ['Mode', row => row.paymentMode || 'UPI'],
      ['Party / Individual', row => row.beneficiary?.trim() || '(Blank)'],
      ['Bank status', row => (isCashPosting(row) ? 'Cash book' : isMatched(row) ? 'Matched' : 'To Reconcile')]
    ],
    [used]
  );

  const q = (filters.search || '').trim().toLowerCase();
  const visible = useMemo(
    () =>
      entries
        .filter(
          row =>
            (!filters.from || row.date >= filters.from) &&
            (!filters.to || row.date <= filters.to) &&
            fieldFilters.every(([label, getVal]) => !filters[label]?.length || filters[label].includes(getVal(row))) &&
            (!q ||
              [row.description, row.billNumber, row.reference, row.date, formatMoney(row.categorizedAmount ?? row.amount), ...fieldFilters.map(([, fn]) => fn(row))].some(v =>
                String(v ?? '')
                  .toLowerCase()
                  .includes(q)
              ))
        )
        .sort((a, b) => (oldestFirst ? String(a.date).localeCompare(b.date) : String(b.date).localeCompare(a.date))),
    [entries, filters, fieldFilters, q, oldestFirst]
  );

  const deletable = visible.filter(r => r.kind === 'transaction');
  const selectedRows = deletable.filter(r => selectedIds.has(r.id));
  const selectedPreview = preview?.rows.filter(r => r.selected) || [];
  const previewIssues = preview?.rows.map(validateFormRow) || [];
  const invalidPreviewCount = preview?.rows.filter((row, index) => row.selected && previewIssues[index]).length || 0;
  const firstInvalidIndex = preview?.rows.findIndex((row, index) => row.selected && previewIssues[index]) ?? -1;

  return (
    <section className={'design-transactions' + (initialEdit ? ' transaction-edit-only' : '')}>
      <div className="transaction-toolbar">
        {!readOnly && (
          <>
            <button type="button" disabled={busy} onClick={begin}>
              <Plus size={14} /> New transaction
            </button>
            <button type="button" disabled={busy} onClick={() => fileRef.current?.click()}>
              <Upload size={14} /> Import Statement / Template
            </button>
            <button type="button" disabled={busy} onClick={reviewTransfers}>
              Review transfer entries
            </button>
            <input ref={fileRef} hidden type="file" multiple accept=".csv,.xls,.xlsx" onChange={handleUpload} />
          </>
        )}
        <div className="accounts-actions" style={{ margin: 0 }}>
          {['csv', 'xlsx'].map(fmt => (
            <button key={fmt} type="button" disabled={busy} onClick={() => downloadDebitCreditTemplate(fmt)}>
              <Download size={13} /> {fmt.toUpperCase()} Template
            </button>
          ))}
        </div>
      </div>

      {error && <p className="accounts-error">{error}</p>}
      {message && <p className="accounts-notice">{message}</p>}

      {transferReview !== null && (
        <div className="transaction-import">
          <h3>Paired Kotak ↔ Cash Transfers ({transferReview.length})</h3>
          {transferReview.length ? (
            <div className="accounts-scroll">
              <table>
                <thead>
                  <tr>
                    <th>Date</th>
                    <th>Kotak Entry</th>
                    <th>Cash Entry</th>
                    <th>Amount</th>
                    <th>Action</th>
                  </tr>
                </thead>
                <tbody>
                  {transferReview.map((p, i) => (
                    <tr key={i}>
                      <td>{p.bank.date}</td>
                      <td>{p.bank.description}</td>
                      <td>{p.cash.description}</td>
                      <td>{formatMoney(p.bank.amount)}</td>
                      <td>
                        <button type="button" onClick={() => convertPair(p)}>
                          Merge to Contra
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p>No duplicate unlinked Kotak/Cash transfer pairs detected.</p>
          )}
          <button type="button" onClick={() => setTransferReview(null)}>
            Close
          </button>
        </div>
      )}

      {categorizedEdit && (
        <form className="design-transaction-form" onSubmit={saveCategorizedTransaction}>
          <header><h2>Edit categorized transaction</h2></header>
          <fieldset disabled={busy}>
            <div className="transaction-fields">
              <label>Bank transaction<input readOnly value={`${categorizedEdit.date} · ${categorizedEdit.bank} · ${formatMoney(categorizedEdit.amount)}`} /></label>
              {['manual', 'split'].includes(categorizedEdit.mode) && (
                <label>Ledger Head
                  <select required value={categorizedEdit.head || ''} onChange={e => setCategorizedEdit({ ...categorizedEdit, head: e.target.value })}>
                    <option value="">Select ledger head</option>
                    {heads.filter(([head]) => !BANK_ACCOUNTS.includes(head)).map(([head]) => <option key={head}>{head}</option>)}
                  </select>
                </label>
              )}
              <label>Party / Individual
                <input maxLength={140} value={categorizedEdit.beneficiary || ''} onChange={e => setCategorizedEdit({ ...categorizedEdit, beneficiary: e.target.value })} />
              </label>
              <label>Project (optional)
                <select value={categorizedEdit.projectId || ''} onChange={e => setCategorizedEdit({ ...categorizedEdit, projectId: e.target.value })}>
                  <option value="">General / Workshop</option>
                  {projects.map(project => <option key={project.id} value={project.id}>{project.name}</option>)}
                </select>
              </label>
              <label>Narration / Description
                <textarea rows={2} maxLength={400} value={categorizedEdit.description || ''} onChange={e => setCategorizedEdit({ ...categorizedEdit, description: e.target.value })} />
              </label>
            </div>
            <div className="accounts-actions">
              <button type="submit">Save transaction</button>
              <button type="button" onClick={() => setCategorizedEdit(null)}>Cancel</button>
            </div>
          </fieldset>
        </form>
      )}

      {form && (
        <form className="design-transaction-form" onSubmit={submitForm}>
          <header>
            <small>RETINA ACCOUNTS · DEBIT / CREDIT</small>
            <h2>{form.isEdit ? 'Edit transaction' : 'Record transaction'}</h2>
          </header>
          <fieldset disabled={busy}>
            <div className="transaction-fields">
              <label>
                Entry Type
                <select value={form.entryType} onChange={e => patch('entryType', e.target.value)}>
                  <option value="Payment">Debit / Credit</option>
                  <option value="Contra">Contra (Kotak ↔ Cash Transfer)</option>
                </select>
              </label>
              <label>
                Payment Date
                <input type="date" required value={form.date} onChange={e => patch('date', e.target.value)} />
              </label>
              {form.entryType === 'Contra' ? (
                <>
                  <label>
                    From Account
                    <select value={form.fromAccount} onChange={e => patch('fromAccount', e.target.value)}>
                      {BANK_ACCOUNTS.map(b => (
                        <option key={b}>{b}</option>
                      ))}
                    </select>
                  </label>
                  <label>
                    To Account
                    <select value={form.toAccount} onChange={e => patch('toAccount', e.target.value)}>
                      {BANK_ACCOUNTS.map(b => (
                        <option key={b}>{b}</option>
                      ))}
                    </select>
                  </label>
                </>
              ) : (
                <>
                  <label>
                    Debit / Credit
                    <select value={form.direction} onChange={e => patch('direction', e.target.value)}>
                      <option value="Outflow">Debit (Outflow / Payment)</option>
                      <option value="Inflow">Credit (Inflow / Receipt)</option>
                    </select>
                  </label>
                  <label>
                    Bank / Cash Account
                    <select value={form.bank} onChange={e => patch('bank', e.target.value)}>
                      {BANK_ACCOUNTS.map(b => (
                        <option key={b}>{b}</option>
                      ))}
                    </select>
                  </label>
                  <label>
                    Payment Head
                    <select required value={form.head} onChange={e => patch('head', e.target.value)}>
                      <option value="">Select payment head</option>
                      {heads
                        .filter(([h]) => !BANK_ACCOUNTS.includes(h))
                        .map(([h, type]) => (
                          <option key={h} value={h}>
                            {h} ({type})
                          </option>
                        ))}
                    </select>
                  </label>
                </>
              )}
              <label>
                Amount (INR)
                <input type="number" step="0.01" min="0.01" required value={form.amount} onChange={e => patch('amount', e.target.value)} />
              </label>
              <label>
                Mode of Payment
                <select value={form.paymentMode} onChange={e => patch('paymentMode', e.target.value)}>
                  {MODES.map(m => (
                    <option key={m}>{m}</option>
                  ))}
                </select>
              </label>
              <label>
                Party / Individual
                <input value={form.beneficiary || ''} onChange={e => patch('beneficiary', e.target.value)} placeholder="Vendor, Staff or Client" />
              </label>
              <label>
                Project (optional)
                <select value={form.projectId || ''} onChange={e => patch('projectId', e.target.value)}>
                  <option value="">Retina Studio / Workshop (General)</option>
                  {projects.map(p => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                UTR / Reference
                <input value={form.reference || ''} onChange={e => patch('reference', e.target.value)} />
              </label>
              <label>
                Bill / Voucher No.
                <input value={form.billNumber || ''} onChange={e => patch('billNumber', e.target.value)} />
              </label>
              <label style={{ gridColumn: '1 / -1' }}>
                Narration / Description
                <textarea rows={2} value={form.description || ''} onChange={e => patch('description', e.target.value)} />
              </label>
              <label style={{ gridColumn: '1 / -1' }}>
                Attachment URL (optional)
                <input value={form.attachmentUrl || ''} placeholder="https://..." onChange={e => patch('attachmentUrl', e.target.value)} />
              </label>
            </div>
            <div className="accounts-actions">
              <button type="submit" disabled={busy}>
                {busy ? 'Saving...' : 'Save transaction'}
              </button>
              <button
                type="button"
                onClick={() => {
                  setForm(null);
                  onCloseEditor?.();
                }}
              >
                Cancel
              </button>
            </div>
          </fieldset>
        </form>
      )}

      {preview && (
        <div className="transaction-import">
          <h3>
            Review Imported Rows ({preview.rows.length}) {preview.isKotak ? '· Kotak Auto-Classified' : ''}
          </h3>
          <p className="accounts-period-control">
            Review suggested Heads and Parties before posting. Reversal rows (`REV-UPI`) are deselected automatically.
          </p>
          <div className="accounts-actions">
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, marginRight: 12, fontSize: 12 }}>
              <input type="checkbox" checked={autoMatch} onChange={e => setAutoMatch(e.target.checked)} />
              Auto-match with Kotak statement lines
            </label>
            <button type="button" disabled={readOnly || busy || !selectedPreview.length || invalidPreviewCount > 0} onClick={() => postRows(selectedPreview)}>
              {busy ? 'Saving…' : `Save selected (${selectedPreview.length})`}
            </button>
            <button type="button" disabled={busy} onClick={() => setPreview(null)}>
              Cancel
            </button>
          </div>
          {firstInvalidIndex >= 0 && (
            <p className="accounts-period-control" role="status">
              {invalidPreviewCount} selected row(s) need attention. Row {firstInvalidIndex + 1}: {previewIssues[firstInvalidIndex]}
              {' Correct or deselect the flagged rows to save.'}
            </p>
          )}
          <TransactionReviewTable>
            <thead>
              <tr>
                <th>
                  <input
                    type="checkbox"
                    checked={selectedPreview.length === preview.rows.length}
                    onChange={e =>
                      setPreview(p => ({ ...p, rows: p.rows.map(r => ({ ...r, selected: e.target.checked })) }))
                    }
                  />
                </th>
                <th>Date</th>
                <th>Debit / Credit</th>
                <th>Account</th>
                <th>Amount</th>
                <th>Payment Head</th>
                <th>Party / Payee</th>
                <th>Mode</th>
                <th>Reference</th>
                <th>Narration</th>
              </tr>
            </thead>
            <tbody>
              {preview.rows.map((r, i) => (
                <tr key={r.id}>
                  <td>
                    <input
                      type="checkbox"
                      checked={r.selected}
                      onChange={e =>
                        setPreview(p => ({
                          ...p,
                          rows: p.rows.map((x, idx) => (idx === i ? { ...x, selected: e.target.checked } : x))
                        }))
                      }
                    />
                  </td>
                  <td>
                    <input
                      type="date"
                      value={r.date}
                      onChange={e =>
                        setPreview(p => ({
                          ...p,
                          rows: p.rows.map((x, idx) => (idx === i ? { ...x, date: e.target.value } : x))
                        }))
                      }
                    />
                  </td>
                  <td>
                    <select
                      aria-label={`Debit, Credit or Contra for row ${i + 1}`}
                      value={r.entryType === 'Contra' ? 'Contra' : r.direction}
                      onChange={e => {
                        const choice = e.target.value;
                        setPreview(p => ({
                          ...p,
                          rows: p.rows.map((row, index) => index !== i ? row : choice === 'Contra'
                            ? { ...row, entryType: 'Contra', fromAccount: '', toAccount: '' }
                            : { ...row, entryType: 'Payment', direction: choice })
                        }));
                      }}
                    >
                      <option value="Contra">Contra</option>
                      <option value="Outflow">Debit</option>
                      <option value="Inflow">Credit</option>
                    </select>
                  </td>
                  <td>
                    {r.entryType === 'Contra' ? (
                      ['fromAccount', 'toAccount'].map(key => (
                        <label key={key}>
                          {key === 'fromAccount' ? 'From' : 'To'}
                          <select value={r[key] || ''} onChange={e => {
                            const account = e.target.value;
                            setPreview(p => ({
                              ...p,
                              rows: p.rows.map((row, index) => index === i ? { ...row, [key]: account } : row)
                            }));
                          }}>
                            <option value="">Choose</option>
                            {BANK_ACCOUNTS.map(account => <option key={account}>{account}</option>)}
                          </select>
                        </label>
                      ))
                    ) : r.bank}
                  </td>
                  <td>
                    <input aria-label={`Amount for row ${i + 1}`} type="number" min="0.01" step="0.01" value={r.amount}
                      onChange={e => setPreview(p => ({
                        ...p, rows: p.rows.map((row, index) => index === i ? { ...row, amount: e.target.value } : row)
                      }))} />
                  </td>
                  <td>
                    {r.entryType === 'Contra' ? (
                      'Contra Transfer'
                    ) : (
                      <select
                        value={r.head}
                        onChange={e =>
                          setPreview(p => ({
                            ...p,
                            rows: p.rows.map((x, idx) => (idx === i ? { ...x, head: e.target.value } : x))
                          }))
                        }
                      >
                        <option value="">Select head...</option>
                        {r.head && !heads.some(([head]) => head === r.head && !BANK_ACCOUNTS.includes(head)) && (
                          <option value={r.head} disabled>{r.head} (unmapped)</option>
                        )}
                        {heads
                          .filter(([h]) => !BANK_ACCOUNTS.includes(h))
                          .map(([h]) => (
                            <option key={h} value={h}>
                              {h}
                            </option>
                          ))}
                      </select>
                    )}
                  </td>
                  <td>
                    <input
                      value={r.beneficiary}
                      onChange={e =>
                        setPreview(p => ({
                          ...p,
                          rows: p.rows.map((x, idx) => (idx === i ? { ...x, beneficiary: e.target.value } : x))
                        }))
                      }
                    />
                  </td>
                  <td>{r.paymentMode}</td>
                  <td>{r.reference}</td>
                  <td>
                    {r.description}
                    {r.selected && previewIssues[i] && <small style={{display:'block', color:'#962f24'}}>Row {i + 1}: {previewIssues[i]}</small>}
                  </td>
                </tr>
              ))}
            </tbody>
          </TransactionReviewTable>

        </div>
      )}

      {!initialEdit && (
        <>
          <div className="transaction-filters">
            <Filter size={15} />
            <label>
              Search
              <input type="search" value={filters.search || ''} placeholder="Head, party, ref..." onChange={e => setFilters({ ...filters, search: e.target.value })} />
            </label>
            <label>
              From
              <input type="date" value={filters.from || ''} onChange={e => setFilters({ ...filters, from: e.target.value })} />
            </label>
            <label>
              To
              <input type="date" value={filters.to || ''} onChange={e => setFilters({ ...filters, to: e.target.value })} />
            </label>
            {fieldFilters.map(([label, getVal]) => {
              const vals = [...new Set(entries.map(getVal))].sort();
              const chosen = filters[label] || [];
              return (
                <details key={label}>
                  <summary>
                    {label} {chosen.length ? `(${chosen.length})` : ''}
                  </summary>
                  <div className="transaction-filter-options">
                    {vals.map(v => (
                      <label key={v}>
                        <input
                          type="checkbox"
                          checked={chosen.includes(v)}
                          onChange={e => {
                            const next = e.target.checked ? [...chosen, v] : chosen.filter(x => x !== v);
                            setFilters({ ...filters, [label]: next });
                          }}
                        />
                        {v}
                      </label>
                    ))}
                  </div>
                </details>
              );
            })}
            <button type="button" onClick={() => setFilters({})}>
              <RotateCcw size={13} /> Reset
            </button>
            <button type="button" onClick={() => setOldestFirst(v => !v)}>
              Date {oldestFirst ? '↑' : '↓'}
            </button>
            {selectedRows.length > 0 && !readOnly && (
              <button type="button" className="accounts-overview-primary" onClick={() => setDeleteTarget(selectedRows)}>
                Delete ({selectedRows.length})
              </button>
            )}
          </div>

          {deleteTarget && (
            <div className="accounts-form">
              <p>
                Delete {deleteTarget.length} selected transaction(s)? Any linked Kotak statement matches will be reopened for reconciliation.
              </p>
              <div className="accounts-actions">
                <button type="button" onClick={confirmDelete}>
                  Confirm Delete
                </button>
                <button type="button" onClick={() => setDeleteTarget(null)}>
                  Cancel
                </button>
              </div>
            </div>
          )}

          <div className="accounts-scroll">
            <table>
              <thead>
                <tr>
                  <th>
                    <input
                      type="checkbox"
                      checked={deletable.length > 0 && selectedRows.length === deletable.length}
                      onChange={e => setSelectedIds(e.target.checked ? new Set(deletable.map(r => r.id)) : new Set())}
                    />
                  </th>
                  <th>Date</th>
                  <th>Type</th>
                  <th>Account</th>
                  <th>Head / Particulars</th>
                  <th>Party</th>
                  <th>Reference</th>
                  <th>Amount</th>
                  <th>Bank Status</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {visible.map(row => {
                  const matched = isMatched(row);
                  const cash = isCashPosting(row);
                  return (
                    <tr key={row.id}>
                      <td>
                        {row.kind === 'transaction' && (
                          <input
                            type="checkbox"
                            checked={selectedIds.has(row.id)}
                            onChange={e => {
                              const next = new Set(selectedIds);
                              if (e.target.checked) next.add(row.id);
                              else next.delete(row.id);
                              setSelectedIds(next);
                            }}
                          />
                        )}
                      </td>
                      <td>{row.date}</td>
                      <td>
                        <span className={'transaction-direction ' + (row.direction === 'Inflow' ? 'credit' : 'debit')}>
                          {row.entryType === 'Contra' ? 'Contra' : row.direction === 'Inflow' ? 'Credit' : 'Debit'}
                        </span>
                      </td>
                      <td>{row.entryType === 'Contra' ? `${row.fromAccount} → ${row.toAccount}` : row.bank}</td>
                      <td>
                        <strong>{row.head || 'Contra'}</strong>
                        {row.description && <small style={{ display: 'block' }}>{row.description}</small>}
                      </td>
                      <td>{row.beneficiary || row.client || row.projectName || '—'}</td>
                      <td>{row.reference || row.billNumber || '—'}</td>
                      <td style={{ textAlign: 'right', whiteSpace: 'nowrap', fontWeight: 600 }}>{formatMoney(row.amount)}</td>
                      <td>
                        {cash ? (
                          <span className="transaction-status">Cash book</span>
                        ) : row.kind === 'invoicePayment' ? (
                          <span className="transaction-status">Invoice payment</span>
                        ) : matched ? (
                          <span className="transaction-status matched">Matched</span>
                        ) : (
                          <button type="button" onClick={() => onReconcile?.(row)}>
                            To Reconcile
                          </button>
                        )}
                      </td>
                      <td className="transaction-actions">
                        {!readOnly && row.kind === 'reconciliation' && (
                          <button type="button" disabled={busy} onClick={() => { setForm(null); setCategorizedEdit(row); }}>
                            Edit
                          </button>
                        )}
                        {!readOnly && row.kind === 'transaction' && (
                          <>
                            <button type="button" onClick={() => edit(row)}>
                              Edit
                            </button>
                            <button type="button" className="transaction-delete" onClick={() => setDeleteTarget([row])}>
                              Delete
                            </button>
                          </>
                        )}
                      </td>
                    </tr>
                  );
                })}
                {!visible.length && (
                  <tr>
                    <td colSpan={10} style={{ textAlign: 'center' }}>
                      No Debit / Credit entries yet. Record one or import your Kotak statement above.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </>
      )}
    </section>
  );
}
