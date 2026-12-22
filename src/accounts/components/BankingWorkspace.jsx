import React, { useMemo, useRef, useState } from 'react';
import { Banknote, Check, Landmark, Search, TrendingUp, Upload, X } from 'lucide-react';
import {
  BANK_ACCOUNTS,
  BANK_LABELS,
  bankBookEntries,
  formatMoney,
  reconciliationCandidates,
  reconciliationIds,
  reconciliationIndex,
  statementReconciliation,
  todayIst
} from '../lib/accounting.js';
import { KOTAK_STATEMENT_CSV_TEMPLATE, readBankStatementFile } from '../lib/kotakStatement.js';

export default function BankingWorkspace({
  invoicePayments = [],
  data,
  bridge,
  initialBank = null,
  focusTransactionId = null,
  onSaveMutation,
  onNavigate,
  readOnly,
  busy
}) {
  const [subTab, setSubTab] = useState(initialBank ? (initialBank === 'Cash' ? 'cash' : 'reconcile') : 'overview');
  const [bank, setBank] = useState(initialBank || 'Kotak');
  const [view, setView] = useState('pending');
  const [query, setQuery] = useState('');
  const [selectedStmtId, setSelectedStmtId] = useState(null);
  const [mode, setMode] = useState('match');
  const [chosen, setChosen] = useState([]);
  const [splitMatch, setSplitMatch] = useState(false);
  const [form, setForm] = useState({});
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const fileRef = useRef(null);

  const records = data?.records || [];
  const heads = data?.heads || [];
  const projects = bridge.projects || [];
  const activeBank = subTab === 'cash' ? 'Cash' : bank;
  const cashBook = activeBank === 'Cash';

  const lookup = useMemo(() => reconciliationIndex(records), [records]);
  const statements = useMemo(() => (
    cashBook ? [] : records.filter(row => row.kind === 'statement' && row.bank === activeBank)
      .sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')))
  ), [records, activeBank, cashBook]);
  const pending = useMemo(() => statements.filter(r => !lookup(r)), [statements, lookup]);
  const books = useMemo(() => bankBookEntries([...records, ...invoicePayments], activeBank), [records, invoicePayments, activeBank]);
  const used = useMemo(() => reconciliationIds(records), [records]);
  const balanceOf = b => [...records, ...invoicePayments].reduce((s, r) => s + (r.postings || []).filter(p => p.head === b).reduce((n, p) => n + (Number(p.debit) || 0) - (Number(p.credit) || 0), 0), 0);

  const activeStmt = statements.find(r => r.id === selectedStmtId) || null;
  const exactMatches = reconciliationCandidates(records, activeStmt, used);
  const allMatches = splitMatch ? reconciliationCandidates(records, activeStmt, used, true) : exactMatches;
  const selectedMatches = allMatches.filter(row => chosen.includes(row.id));
  const allocated = selectedMatches.reduce((sum, row) => sum + Math.round(Number(row.amount) * 100), 0);
  const remaining = (Math.round(Number(activeStmt?.amount || 0) * 100) - allocated) / 100;

  function openStmt(row) {
    const matches = reconciliationCandidates(records, row, used);
    setSelectedStmtId(row.id);
    setMode(row.entryType === 'Contra' ? 'contra' : matches.length ? 'match' : 'manual');
    setSplitMatch(false);
    setChosen(matches.some(match => match.id === focusTransactionId) ? [focusTransactionId] : []);
    setForm({
      head: heads.some(([head]) => head === row.suggestedHead) ? row.suggestedHead : '',
      projectId: '',
      beneficiary: row.beneficiary || '',
      classification: '',
      description: row.description || ''
    });
    setError('');
    setMessage('');
  }

  async function uploadStatement(e) {
    const files = [...(e.target.files || [])];
    e.target.value = '';
    if (!files.length) return;
    setError('');
    setMessage('');
    try {
      const rows = [];
      for (const f of files) {
        const parsed = await readBankStatementFile(f, activeBank);
        rows.push(...parsed);
      }
      if (!rows.length) throw Error('No transactions found in the uploaded statement.');
      const { result } = await onSaveMutation({ type: 'importStatements', rows, autoMatch: true });
      setQuery('');
      setSelectedStmtId(null);
      setView('pending');
      setMessage([result?.imported, result?.duplicates, result?.matched].every(Number.isSafeInteger)
        ? `${result.imported} statement lines imported · ${result.duplicates} duplicates skipped · ${result.matched} matched automatically.`
        : 'Statement upload completed. See Statement History for the saved lines.');
    } catch (err) {
      setError(err.message);
    }
  }

  async function saveReconciliation(e) {
    e?.preventDefault();
    if (!activeStmt) return;
    await onSaveMutation({
      type: 'saveReconciliation',
      statementId: activeStmt.id,
      mode,
      matchIds: mode === 'contra' ? [] : selectedMatches.map(row => row.id),
      ...form
    });
    setSelectedStmtId(null);
    setChosen([]);
    setMessage('Statement line reconciled.');
  }

  async function undoReconciliation(reconciliation) {
    if (!window.confirm('Undo this reconciliation and return the statement line to Pending?')) return;
    setError('');
    setMessage('');
    try {
      await onSaveMutation({ type: 'undoReconciliation', id: reconciliation.id });
      setView('pending');
      setSelectedStmtId(null);
      setChosen([]);
      setMessage('Reconciliation removed. The statement line is pending again.');
    } catch (err) {
      setError(err.message);
    }
  }

  const activeList = cashBook ? books : view === 'pending' ? pending : view === 'books' ? books : statements;
  const q = query.trim().toLowerCase();
  const shown = activeList.filter(
    r => !q || [r.reference, r.description, r.beneficiary, r.head].some(v => String(v || '').toLowerCase().includes(q))
  );

  return (
    <div>
      <nav className="accounts-banking-tabs" aria-label="Banking views">
        <button type="button" aria-pressed={subTab === 'overview'} onClick={() => setSubTab('overview')}>
          Overview
        </button>
        <button
          type="button"
          aria-pressed={subTab === 'reconcile'}
          onClick={() => {
            setBank('Kotak');
            setSubTab('reconcile');
          }}
        >
          Reconciliation (Kotak)
        </button>
        <button type="button" aria-pressed={subTab === 'cash'} onClick={() => setSubTab('cash')}>
          Cash book
        </button>
      </nav>

      {error && <p className="accounts-error">{error}</p>}
      {message && <p className="accounts-notice">{message}</p>}

      {subTab === 'overview' ? (
        <div className="banking-overview">
          <div className="accounts-overview-card">
            <header>
              <h2>Balances in books (as of {todayIst()})</h2>
              <div className="accounts-actions" style={{ margin: 0 }}>
                <button type="button" className="accounts-overview-primary" onClick={() => setSubTab('reconcile')}>
                  Import / Reconcile Kotak
                </button>
                <button type="button" onClick={() => onNavigate(33)}>
                  Record Transaction
                </button>
              </div>
            </header>
            <div className="accounts-overview-body">
              <div className="accounts-bank-totals">
                <div>
                  <Landmark />
                  <span>
                    {BANK_LABELS.Kotak}
                    <strong>{formatMoney(balanceOf('Kotak'))}</strong>
                  </span>
                </div>
                <div>
                  <Banknote />
                  <span>
                    {BANK_LABELS.Cash}
                    <strong>{formatMoney(balanceOf('Cash'))}</strong>
                  </span>
                </div>
              </div>
            </div>
          </div>

          <h2>Active Accounts</h2>
          <div className="accounts-scroll">
            <table>
              <thead>
                <tr>
                  <th>Account details</th>
                  <th>Pending statement lines</th>
                  <th>Verification</th>
                  <th>Book balance</th>
                  <th>Action</th>
                </tr>
              </thead>
              <tbody>
                {BANK_ACCOUNTS.map(key => (
                  <tr key={key}>
                    <td>
                      {key === 'Cash' ? <Banknote size={15} /> : <Landmark size={15} />} {BANK_LABELS[key] || key}
                    </td>
                    <td>{key === 'Cash' ? '—' : records.filter(r => r.kind === 'statement' && r.bank === key && !statementReconciliation(r, records)).length}</td>
                    <td>{key === 'Cash' ? 'Petty cash count' : 'Kotak CSV statement reconciliation'}</td>
                    <td>
                      <strong>{formatMoney(balanceOf(key))}</strong>
                    </td>
                    <td>
                      {key === 'Cash' ? (
                        <button type="button" onClick={() => setSubTab('cash')}>
                          Cash Book
                        </button>
                      ) : (
                        <button type="button" onClick={() => { setBank(key); setSubTab('reconcile'); }}>
                          Reconcile
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      ) : (
        <section className="accounts-reconciliation">
          <header className="reconcile-header">
            <div className="reconcile-bank-label">
              <strong>{BANK_LABELS[activeBank] || activeBank}</strong>
              <span className="reconcile-inline-balance">
                · Book balance: <strong>{formatMoney(balanceOf(activeBank))}</strong>
              </span>
            </div>
            <div className="accounts-actions" style={{ margin: 0 }}>
              <button type="button" className="accounts-overview-primary" disabled={readOnly} onClick={() => onNavigate(33)}>
                Add Transaction
              </button>
              {!cashBook && (
                <>
                  <button type="button" disabled={busy || readOnly} onClick={() => fileRef.current?.click()}>
                    <Upload size={14} /> Import Kotak CSV / Excel Statement
                  </button>
                  <a
                    download="Kotak_Statement_Sample_Header.csv"
                    href={'data:text/csv;charset=utf-8,' + encodeURIComponent(KOTAK_STATEMENT_CSV_TEMPLATE)}
                    style={{ fontSize: 12, padding: '7px 10px', border: '1px solid var(--studio-rule)', textDecoration: 'none' }}
                  >
                    CSV template
                  </a>
                  <input ref={fileRef} hidden type="file" multiple accept=".csv,.tsv,.xls,.xlsx" onChange={uploadStatement} />
                </>
              )}
            </div>
          </header>

          {!cashBook && (
            <nav className="reconcile-views">
              <button type="button" aria-pressed={view === 'pending'} onClick={() => setView('pending')}>
                <strong>{pending.length}</strong> Uncategorized Lines
              </button>
              <button type="button" aria-pressed={view === 'books'} onClick={() => setView('books')}>
                All Book Transactions ({books.length})
              </button>
              <button type="button" aria-pressed={view === 'statements'} onClick={() => setView('statements')}>
                Statement History ({statements.length})
              </button>
            </nav>
          )}

          <div className={'reconcile-layout' + (activeStmt ? ' has-panel' : '')}>
            <div>
              <div className="reconcile-list-toolbar">
                <label>
                  <Search size={14} />
                  <input type="search" placeholder="Search reference, payee or details" value={query} onChange={e => setQuery(e.target.value)} />
                </label>
              </div>
              <div className="accounts-scroll">
                <table>
                  <thead>
                    <tr>
                      <th>Date</th>
                      <th>{view === 'books' || cashBook ? 'Particulars' : 'Kotak Statement Details'}</th>
                      <th>Status</th>
                      <th>Deposits (CR)</th>
                      <th>Withdrawals (DR)</th>
                      <th>{view === 'books' || cashBook ? 'Running Bal.' : 'Kotak Bal.'}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {shown.map(row => {
                      const book = cashBook || view === 'books';
                      const amt = book ? row.bookAmount : row.amount;
                      const dir = book ? row.bookDirection : row.direction;
                      const reconciliation = book ? null : lookup(row);
                      const rec = book ? row.reconciled : Boolean(reconciliation);
                      return (
                        <tr key={row.id} className={activeStmt?.id === row.id ? 'is-selected' : rec ? 'reconcile-confirmed-match' : ''}>
                          <td>{row.date}</td>
                          <td>
                            {!book && !rec ? (
                              <button type="button" className="reconcile-row-open" onClick={() => openStmt(row)}>
                                <strong>{row.beneficiary || row.reference || 'Kotak Entry'}</strong>
                                <span>{row.description}</span>
                                {row.suggestedHead && <small>Suggested: {row.suggestedHead}</small>}
                              </button>
                            ) : (
                              <>
                                <strong>{row.beneficiary || row.reference || row.head || '—'}</strong>
                                <div style={{ fontSize: 12, color: 'var(--studio-muted)' }}>{row.description}</div>
                              </>
                            )}
                          </td>
                          <td>
                            <span className={'reconcile-status' + (rec ? ' done' : '')}>{book ? row.status : rec ? 'Matched' : 'To Reconcile'}</span>
                            {!readOnly && reconciliation && (
                              <button type="button" disabled={busy} onClick={() => undoReconciliation(reconciliation)}>
                                Undo Reconciliation
                              </button>
                            )}
                            {row.reversalFlag && <small style={{ display: 'block', color: '#962f24' }}>UPI Reversal</small>}
                          </td>
                          <td>{dir === 'Inflow' ? formatMoney(amt) : '—'}</td>
                          <td>{dir === 'Outflow' ? formatMoney(amt) : '—'}</td>
                          <td>
                            {book
                              ? formatMoney(row.runningBalance)
                              : row.statementBalance != null
                                ? formatMoney(row.statementBalance)
                                : '—'}
                          </td>
                        </tr>
                      );
                    })}
                    {!shown.length && (
                      <tr>
                        <td colSpan={6} style={{ textAlign: 'center', padding: 28 }}>
                          {cashBook ? 'No cash book entries yet.' : 'No lines in this view. Click "Import Kotak CSV / Excel Statement" above to upload KM90676776_statement.csv.'}
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>

            {activeStmt && (
              <aside className="reconcile-panel" aria-label="Reconcile statement">
                <header>
                  <div role="tablist">
                    <button type="button" role="tab" aria-selected={mode === 'match'} onClick={() => setMode('match')}>
                      Match ({exactMatches.length})
                    </button>
                    <button type="button" role="tab" aria-selected={mode === 'manual'} onClick={() => setMode('manual')}>
                      Categorize
                    </button>
                    <button type="button" role="tab" aria-selected={mode === 'contra'} onClick={() => setMode('contra')}>
                      Contra
                    </button>
                  </div>
                  <button type="button" onClick={() => setSelectedStmtId(null)}>
                    <X size={18} />
                  </button>
                </header>
                <div className="reconcile-selected-summary">
                  <strong>
                    {activeStmt.reference || activeStmt.beneficiary} · {formatMoney(activeStmt.amount)}
                  </strong>
                  <div>
                    {activeStmt.date} · {activeStmt.direction === 'Inflow' ? 'CR Deposit' : 'DR Withdrawal'}
                  </div>
                  <small>{activeStmt.description}</small>
                </div>
                <div className="reconcile-panel-content" key={activeStmt.id + mode + splitMatch}>
                  {mode === 'match' && (
                    <div>
                      <p>Pending to allocate: {formatMoney(remaining)}</p>
                      <label>
                        <input type="checkbox" checked={splitMatch} onChange={event => {
                          setSplitMatch(event.target.checked);
                          setChosen([]);
                        }} />
                        Match multiple entries
                      </label>
                      {allMatches.map(m => (
                        <button
                          key={m.id}
                          type="button"
                          className={'reconcile-match' + (chosen.includes(m.id) ? ' selected' : '')}
                          onClick={() => setChosen(ids => (ids.includes(m.id) ? ids.filter(x => x !== m.id) : splitMatch ? [...ids, m.id] : [m.id]))}
                        >
                          <span>
                            <strong>
                              {m.beneficiary || m.head} · {formatMoney(m.amount)}
                            </strong>
                            <small>
                              {m.date} · {m.description || m.reference}
                            </small>
                          </span>
                          {chosen.includes(m.id) && <Check size={16} />}
                        </button>
                      ))}
                      {!allMatches.length && <p>No unreconciled {splitMatch ? 'smaller entries' : 'entries for ' + formatMoney(activeStmt.amount)} found for this bank and direction.</p>}
                    </div>
                  )}
                  {mode === 'manual' && (
                    <form id="rec-manual-form" onSubmit={saveReconciliation}>
                      <label>
                        Ledger Head
                        <select required value={form.head || ''} onChange={e => setForm({ ...form, head: e.target.value })}>
                          <option value="">Select ledger head...</option>
                          {heads
                            .filter(([h]) => !BANK_ACCOUNTS.includes(h))
                            .map(([h]) => (
                              <option key={h}>{h}</option>
                            ))}
                        </select>
                      </label>
                      <label>
                        Party / Payee
                        <input value={form.beneficiary || ''} onChange={e => setForm({ ...form, beneficiary: e.target.value })} />
                      </label>
                      <label>
                        Project
                        <select value={form.projectId || ''} onChange={e => setForm({ ...form, projectId: e.target.value })}>
                          <option value="">General / Workshop</option>
                          {projects.map(p => (
                            <option key={p.id} value={p.id}>
                              {p.name}
                            </option>
                          ))}
                        </select>
                      </label>
                      <label>
                        Description
                        <textarea rows={2} value={form.description || ''} onChange={e => setForm({ ...form, description: e.target.value })} />
                      </label>
                    </form>
                  )}
                  {mode === 'contra' && (
                    <p>
                      Records a {formatMoney(activeStmt.amount)} internal transfer between Kotak Mahindra Bank and Cash in Hand without affecting P&amp;L.
                    </p>
                  )}
                </div>
                <footer>
                  <div className="accounts-actions" style={{ margin: 0 }}>
                    <button
                      type="button"
                      disabled={busy || readOnly || (mode === 'match' && (!selectedMatches.length || remaining !== 0)) || (mode === 'manual' && !form.head)}
                      onClick={saveReconciliation}
                    >
                      {busy ? 'Saving...' : mode === 'match' ? 'Confirm Match' : mode === 'contra' ? 'Save Contra' : 'Categorize & Post'}
                    </button>
                    <button type="button" onClick={() => setSelectedStmtId(null)}>
                      Cancel
                    </button>
                  </div>
                </footer>
              </aside>
            )}
          </div>
        </section>
      )}
    </div>
  );
}
