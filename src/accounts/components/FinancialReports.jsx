import React, { useMemo, useState } from 'react';
import { Download } from 'lucide-react';
import {
  BANK_ACCOUNTS,
  buildTrialBalance,
  buildTrialLedger,
  formatMoney,
  journalParty,
  RETINA_COMPANY_NAME,
  todayIst,
  trialBalanceSides
} from '../lib/accounting.js';
import DebitCreditTransactions from './DebitCreditTransactions.jsx';

const sumField = (rows, key) => rows.reduce((s, r) => s + (Number(r[key]) || 0), 0);

export default function FinancialReports({ data, bridge, onSaveMutation, readOnly, busy }) {
  const [view, setView] = useState('Overview');
  const [fy, setFy] = useState('current');
  const [asOf, setAsOf] = useState(todayIst);
  const [showZero, setShowZero] = useState(false);
  const [trialHead, setTrialHead] = useState('');
  const [trialEdit, setTrialEdit] = useState(null);
  const [openingDraft, setOpeningDraft] = useState(null);

  const records = data?.records || [];
  const heads = data?.heads || [];
  const recordsById = useMemo(() => new Map(records.map(r => [r.id, r])), [records]);
  const today = todayIst();
  const currentFy = Number(today.slice(0, 4)) - (today.slice(5, 7) < '04' ? 1 : 0);

  let startDate = '';
  let endDate = today;
  if (fy !== 'all') {
    const y = Number(fy === 'current' ? currentFy : fy);
    startDate = `${y}-04-01`;
    endDate = [today, `${y + 1}-03-31`].sort()[0];
  }

  const periodRecords = records.filter(r => (!startDate || r.date >= startDate) && (!endDate || r.date <= endDate));
  const periodBalances = new Map();
  for (const r of periodRecords) {
    for (const p of r.postings || []) {
      periodBalances.set(p.head, (periodBalances.get(p.head) || 0) + (Number(p.debit) || 0) - (Number(p.credit) || 0));
    }
  }
  const typeBalance = type => heads.filter(([, t]) => t === type).reduce((s, [h]) => s + (periodBalances.get(h) || 0), 0);
  const revenue = -typeBalance('Revenue');
  const directExp = typeBalance('Direct expense');
  const grossProfit = revenue - directExp;
  const opExp = typeBalance('Expense');
  const netProfit = grossProfit - opExp;

  const cashMove = postings => postings.reduce((n, p) => (BANK_ACCOUNTS.includes(p.head) ? n + (Number(p.debit) || 0) - (Number(p.credit) || 0) : n), 0);
  const openingCash = startDate ? records.filter(r => r.date < startDate).reduce((s, r) => s + cashMove(r.postings || []), 0) : 0;
  let cashIn = 0;
  let cashOut = 0;
  for (const r of periodRecords) {
    if (r.kind === 'opening' || r.entryType === 'Contra') continue;
    const net = cashMove(r.postings || []);
    if (net > 0) cashIn += net;
    if (net < 0) cashOut += -net;
  }
  const closingCash = openingCash + cashMove(periodRecords.flatMap(r => r.postings || []));

  const bsBalances = new Map();
  for (const r of records) {
    if (!r.date || r.date > asOf) continue;
    for (const p of r.postings || []) {
      bsBalances.set(p.head, (bsBalances.get(p.head) || 0) + (Number(p.debit) || 0) - (Number(p.credit) || 0));
    }
  }
  const bsSections = ['Asset', 'Liability', 'Equity'].map((type, idx) => {
    const label = ['Assets', 'Liabilities', 'Equity (Proprietor Capital & Earnings)'][idx];
    const rows = heads
      .filter(([, k]) => k === type)
      .map(([h, , sub]) => ({ label: h, subhead: sub, val: idx === 0 ? bsBalances.get(h) || 0 : -(bsBalances.get(h) || 0) }));
    if (type === 'Equity') {
      const earnings = heads
        .filter(([, k]) => ['Revenue', 'Direct expense', 'Expense'].includes(k))
        .reduce((s, [h]) => s + -(bsBalances.get(h) || 0), 0);
      rows.push({ label: 'Current / Retained Net Earnings', subhead: 'Proprietorship P&L', val: earnings });
    }
    return { label, rows, subtotal: rows.reduce((s, r) => s + r.val, 0) };
  });

  const trial = view === 'Trial Balance' ? buildTrialBalance(heads, records, startDate, endDate) : null;
  const trialRows = (trial?.rows || []).filter(r => showZero || r.balance !== 0);
  const trialLedger = trial && trialHead ? buildTrialLedger(periodRecords, trialHead, trial.rows.find(r => r.name === trialHead)?.opening || 0) : { rows: [], closing: 0 };

  function exportCsv(filename, headers, rows) {
    const url = URL.createObjectURL(new Blob([[headers.join(','), ...rows.map(r => r.join(','))].join('\n')], { type: 'text/csv;charset=utf-8' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  async function saveOpening(e) {
    e.preventDefault();
    await onSaveMutation({ type: 'saveOpening', ...openingDraft });
    setOpeningDraft(null);
  }

  return (
    <section className="financial-reports">
      <nav className="accounts-banking-tabs" aria-label="Financial report views">
        {['Overview', 'Profit & Loss', 'Balance Sheet', 'Cash Flow', 'Trial Balance'].map(tab => (
          <button key={tab} type="button" aria-pressed={view === tab} onClick={() => setView(tab)}>
            {tab}
          </button>
        ))}
      </nav>

      <div className="accounts-toolbar">
        {view === 'Balance Sheet' ? (
          <label>
            As of <input type="date" value={asOf} onChange={e => setAsOf(e.target.value)} />
          </label>
        ) : (
          <>
            <label>
              Period
              <select value={fy} onChange={e => setFy(e.target.value)}>
                <option value="current">
                  Current FY ({currentFy}-{String(currentFy + 1).slice(2)})
                </option>
                <option value={String(currentFy - 1)}>
                  Previous FY ({currentFy - 1}-{String(currentFy).slice(2)})
                </option>
                <option value="all">All time</option>
              </select>
            </label>
            <small>{startDate ? `${startDate} to ${endDate}` : `Through ${endDate}`}</small>
          </>
        )}
      </div>

      {view === 'Overview' && (
        <div className="financial-report-metrics">
          {[
            ['Revenue', revenue, 'Profit & Loss'],
            ['Direct + Operating Expenses', directExp + opExp, 'Profit & Loss'],
            ['Net Profit', netProfit, 'Profit & Loss'],
            ['Closing Cash & Bank', closingCash, 'Cash Flow']
          ].map(([label, val, target]) => (
            <button key={label} type="button" onClick={() => setView(target)}>
              <span>{label}</span>
              <strong>{formatMoney(val)}</strong>
              <small>{target} ↗</small>
            </button>
          ))}
        </div>
      )}

      {view === 'Profit & Loss' && (
        <>
          <div className="financial-report-section-head">
            <h2>Profit &amp; Loss (Proprietorship)</h2>
            <button
              type="button"
              onClick={() =>
                exportCsv('Retina_Profit_and_Loss.csv', ['Measure', 'Amount (INR)'], [
                  ['Revenue', (revenue / 100).toFixed(2)],
                  ['Direct Cost / COGS', (directExp / 100).toFixed(2)],
                  ['Gross Profit', (grossProfit / 100).toFixed(2)],
                  ['Operating Expenses', (opExp / 100).toFixed(2)],
                  ['Net Profit', (netProfit / 100).toFixed(2)]
                ])
              }
            >
              <Download size={13} /> Export CSV
            </button>
          </div>
          <div className="accounts-scroll">
            <table>
              <thead>
                <tr>
                  <th>Measure</th>
                  <th style={{ textAlign: 'right' }}>Amount</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td>Sales &amp; Operating Revenue</td>
                  <td style={{ textAlign: 'right' }}>{formatMoney(revenue)}</td>
                </tr>
                <tr>
                  <td>Direct Costs (Materials, Job Work, Inward Freight)</td>
                  <td style={{ textAlign: 'right' }}>{formatMoney(directExp)}</td>
                </tr>
                <tr data-status="report-total">
                  <td>Gross Profit</td>
                  <td style={{ textAlign: 'right' }}>{formatMoney(grossProfit)}</td>
                </tr>
                <tr>
                  <td>Operating &amp; Admin Expenses</td>
                  <td style={{ textAlign: 'right' }}>{formatMoney(opExp)}</td>
                </tr>
                <tr data-status="report-total">
                  <td>Net Profit (Transferred to Proprietor Capital)</td>
                  <td style={{ textAlign: 'right' }}>{formatMoney(netProfit)}</td>
                </tr>
              </tbody>
            </table>
          </div>
        </>
      )}

      {view === 'Balance Sheet' && (
        <section className="accounts-balance-sheet">
          <header>
            <span>{RETINA_COMPANY_NAME} (Proprietorship)</span>
            <h2>Balance Sheet as of {asOf}</h2>
            <span>Amounts in INR</span>
          </header>
          <div className="accounts-scroll">
            <table>
              <thead>
                <tr>
                  <th>Account</th>
                  <th style={{ textAlign: 'right' }}>Balance</th>
                </tr>
              </thead>
              {bsSections.map(sec => (
                <tbody key={sec.label}>
                  <tr className="balance-sheet-group">
                    <th colSpan={2}>{sec.label}</th>
                  </tr>
                  {sec.rows.map(row => (
                    <tr key={row.label} className="balance-sheet-account">
                      <th>
                        {row.label} {row.subhead && <small style={{ color: 'var(--studio-muted)' }}>· {row.subhead}</small>}
                      </th>
                      <td style={{ textAlign: 'right' }}>{row.val ? formatMoney(row.val) : '—'}</td>
                    </tr>
                  ))}
                  <tr data-status="report-total">
                    <td>Total {sec.label}</td>
                    <td style={{ textAlign: 'right' }}>{formatMoney(sec.subtotal)}</td>
                  </tr>
                </tbody>
              ))}
              <tfoot>
                <tr className="balance-sheet-total">
                  <td>Total Liabilities &amp; Proprietor Equity</td>
                  <td style={{ textAlign: 'right' }}>{formatMoney(bsSections[1].subtotal + bsSections[2].subtotal)}</td>
                </tr>
              </tfoot>
            </table>
          </div>
        </section>
      )}

      {view === 'Cash Flow' && (
        <div className="accounts-scroll">
          <h2>Cash &amp; Bank Movement ({BANK_ACCOUNTS.join(' + ')})</h2>
          <table>
            <thead>
              <tr>
                <th>Cash / Bank Account</th>
                <th style={{ textAlign: 'right' }}>Inflows</th>
                <th style={{ textAlign: 'right' }}>Outflows</th>
                <th style={{ textAlign: 'right' }}>Net Movement</th>
              </tr>
            </thead>
            <tbody>
              {BANK_ACCOUNTS.map(b => {
                const rows = periodRecords.flatMap(r => r.postings || []).filter(p => p.head === b);
                const dr = sumField(rows, 'debit');
                const cr = sumField(rows, 'credit');
                return (
                  <tr key={b}>
                    <td>{b}</td>
                    <td style={{ textAlign: 'right' }}>{formatMoney(dr)}</td>
                    <td style={{ textAlign: 'right' }}>{formatMoney(cr)}</td>
                    <td style={{ textAlign: 'right' }}>{formatMoney(dr - cr)}</td>
                  </tr>
                );
              })}
              <tr data-status="report-total">
                <td>Period Cash &amp; Bank Closing (Opening {formatMoney(openingCash)} + In {formatMoney(cashIn)} − Out {formatMoney(cashOut)})</td>
                <td style={{ textAlign: 'right' }}>{formatMoney(cashIn)}</td>
                <td style={{ textAlign: 'right' }}>{formatMoney(cashOut)}</td>
                <td style={{ textAlign: 'right' }}>{formatMoney(closingCash)}</td>
              </tr>
            </tbody>
          </table>
        </div>
      )}

      {view === 'Trial Balance' && trial && (
        <>
          <div className="financial-report-section-head">
            <h2>Trial Balance</h2>
            <div className="accounts-actions" style={{ margin: 0 }}>
              {!readOnly && (
                <button type="button" onClick={() => setOpeningDraft({ date: todayIst(), debitHead: 'Kotak', creditHead: 'Opening Balance Equity', amount: '', description: 'Opening balance' })}>
                  + Add Opening Journal
                </button>
              )}
              <button
                type="button"
                onClick={() =>
                  exportCsv(
                    'Retina_Trial_Balance.csv',
                    ['Account', 'Type', 'Debit', 'Credit'],
                    trialRows.map(r => {
                      const s = trialBalanceSides(r);
                      return [`"${r.name}"`, r.type, (s.debit / 100).toFixed(2), (s.credit / 100).toFixed(2)];
                    })
                  )
                }
              >
                <Download size={13} /> Export CSV
              </button>
            </div>
          </div>

          {openingDraft && (
            <form className="accounts-form" onSubmit={saveOpening}>
              <h3>Add Opening Journal</h3>
              <div className="accounts-fields">
                <label>
                  Date <input type="date" required value={openingDraft.date} onChange={e => setOpeningDraft({ ...openingDraft, date: e.target.value })} />
                </label>
                <label>
                  Debit Head
                  <select value={openingDraft.debitHead} onChange={e => setOpeningDraft({ ...openingDraft, debitHead: e.target.value })}>
                    {heads.map(([h]) => (
                      <option key={h}>{h}</option>
                    ))}
                  </select>
                </label>
                <label>
                  Credit Head
                  <select value={openingDraft.creditHead} onChange={e => setOpeningDraft({ ...openingDraft, creditHead: e.target.value })}>
                    {heads.map(([h]) => (
                      <option key={h}>{h}</option>
                    ))}
                  </select>
                </label>
                <label>
                  Amount (INR) <input type="number" step="0.01" min="0.01" required value={openingDraft.amount} onChange={e => setOpeningDraft({ ...openingDraft, amount: e.target.value })} />
                </label>
                <label>
                  Description <input required value={openingDraft.description} onChange={e => setOpeningDraft({ ...openingDraft, description: e.target.value })} />
                </label>
              </div>
              <div className="accounts-actions">
                <button type="submit" disabled={busy}>
                  Post Opening Journal
                </button>
                <button type="button" onClick={() => setOpeningDraft(null)}>
                  Cancel
                </button>
              </div>
            </form>
          )}

          <div className="accounts-toolbar">
            <strong style={{ color: trial.debit === trial.credit ? '#2e7d32' : '#a52820' }}>
              {trial.debit === trial.credit ? 'Balanced' : 'Discrepancy'} · Debit {formatMoney(trial.debit)} · Credit {formatMoney(trial.credit)}
            </strong>
            <label>
              <input type="checkbox" checked={showZero} onChange={e => setShowZero(e.target.checked)} /> Show zero balances
            </label>
          </div>

          <div className="accounts-scroll">
            <table>
              <thead>
                <tr>
                  <th>Particulars</th>
                  <th>Type</th>
                  <th style={{ textAlign: 'right' }}>Debit</th>
                  <th style={{ textAlign: 'right' }}>Credit</th>
                </tr>
              </thead>
              <tbody>
                {trialRows.map(row => {
                  const s = trialBalanceSides(row);
                  return (
                    <tr key={row.name}>
                      <td>
                        <button type="button" className="trial-head-link" onClick={() => setTrialHead(trialHead === row.name ? '' : row.name)}>
                          {row.name}
                        </button>
                      </td>
                      <td>{row.type}</td>
                      <td style={{ textAlign: 'right' }}>{s.debit ? formatMoney(s.debit) : '—'}</td>
                      <td style={{ textAlign: 'right' }}>{s.credit ? formatMoney(s.credit) : '—'}</td>
                    </tr>
                  );
                })}
                <tr data-status="report-total">
                  <td>Total</td>
                  <td />
                  <td style={{ textAlign: 'right' }}>{formatMoney(trial.debit)}</td>
                  <td style={{ textAlign: 'right' }}>{formatMoney(trial.credit)}</td>
                </tr>
              </tbody>
            </table>
          </div>

          {trialHead && (
            <section className="trial-ledger">
              <header className="financial-report-section-head">
                <h3>
                  {trialHead} Ledger ({trialLedger.rows.length} entries)
                </h3>
                <button type="button" onClick={() => setTrialHead('')}>
                  Close Ledger
                </button>
              </header>
              <div className="accounts-scroll">
                <table>
                  <thead>
                    <tr>
                      <th>Date</th>
                      <th>Description / Ref</th>
                      <th>Party</th>
                      <th>Debit</th>
                      <th>Credit</th>
                      <th>Balance</th>
                      <th>Action</th>
                    </tr>
                  </thead>
                  <tbody>
                    {trialLedger.rows.map(({ record, debit, credit, balance }) => (
                      <tr key={record.id}>
                        <td>{record.date}</td>
                        <td>{record.description || record.reference || record.kind}</td>
                        <td>{journalParty(record, recordsById) || '—'}</td>
                        <td>{debit ? formatMoney(debit) : '—'}</td>
                        <td>{credit ? formatMoney(credit) : '—'}</td>
                        <td>
                          {formatMoney(Math.abs(balance))} {balance >= 0 ? 'Dr' : 'Cr'}
                        </td>
                        <td>
                          {!readOnly && record.kind === 'transaction' && (
                            <button type="button" onClick={() => setTrialEdit(record)}>
                              Edit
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

          {trialEdit && (
            <div style={{ marginTop: 14 }}>
              <DebitCreditTransactions
                initialEdit={trialEdit}
                records={records}
                projects={bridge.projects || []}
                heads={heads}
                onSaveMutation={onSaveMutation}
                readOnly={readOnly}
                busy={busy}
                onCloseEditor={() => setTrialEdit(null)}
              />
            </div>
          )}
        </>
      )}
    </section>
  );
}
