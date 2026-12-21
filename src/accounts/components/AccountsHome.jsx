import React, { useState } from 'react';
import { ArrowUpRight } from 'lucide-react';
import {
  BANK_ACCOUNTS,
  BANK_LABELS,
  fiscalStart,
  formatMoney,
  monthLabel,
  monthsFor,
  reconciliationSummary
} from '../lib/accounting.js';

const sum = (rows, fn) => rows.reduce((n, row) => n + fn(row), 0);
const movement = (record, heads) =>
  sum(record.postings || [], p => (heads.includes(p.head) ? (Number(p.debit) || 0) - (Number(p.credit) || 0) : 0));

function Card({ title, action, children, wide = false }) {
  return (
    <section className={'accounts-overview-card' + (wide ? ' is-wide' : '')}>
      <header>
        <h2>{title}</h2>
        {action}
      </header>
      <div className="accounts-overview-body">{children}</div>
    </section>
  );
}

function ActivityChart({ rows, labels, loading = false, selectedMonth, onSelect }) {
  const display = value => (loading ? '—' : formatMoney(value));
  const values = rows.flatMap(r => [r.first, r.second]);
  const top = Math.max(1, ...values);
  const bottom = Math.min(0, ...values);
  const range = top - bottom || 1;
  return (
    <>
      <div className="accounts-chart-legend">
        <span>{labels[0]}</span>
        <span>{labels[1]}</span>
      </div>
      <div className="accounts-chart" style={{ gridTemplateColumns: `repeat(${Math.max(1, rows.length)}, minmax(0, 1fr))` }}>
        {rows.map(row => {
          const bars = (
            <>
              <div className="accounts-chart-bars" aria-hidden="true">
                {[row.first, row.second].map((value, index) => (
                  <span
                    key={index}
                    title={`${row.label} · ${labels[index]} · ${display(value)}`}
                    style={{
                      height: (Math.abs(value) / range) * 100 + '%',
                      bottom: ((Math.min(0, value) - bottom) / range) * 100 + '%'
                    }}
                  />
                ))}
              </div>
              <small>{row.label}</small>
            </>
          );
          return (
            <div key={row.label}>
              {onSelect ? (
                <button
                  type="button"
                  className="accounts-month-bar"
                  aria-pressed={selectedMonth === row.key}
                  disabled={loading}
                  onClick={() => onSelect(row.key)}
                >
                  {bars}
                </button>
              ) : (
                bars
              )}
            </div>
          );
        })}
      </div>
      <details className="accounts-chart-values">
        <summary>View chart values</summary>
        <div className="accounts-scroll">
          <table>
            <thead>
              <tr>
                <th>Period</th>
                <th>{labels[0]}</th>
                <th>{labels[1]}</th>
                {onSelect && <th>Closing balance</th>}
              </tr>
            </thead>
            <tbody>
              {rows.map(row => (
                <tr key={row.label}>
                  <td>{row.label}</td>
                  <td>{display(row.first)}</td>
                  <td>{display(row.second)}</td>
                  {onSelect && <td>{display(row.closing)}</td>}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </>
  );
}

export default function AccountsHome({ data, bridge, today, onNavigate, loading = false }) {
  const [previous, setPrevious] = useState(false);
  const [monthSelection, setMonthSelection] = useState(null);
  const currentYear = fiscalStart(today);
  const year = currentYear - Number(previous);
  const months = monthsFor(year).filter(key => key <= today.slice(0, 7));
  const activeMonths = months.length ? months : monthsFor(year).slice(0, 1);
  const start = activeMonths[0] + '-01';
  const selectedMonth = activeMonths.includes(monthSelection) ? monthSelection : activeMonths.at(-1);

  const records = data?.records || [];
  const heads = data?.heads || [];
  const posted = records.filter(r => !r.date || r.date <= today);
  const expenseHeads = heads.filter(([, type]) => ['Expense', 'Direct expense'].includes(type)).map(([h]) => h);
  const revenueHeads = heads.filter(([, type]) => type === 'Revenue').map(([h]) => h);
  const period = posted.filter(r => activeMonths.includes(r.date?.slice(0, 7)));
  const grouped = activeMonths.map(key => period.filter(r => r.date?.startsWith(key)));
  const income = grouped.map((entries, i) => ({
    label: monthLabel(activeMonths[i]),
    first: -sum(entries, r => movement(r, revenueHeads)),
    second: sum(entries, r => movement(r, expenseHeads))
  }));

  let closing = sum(posted.filter(r => r.date < start), r => movement(r, BANK_ACCOUNTS));
  const flows = grouped.map((entries, i) => {
    const movements = entries.map(r => movement(r, BANK_ACCOUNTS));
    const first = sum(movements, n => Math.max(n, 0));
    const second = sum(movements, n => Math.max(-n, 0));
    closing += first - second;
    return { key: activeMonths[i], label: monthLabel(activeMonths[i]), first, second, closing };
  });
  const selectedFlow = flows.find(row => row.key === selectedMonth) || flows[0];

  const debtorEntries = records.filter(r => r.kind === 'debtorEntry');
  const sheetReceivable = sum(
    debtorEntries,
    r =>
      (Number(r.bankAmount) || 0) +
      (Number(r.cashAmount) || 0) +
      (Number(r.freightAmount) || 0) -
      (Number(r.receivedBank) || 0) -
      (Number(r.receivedCash) || 0) -
      (Number(r.rateDiff) || 0)
  );
  const invoiceReceivable = sum(bridge.invoices || [], inv => inv.outstandingPaise);
  const totalDebtors = invoiceReceivable + Math.max(0, sheetReceivable);
  const overdueInvoices = (bridge.invoices || []).filter(inv => inv.outstandingPaise > 0 && (inv.dueDate || inv.date) < today);
  const overdueAmount = sum(overdueInvoices, inv => inv.outstandingPaise);

  const billsPayable = sum(bridge.bills || [], b => b.outstandingPaise);
  const ledgerPayable = sum(posted, r => -movement(r, ['Accounts Payable']));
  const totalCreditors = Math.max(0, billsPayable + ledgerPayable);

  const pendingByBank = reconciliationSummary(records);
  const balances = BANK_ACCOUNTS.map(bank => ({ bank, balance: sum(posted, r => movement(r, [bank])) }));
  const display = value => (loading ? '—' : formatMoney(value));
  const expenses = expenseHeads
    .map(head => ({ head, value: sum(period, r => movement(r, [head])) }))
    .filter(row => row.value > 0)
    .sort((a, b) => b.value - a.value)
    .slice(0, 5);

  const currentMonth = today.slice(0, 7);
  const monthlyGstDone = records.some(r => r.kind === 'gstFiling' && r.period === currentMonth);

  return (
    <div className="accounts-dashboard" aria-busy={loading}>
      <nav className="accounts-overview-tools" aria-label="Dashboard controls">
        <label className="accounts-period-control">
          Period{' '}
          <select value={previous ? 'previous' : 'current'} onChange={e => setPrevious(e.target.value === 'previous')}>
            <option value="current">
              This Fiscal Year (FY {currentYear}-{String(currentYear + 1).slice(2)})
            </option>
            <option value="previous">
              Previous Fiscal Year (FY {currentYear - 1}-{String(currentYear).slice(2)})
            </option>
          </select>
        </label>
      </nav>

      <div className="accounts-overview-lead">
        <section className="accounts-cash-lead" aria-labelledby="overview-cash-heading">
          <div className="accounts-cash-position">
            <h2 id="overview-cash-heading">Cash position</h2>
            <strong>{display(sum(balances, row => row.balance))}</strong>
            <small>Book balance as of {today}</small>
            <dl>
              {balances.map(({ bank, balance }) => (
                <div key={bank}>
                  <dt>{BANK_LABELS[bank] || bank}</dt>
                  <dd>{display(balance)}</dd>
                </div>
              ))}
            </dl>
          </div>
          <div className="accounts-monthly-flow">
            <h2>Monthly cash flow</h2>
            <ActivityChart loading={loading} rows={flows} labels={['Incoming', 'Outgoing']} selectedMonth={selectedMonth} onSelect={setMonthSelection} />
            {selectedFlow && (
              <div className="accounts-month-summary" aria-live="polite">
                <strong>{selectedFlow.label}</strong>
                <dl>
                  {[
                    ['Incoming', selectedFlow.first],
                    ['Outgoing', selectedFlow.second],
                    ['Closing balance', selectedFlow.closing]
                  ].map(([label, value]) => (
                    <div key={label}>
                      <dt>{label}</dt>
                      <dd>{display(value)}</dd>
                    </div>
                  ))}
                </dl>
              </div>
            )}
          </div>
        </section>

        <Card title="Needs attention">
          <ul className="accounts-attention-list">
            <li>
              <button type="button" onClick={() => onNavigate(31)}>
                <span>
                  Debtors (Receivables)
                  <small>
                    {loading ? '—' : `${overdueInvoices.length} overdue invoices · ${display(overdueAmount)} past due`}
                  </small>
                </span>
                <strong data-alert={totalDebtors > 0}>{display(totalDebtors)}</strong>
                <ArrowUpRight size={15} aria-hidden="true" />
              </button>
            </li>
            <li>
              <button type="button" onClick={() => onNavigate(31, { tab: 'creditors' })}>
                <span>
                  Creditors (Payables)
                  <small>{(bridge.bills || []).filter(b => b.outstandingPaise > 0).length} unpaid vendor bills / POs</small>
                </span>
                <strong data-alert={totalCreditors > 0}>{display(totalCreditors)}</strong>
                <ArrowUpRight size={15} aria-hidden="true" />
              </button>
            </li>
            {pendingByBank.map(({ bank, count }) => (
              <li key={bank}>
                <button type="button" onClick={() => onNavigate(35, { bank })}>
                  <span>
                    Bank reconciliation
                    <small>{BANK_LABELS[bank] || bank}</small>
                  </span>
                  <strong data-alert={count > 0}>{loading ? '—' : `${count.toLocaleString('en-IN')} pending`}</strong>
                  <ArrowUpRight size={15} aria-hidden="true" />
                </button>
              </li>
            ))}
            <li>
              <button type="button" onClick={() => onNavigate(39)}>
                <span>
                  Monthly GST Compliance
                  <small>Regular · Quarterly QRMP filing ({currentMonth})</small>
                </span>
                <strong data-alert={!monthlyGstDone}>{monthlyGstDone ? 'Checked' : 'Review due'}</strong>
                <ArrowUpRight size={15} aria-hidden="true" />
              </button>
            </li>
          </ul>
        </Card>
      </div>

      <div className="accounts-overview-grid">
        <Card title="Income and Expense">
          <div className="accounts-overview-inline">
            <span>
              Total income <strong>{display(sum(income, r => r.first))}</strong>
            </span>
            <span>
              Total expenses <strong>{display(sum(income, r => r.second))}</strong>
            </span>
          </div>
          <ActivityChart loading={loading} rows={income} labels={['Income', 'Expenses']} />
        </Card>

        <Card title="Top Expenses">
          {expenses.length ? (
            <ul className="accounts-overview-list">
              {expenses.map(row => (
                <li key={row.head}>
                  <span>{row.head}</span>
                  <strong>{display(row.value)}</strong>
                </li>
              ))}
            </ul>
          ) : (
            <p>{loading ? '—' : 'No expenses recorded yet for this fiscal year. Import Kotak statement or record entries in Debit / Credit.'}</p>
          )}
        </Card>

        <Card
          title="Active Debtors & Projects"
          action={
            <button type="button" onClick={() => onNavigate(31)}>
              Payment Dashboard <ArrowUpRight size={13} />
            </button>
          }
        >
          {(bridge.invoices || []).length ? (
            <ul className="accounts-overview-list">
              {bridge.invoices.slice(0, 6).map(inv => (
                <li key={inv.id}>
                  <span>
                    {inv.client} · <small>{inv.number}</small>
                  </span>
                  <strong>{display(inv.outstandingPaise)}</strong>
                </li>
              ))}
            </ul>
          ) : (
            <p>No active invoices in this period.</p>
          )}
        </Card>
      </div>
    </div>
  );
}
