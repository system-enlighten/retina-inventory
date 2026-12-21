import React, { useState } from 'react';
import {
  BANK_LABELS,
  formatMoney,
  reconciliationSummary,
  todayIst
} from '../lib/accounting.js';

const WEEKLY_PETTY_DAYS = 7;

export function PettyCashReconciliation({ data, onSaveMutation, onNavigate, readOnly, busy }) {
  const today = todayIst();
  const [notesDraft, setNotesDraft] = useState('');
  const [activeTask, setActiveTask] = useState(null);

  const records = data?.records || [];
  const tasks = (data?.recurringTasks || []).filter(t => t.kind === 'petty');
  const cashBalance = records.reduce(
    (s, r) => s + (r.postings || []).filter(p => p.head === 'Cash').reduce((n, p) => n + (Number(p.debit) || 0) - (Number(p.credit) || 0), 0),
    0
  );

  async function startThisWeek() {
    const id = `petty:${today}`;
    await onSaveMutation({
      type: 'recurringTask',
      taskAction: 'start',
      id,
      kind: 'petty',
      title: 'Weekly Petty Cash Reconciliation',
      from: today,
      to: today,
      due: today
    });
  }

  async function submitTask(action) {
    if (!activeTask) return;
    await onSaveMutation({
      type: 'recurringTask',
      taskAction: action,
      id: activeTask.id,
      notes: notesDraft
    });
    setActiveTask(null);
  }

  return (
    <div className="accounts-tasks-board">
      <section className="accounts-tasks-panel">
        <header className="accounts-tasks-panel-header">
          <h2>Petty Cash Reconciliation · Cash in Hand: {formatMoney(cashBalance)}</h2>
          <div className="accounts-actions" style={{ margin: 0 }}>
            <button type="button" onClick={() => onNavigate(35, { bank: 'Cash' })}>
              Open Cash Book
            </button>
            {!readOnly && (
              <button type="button" className="accounts-overview-primary" disabled={busy} onClick={startThisWeek}>
                + New Cash Count
              </button>
            )}
          </div>
        </header>

        {activeTask && (
          <div className="accounts-form" style={{ margin: 14 }}>
            <h3>{activeTask.title}</h3>
            <label style={{ display: 'grid', gap: 6, margin: '10px 0' }}>
              Physical cash count, differences and missing receipts
              <textarea rows={3} value={notesDraft} onChange={e => setNotesDraft(e.target.value)} placeholder="Counted INR ... matches / difference..." />
            </label>
            <div className="accounts-actions">
              <button type="button" disabled={busy} onClick={() => submitTask('complete')}>
                Complete Reconciliation
              </button>
              <button type="button" disabled={busy} onClick={() => submitTask('saveDraft')}>
                Save Draft
              </button>
              <button type="button" onClick={() => setActiveTask(null)}>
                Cancel
              </button>
            </div>
          </div>
        )}

        <ul className="accounts-period-list">
          {tasks.map(t => (
            <li key={t.id}>
              <div>
                <strong>{t.title}</strong> <span className="accounts-task-status" data-status={t.status}>{t.status}</span>
                <div style={{ fontSize: 12, color: 'var(--studio-muted)' }}>
                  Period: {t.from} · Due {t.due}
                </div>
                {t.notes && <small>{t.notes}</small>}
              </div>
              {!readOnly && t.status !== 'Completed' && (
                <button
                  type="button"
                  onClick={() => {
                    setActiveTask(t);
                    setNotesDraft(t.notes || '');
                  }}
                >
                  Review &amp; Complete
                </button>
              )}
            </li>
          ))}
          {!tasks.length && (
            <li>
              <p>Click “+ New Cash Count” to log this week&apos;s physical petty cash verification.</p>
            </li>
          )}
        </ul>
      </section>

      <section className="accounts-tasks-panel">
        <header className="accounts-tasks-panel-header">
          <h2>Recent Cash Vouchers (Debit / Credit · Cash)</h2>
          <button type="button" onClick={() => onNavigate(33)}>
            Record Cash Voucher
          </button>
        </header>
        <div className="accounts-scroll" style={{ margin: 0 }}>
          <table>
            <thead>
              <tr>
                <th>Date</th>
                <th>Head</th>
                <th>Description</th>
                <th>Amount</th>
              </tr>
            </thead>
            <tbody>
              {records
                .filter(r => r.bank === 'Cash' && r.kind === 'transaction')
                .slice(-10)
                .reverse()
                .map(r => (
                  <tr key={r.id}>
                    <td>{r.date}</td>
                    <td>{r.head}</td>
                    <td>{r.description || r.beneficiary || '—'}</td>
                    <td>{formatMoney(r.amount)}</td>
                  </tr>
                ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}

export function AccountsPerformance({ data, bridge }) {
  const records = data?.records || [];
  const pendingKotak = reconciliationSummary(records)[0]?.count || 0;
  const currentMonth = todayIst().slice(0, 7);
  const gstDone = records.some(r => r.kind === 'gstFiling' && r.period === currentMonth);
  const openReceivables = (bridge.invoices || []).filter(i => i.outstandingPaise > 0).length;
  const openPayables = (bridge.bills || []).filter(b => b.outstandingPaise > 0).length;

  const cards = [
    ['Billing & Receivables', `${openReceivables} open invoices`, 'Follow up via Payment Dashboard Debtors ledger'],
    ['Creditors & Bills', `${openPayables} unpaid bills / POs`, 'Review vendor settlements in Payment Dashboard Creditors'],
    ['Kotak Bank Reconciliation', pendingKotak ? `${pendingKotak} lines pending` : 'Up to date', 'Kotak statement matched weekly (every Monday)'],
    ['Regular GST Monthly Compliance', gstDone ? `Reviewed for ${currentMonth}` : `Review due (${currentMonth})`, 'Monthly GSTR-1/2B/PMT-06 check + Quarterly QRMP filing']
  ];

  return (
    <section className="accounts-overview-card">
      <header>
        <h2>Accounts Operational Performance</h2>
      </header>
      <div className="accounts-overview-body">
        <p>Department KPIs for billing speed, Debtors/Creditors control, weekly Kotak reconciliation, payroll punctuality, and GST compliance.</p>
        <div className="financial-report-metrics">
          {cards.map(([title, stat, detail]) => (
            <div key={title} className="payment-kpi">
              <small>{title}</small>
              <strong>{stat}</strong>
              <span style={{ fontSize: 12, color: 'var(--studio-muted)' }}>{detail}</span>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}

export function AccountsTimeline({ data, user, onSaveMutation, onNavigate, readOnly, busy }) {
  const today = todayIst();
  const logs = data?.attendance || [];
  const email = String(user?.email || '').toLowerCase();
  const log = logs.find(a => a.userEmail === email && a.day === today) || null;
  const fmt = s => new Date(s).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: 'numeric', minute: '2-digit' });

  async function act(dayAction) {
    await onSaveMutation({ type: 'studioDay', dayAction, day: today, userName: user?.name || email });
  }

  return (
    <div>
      <section className="accounts-overview-card" style={{ marginBottom: 16 }}>
        <header>
          <h2>Today · {today}</h2>
          <button type="button" onClick={() => onNavigate(40)}>
            Open Payroll Attendance
          </button>
        </header>
        <div className="accounts-overview-body" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 14 }}>
          <div>
            <strong>{!log?.checkIn ? 'Ready to check in' : log.checkOut ? 'Checked out' : log.breakStart ? 'On break' : 'Checked in'}</strong>
            <div style={{ fontSize: 12, color: 'var(--studio-muted)' }}>
              {log?.checkIn ? `${fmt(log.checkIn)}${log.checkOut ? ' – ' + fmt(log.checkOut) : ''} · IST` : 'Not checked in yet today'}
            </div>
          </div>
          {!readOnly && (
            <div className="accounts-actions" style={{ margin: 0 }}>
              {log?.checkIn && !log.checkOut && (
                <button type="button" disabled={busy} onClick={() => act(log.breakStart ? 'resume' : 'break')}>
                  {log.breakStart ? 'Resume Work' : 'Pause for Break'}
                </button>
              )}
              {log?.checkOut ? (
                <button type="button" disabled={busy} onClick={() => act('reopen')}>
                  Reopen Day
                </button>
              ) : (
                <button type="button" className="accounts-overview-primary" disabled={busy} onClick={() => act(log?.checkIn ? 'out' : 'in')}>
                  {log?.checkIn ? 'Check Out' : 'Check In'}
                </button>
              )}
            </div>
          )}
        </div>
      </section>

      <div className="accounts-scroll">
        <table>
          <thead>
            <tr>
              <th>Date</th>
              <th>Member</th>
              <th>Check In</th>
              <th>Check Out</th>
            </tr>
          </thead>
          <tbody>
            {logs
              .slice()
              .reverse()
              .slice(0, 30)
              .map(a => (
                <tr key={a.id}>
                  <td>{a.day}</td>
                  <td>{a.userName || a.userEmail}</td>
                  <td>{a.checkIn ? fmt(a.checkIn) : '—'}</td>
                  <td>{a.checkOut ? fmt(a.checkOut) : 'Open'}</td>
                </tr>
              ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

const DEFAULT_RECURRING_ITEMS = [
  { id: 'rec-kotak', title: 'Weekly Kotak Mahindra Bank Reconciliation', pageId: 35, desc: 'Upload CSV & match pending bank lines' },
  { id: 'rec-petty', title: 'Weekly Petty Cash Reconciliation', pageId: 34, desc: 'Verify physical cash count vs Cash Book' },
  { id: 'rec-gst-m', title: 'Monthly Regular GST Compliance Check', pageId: 39, desc: 'GSTR-1/IFF, GSTR-2B ITC & PMT-06 check' },
  { id: 'rec-gst-q', title: 'Quarterly QRMP GST Filing (GSTR-1 & 3B)', pageId: 39, desc: 'File quarterly GST returns cleanly' },
  { id: 'rec-pay', title: 'Monthly Payroll & Kotak Disbursement', pageId: 40, desc: 'Prepare payslips & disburse on 1st' },
  { id: 'rec-debt', title: 'Weekly Debtors & Creditors Follow-up', pageId: 31, desc: 'Review overdue customer balances & bills' }
];

export function AccountsTasks({ data, onSaveMutation, onNavigate, readOnly, busy }) {
  const [title, setTitle] = useState('');
  const manualTasks = data?.manualTasks || [];
  const records = data?.records || [];
  const bankSummary = reconciliationSummary(records);

  async function addTask(e) {
    e.preventDefault();
    if (!title.trim()) return;
    await onSaveMutation({ type: 'manualTask', command: 'create', title: title.trim() });
    setTitle('');
  }

  return (
    <div className="accounts-tasks-board">
      <section className="accounts-tasks-panel">
        <header className="accounts-tasks-panel-header">
          <h2>Recurring Accounts Checklists</h2>
        </header>
        <ul className="accounts-period-list">
          {DEFAULT_RECURRING_ITEMS.map(item => (
            <li key={item.id}>
              <div>
                <strong>{item.title}</strong>
                <div style={{ fontSize: 12, color: 'var(--studio-muted)' }}>{item.desc}</div>
              </div>
              <button type="button" onClick={() => onNavigate(item.pageId)}>
                Open
              </button>
            </li>
          ))}
        </ul>
      </section>

      <section className="accounts-tasks-panel">
        <header className="accounts-tasks-panel-header">
          <h2>Other Accounts Tasks &amp; Bank Status</h2>
        </header>
        {!readOnly && (
          <form onSubmit={addTask} className="accounts-toolbar" style={{ padding: '10px 16px', margin: 0, borderBottom: '1px solid var(--studio-rule)' }}>
            <input required placeholder="New Accounts task..." value={title} onChange={e => setTitle(e.target.value)} style={{ flex: 1 }} />
            <button type="submit" className="accounts-overview-primary" disabled={busy}>
              Add Task
            </button>
          </form>
        )}
        <ul className="accounts-period-list">
          {manualTasks.map(t => (
            <li key={t.id}>
              <div>
                <strong>{t.title}</strong> <span className="accounts-task-status" data-status={t.status}>{t.status}</span>
              </div>
              {!readOnly && (
                <div className="accounts-actions" style={{ margin: 0 }}>
                  {t.status !== 'In Progress' && t.status !== 'Completed' && (
                    <button type="button" onClick={() => onSaveMutation({ type: 'manualTask', command: 'start', id: t.id })}>
                      Start
                    </button>
                  )}
                  {t.status === 'In Progress' && (
                    <>
                      <button type="button" onClick={() => onSaveMutation({ type: 'manualTask', command: 'pause', id: t.id })}>
                        Pause
                      </button>
                      <button type="button" onClick={() => onSaveMutation({ type: 'manualTask', command: 'complete', id: t.id })}>
                        Complete
                      </button>
                    </>
                  )}
                </div>
              )}
            </li>
          ))}
          {bankSummary.map(row => (
            <li key={row.bank}>
              <div>
                <strong>{BANK_LABELS[row.bank] || row.bank}</strong>
                <div style={{ fontSize: 12, color: 'var(--studio-muted)' }}>
                  {row.count ? `${row.count} statement lines pending (${row.from} to ${row.to})` : 'All imported lines matched'}
                </div>
              </div>
              <button type="button" onClick={() => onNavigate(35, { bank: row.bank })}>
                Open Reconciliation
              </button>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
