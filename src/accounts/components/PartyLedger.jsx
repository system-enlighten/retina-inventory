import React, { useMemo, useState } from 'react';
import { Download, Printer } from 'lucide-react';
import { BANK_ACCOUNTS, BANK_LABELS, formatMoney, partyLedger, RETINA_COMPANY_NAME, todayIst } from '../lib/accounting.js';

const ledgerHeaders = ['Date', 'Particulars', 'Vch Type', 'Vch No.', 'Debit', 'Credit', 'Closing Balance'];
const ledgerAmount = new Intl.NumberFormat('en-IN', {
  minimumFractionDigits: 2, maximumFractionDigits: 2
});

function formatLedgerBalance(balance, formatAmount = value => ledgerAmount.format(value / 100)) {
  if (balance == null) return '';
  const side = balance > 0 ? ' Dr' : balance < 0 ? ' Cr' : '';
  return formatAmount(Math.abs(balance)) + side;
}

function ledgerDate(date) {
  if (!date) return '';
  const [year, month, day] = date.split('-');
  const monthName = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][Number(month) - 1];
  return monthName ? `${Number(day)}-${monthName}-${year.slice(-2)}` : date;
}

function ledgerParticulars(record, debit, credit) {
  if (record.kind === 'invoice') return 'Sales';
  if (record.kind === 'supplierBill') return 'Purchase';
  if (record.kind === 'debtorEntry') {
    if (!credit) return 'Sales';
    if (!debit && record.receivedBank && !record.receivedCash && !record.rateDiff) return 'Bank';
    if (!debit && record.receivedCash && !record.receivedBank && !record.rateDiff) return 'Cash in Hand';
    return 'Account adjustment';
  }
  const account = record.bank || record.postings?.find(posting => BANK_ACCOUNTS.includes(posting.head))?.head;
  return BANK_LABELS[account] || account || record.paymentMode || (credit ? 'Receipt' : 'Payment');
}

export default function PartyLedger({ data, bridge, onSaveMutation, readOnly, busy }) {
  const [partyQuery, setPartyQuery] = useState('');
  const [partyKey, setPartyKey] = useState('');
  const [partyDraft, setPartyDraft] = useState(null);
  const [period, setPeriod] = useState('all');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');

  const records = data?.records || [];
  const parties = useMemo(() => partyLedger(records, bridge.invoices || [], bridge.bills || []), [records, bridge.invoices, bridge.bills]);
  const sorted = useMemo(() => [...parties.entries()].sort(([, a], [, b]) => a.name.localeCompare(b.name)), [parties]);
  const q = partyQuery.trim().toLowerCase();
  const visible = sorted.filter(([, p]) => p.name.toLowerCase().includes(q));
  const activeKey = visible.some(([k]) => k === partyKey) ? partyKey : visible[0]?.[0];
  const party = activeKey ? parties.get(activeKey) : null;

  const entries = (party?.entries || []).filter(({ record }) => (!fromDate || record.date >= fromDate) && (!toDate || record.date <= toDate));
  const opening = fromDate ? party?.entries.filter(({ record }) => record.date < fromDate).at(-1)?.balance || 0 : 0;
  const drTotal = entries.reduce((n, r) => n + r.debit, 0);
  const crTotal = entries.reduce((n, r) => n + r.credit, 0);
  const closing = opening + drTotal - crTotal;

  const openingDebit = Math.max(opening, 0);
  const openingCredit = Math.max(-opening, 0);
  const debitSubtotal = openingDebit + drTotal;
  const creditSubtotal = openingCredit + crTotal;
  const balancedTotal = Math.max(debitSubtotal, creditSubtotal);
  const closingDebit = Math.max(-closing, 0);
  const closingCredit = Math.max(closing, 0);
  const ledgerRows = [
    [fromDate, opening < 0 ? 'By' : 'To', 'Opening Balance', '', '', openingDebit, openingCredit, opening],
    ...entries.map(({ record, debit, credit, balance }) => [
      record.date, debit ? 'To' : 'By',
      ledgerParticulars(record, debit, credit),
      record.documentType || record.kind,
      record.number || record.billNo || record.reference || '',
      debit, credit, balance
    ])
  ];
  const ledgerFooter = [
    ['', '', '', '', '', debitSubtotal, creditSubtotal],
    ['', closing > 0 ? 'By' : closing < 0 ? 'To' : '', 'Closing Balance', '', '', closingDebit, closingCredit, closing],
    ['', '', '', '', '', balancedTotal, balancedTotal]
  ];

  const fy = Number(todayIst().slice(0, 4)) - (todayIst().slice(5, 7) < '04' ? 1 : 0);
  const years = [fy, fy - 1, fy - 2];

  function choosePeriod(val) {
    setPeriod(val);
    if (val === 'custom') return;
    if (val === 'all') {
      setFromDate('');
      setToDate('');
      return;
    }
    setFromDate(`${val}-04-01`);
    setToDate(`${Number(val) + 1}-03-31`);
  }

  function exportPartyCsv() {
    if (!party) return;
    const amount = value => value ? (value / 100).toFixed(2) : '';
    const rows = [ledgerHeaders, ...[...ledgerRows, ...ledgerFooter].map(
      ([date, side, particulars, type, number, debit, credit, balance]) =>
        [ledgerDate(date), [side, particulars].filter(Boolean).join(' '), type, number, amount(debit), amount(credit), formatLedgerBalance(balance, value => (value / 100).toFixed(2))]
    )];
    const csv = rows.map(row => row.map(value => `"${String(value ?? '').replaceAll('"', '""')}"`).join(',')).join('\r\n');
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `${party.name.replace(/[^a-z0-9]+/gi, '_')}_Ledger.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function renderLedgerRow([date, side, particulars, type, number, debit, credit, balance], index) {
    return (
      <tr key={index}>
        <td>{ledgerDate(date)}</td>
        <td><span className="party-ledger-side">{side}</span>{particulars}</td>
        <td>{type}</td>
        <td>{number}</td>
        <td>{debit ? ledgerAmount.format(debit / 100) : ''}</td>
        <td>{credit ? ledgerAmount.format(credit / 100) : ''}</td>
        <td>{formatLedgerBalance(balance)}</td>
      </tr>
    );
  }

  async function savePartyForm(e) {
    e.preventDefault();
    const saved = await onSaveMutation({ type: 'saveParty', ...partyDraft });
    setPartyDraft(null);
    if (saved?.result?.name) setPartyKey(saved.result.name.toLowerCase());
  }

  return (
    <div className="invoice-workspace party-ledger-workspace">
      <aside className="invoice-list" aria-label="Party list">
        <header>
          <h2>Parties</h2>
          {!readOnly && (
            <button type="button" onClick={() => setPartyDraft({ name: '', partyType: 'Both', address: '', contact: '', phone: '', contactEmail: '', gstin: '', aliases: [] })}>
              + Add Party
            </button>
          )}
        </header>
        <input type="search" className="invoice-search" placeholder="Search by party name..." value={partyQuery} onChange={e => setPartyQuery(e.target.value)} />
        {visible.map(([key, item]) => (
          <button type="button" key={key} className="invoice-list-row" aria-current={activeKey === key ? 'true' : undefined} onClick={() => setPartyKey(key)}>
            <strong>{item.name}</strong>
            <small>{item.entries.length} entries</small>
          </button>
        ))}
        {!visible.length && <p style={{ padding: 14 }}>No parties yet. Add one or issue invoices/bills.</p>}
      </aside>

      <section className="invoice-detail">
        {partyDraft && (
          <form className="accounts-form" onSubmit={savePartyForm}>
            <h3>{partyDraft.id ? 'Edit Party Profile' : 'Add Party Profile'}</h3>
            <div className="accounts-fields">
              <label>
                Party Name <input required value={partyDraft.name} onChange={e => setPartyDraft({ ...partyDraft, name: e.target.value })} />
              </label>
              <label>
                Type
                <select value={partyDraft.partyType || 'Both'} onChange={e => setPartyDraft({ ...partyDraft, partyType: e.target.value })}>
                  <option>Debtor (Client)</option>
                  <option>Creditor (Supplier)</option>
                  <option>Both</option>
                </select>
              </label>
              <label>
                GSTIN <input value={partyDraft.gstin || ''} onChange={e => setPartyDraft({ ...partyDraft, gstin: e.target.value.toUpperCase() })} />
              </label>
              <label>
                Contact Person <input value={partyDraft.contact || ''} onChange={e => setPartyDraft({ ...partyDraft, contact: e.target.value })} />
              </label>
              <label>
                Phone <input value={partyDraft.phone || ''} onChange={e => setPartyDraft({ ...partyDraft, phone: e.target.value })} />
              </label>
              <label>
                Email <input type="email" value={partyDraft.contactEmail || ''} onChange={e => setPartyDraft({ ...partyDraft, contactEmail: e.target.value })} />
              </label>
              <label>
                Address <input value={partyDraft.address || ''} onChange={e => setPartyDraft({ ...partyDraft, address: e.target.value })} />
              </label>
              <label>
                Aliases in Kotak Statement (comma-separated)
                <input value={(partyDraft.aliases || []).join(', ')} onChange={e => setPartyDraft({ ...partyDraft, aliases: e.target.value.split(',').map(s => s.trim()).filter(Boolean) })} />
              </label>
            </div>
            <div className="accounts-actions">
              <button type="submit" disabled={busy}>
                Save Party
              </button>
              <button type="button" onClick={() => setPartyDraft(null)}>
                Cancel
              </button>
            </div>
          </form>
        )}

        {party ? (
          <>
            <header className="invoice-detail-heading">
              <div>
                <h2>{party.name}</h2>
                <small>
                  {RETINA_COMPANY_NAME} · {party.profile?.gstin ? `GSTIN ${party.profile.gstin} · ` : ''}
                  {entries.length} ledger entries
                </small>
              </div>
              {!readOnly && (
                <div className="accounts-actions" style={{ margin: 0 }}>
                  <button type="button" onClick={() => setPartyDraft({ ...party.profile, name: party.name })}>
                    Edit Party
                  </button>
                  {party.profile?.id && (
                    <button
                      type="button"
                      onClick={() => {
                        if (window.confirm(`Delete profile for ${party.name}?`)) onSaveMutation({ type: 'deleteParty', id: party.profile.id });
                      }}
                    >
                      Delete
                    </button>
                  )}
                </div>
              )}
            </header>

            <div className="party-ledger-content">
              <div className="accounts-toolbar">
                <label>
                  Period
                  <select value={period} onChange={e => choosePeriod(e.target.value)}>
                    <option value="all">All dates</option>
                    {years.map(y => (
                      <option key={y} value={y}>
                        FY {y}–{String(y + 1).slice(-2)}
                      </option>
                    ))}
                    <option value="custom">Custom</option>
                  </select>
                </label>
                <label>
                  From <input type="date" value={fromDate} onChange={e => { setPeriod('custom'); setFromDate(e.target.value); }} />
                </label>
                <label>
                  To <input type="date" value={toDate} onChange={e => { setPeriod('custom'); setToDate(e.target.value); }} />
                </label>
                <button type="button" onClick={exportPartyCsv}>
                  <Download size={13} /> Export CSV
                </button>
                <button type="button" onClick={() => window.print()}>
                  <Printer size={13} /> Print / PDF
                </button>
              </div>

              <dl className="party-ledger-totals">
                <div>
                  <dt>Opening</dt>
                  <dd>{formatMoney(opening)}</dd>
                </div>
                <div>
                  <dt>Total Debit</dt>
                  <dd>{formatMoney(drTotal)}</dd>
                </div>
                <div>
                  <dt>Total Credit</dt>
                  <dd>{formatMoney(crTotal)}</dd>
                </div>
                <div>
                  <dt>Closing ({closing >= 0 ? 'Dr' : 'Cr'})</dt>
                  <dd>{formatMoney(Math.abs(closing))}</dd>
                </div>
              </dl>

              <div className="party-ledger-table-wrap">
                <table className="party-ledger-table">
                  <colgroup>
                    {[10, 25, 14, 16, 11, 11, 13].map((width, i) => <col key={i} style={{ width: `${width}%` }} />)}
                  </colgroup>
                  <thead>
                    <tr>{ledgerHeaders.map(header => <th scope="col" key={header}>{header}</th>)}</tr>
                  </thead>
                  <tbody>{ledgerRows.map((row, index) => {
                    const repeatedDate = index > 1 && row[0] === ledgerRows[index - 1][0];
                    return renderLedgerRow(repeatedDate ? ['', ...row.slice(1)] : row, index);
                  })}</tbody>
                  <tfoot>{ledgerFooter.map(renderLedgerRow)}</tfoot>
                </table>
              </div>
            </div>
          </>
        ) : (
          <p style={{ padding: 20 }}>Select a party on the left to inspect its Debit/Credit statement.</p>
        )}
      </section>
    </div>
  );
}
