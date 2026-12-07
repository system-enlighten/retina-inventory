import React, { useState } from 'react';
import { Printer } from 'lucide-react';
import { formatMoney, monthLabel, numberWords, RETINA_COMPANY_NAME, todayIst } from '../lib/accounting.js';

export default function PayrollWorkspace({ data, bridge, onSaveMutation, onNavigate, readOnly, busy }) {
  const [subTab, setSubTab] = useState('payroll');
  const [payMonth, setPayMonth] = useState(() => todayIst().slice(0, 7));
  const [query, setQuery] = useState('');
  const [draft, setDraft] = useState(null);
  const [selectedRun, setSelectedRun] = useState(null);
  const [holidayDraft, setHolidayDraft] = useState(null);

  const records = data?.records || [];
  const employees = bridge.employees || [];
  const payrollRuns = records.filter(r => r.kind === 'payroll' && r.date?.startsWith(payMonth));
  const allRuns = records.filter(r => r.kind === 'payroll').slice().reverse();
  const holidays = data?.holidays || [];
  const attendanceLogs = data?.attendance || [];

  const q = query.trim().toLowerCase();
  const visibleStaff = employees.filter(e => [e.name, e.department, e.role].join(' ').toLowerCase().includes(q));

  function openPrepare(emp) {
    const last = records.filter(r => r.kind === 'payroll' && r.employeeId === emp.id).pop();
    setDraft({
      employeeId: emp.id,
      employee: emp.name,
      date: `${payMonth}-01`,
      method: 'Working days',
      working: 26,
      present: 26,
      leave: 0,
      hours: 0,
      multiplier: 1,
      gross: last ? (last.gross / 100).toFixed(2) : '',
      allowances: '0',
      deductions: '0',
      advance: '0'
    });
  }

  async function savePayroll(e) {
    e.preventDefault();
    const res = await onSaveMutation({ type: 'savePayroll', ...draft });
    setDraft(null);
    if (res?.result) setSelectedRun(res.result);
  }

  async function disburseViaKotak(run) {
    await onSaveMutation({
      type: 'saveTransaction',
      row: {
        id: crypto.randomUUID(),
        date: todayIst(),
        entryType: 'Payment',
        direction: 'Outflow',
        bank: 'Kotak',
        paymentMode: 'NEFT/RTGS/IMPS',
        head: 'Payroll Payable',
        beneficiary: run.employee,
        amount: (run.amount / 100).toFixed(2),
        reference: `SALARY-${run.date.slice(0, 7)}-${run.employee.split(' ')[0].toUpperCase()}`,
        description: `Salary disbursement for ${run.employee} (${run.date.slice(0, 7)})`
      }
    });
    onNavigate(33);
  }

  async function saveHoliday(e) {
    e.preventDefault();
    await onSaveMutation({
      type: 'saveAttendanceEntry',
      entryKind: 'holiday',
      date: holidayDraft.date,
      details: holidayDraft.name
    });
    setHolidayDraft(null);
  }

  return (
    <div>
      <nav className="accounts-banking-tabs" aria-label="Payroll sections">
        {[
          ['payroll', 'Payroll'],
          ['attendance', 'Attendance'],
          ['salary-policy', 'Salary Policy']
        ].map(([id, label]) => (
          <button key={id} type="button" aria-pressed={subTab === id} onClick={() => setSubTab(id)}>
            {label}
          </button>
        ))}
      </nav>

      {subTab === 'payroll' && (
        <>
          <div className="accounts-toolbar">
            <label>
              Payroll month <input type="month" value={payMonth} onChange={e => setPayMonth(e.target.value)} />
            </label>
            <label>
              Find employee <input type="search" placeholder="Name or department" value={query} onChange={e => setQuery(e.target.value)} />
            </label>
          </div>

          {draft && (
            <form className="accounts-form" onSubmit={savePayroll}>
              <h3>Prepare Payroll · {draft.employee}</h3>
              <div className="accounts-fields">
                <label>
                  Payroll Date <input type="date" required value={draft.date} onChange={e => setDraft({ ...draft, date: e.target.value })} />
                </label>
                <label>
                  Daily Wage Basis
                  <select value={draft.method} onChange={e => setDraft({ ...draft, method: e.target.value })}>
                    <option>Working days</option>
                    <option>Calendar days</option>
                  </select>
                </label>
                <label>
                  Monthly Gross (INR) <input type="number" step="0.01" min="0.01" required value={draft.gross} onChange={e => setDraft({ ...draft, gross: e.target.value })} />
                </label>
                <label>
                  Working Days <input type="number" min="1" value={draft.working} onChange={e => setDraft({ ...draft, working: e.target.value })} />
                </label>
                <label>
                  Present Days <input type="number" step="0.5" min="0" value={draft.present} onChange={e => setDraft({ ...draft, present: e.target.value })} />
                </label>
                <label>
                  Paid Leave <input type="number" step="0.5" min="0" value={draft.leave} onChange={e => setDraft({ ...draft, leave: e.target.value })} />
                </label>
                <label>
                  Overtime Hours <input type="number" step="0.25" min="0" value={draft.hours} onChange={e => setDraft({ ...draft, hours: e.target.value })} />
                </label>
                <label>
                  Allowances (INR) <input type="number" step="0.01" min="0" value={draft.allowances} onChange={e => setDraft({ ...draft, allowances: e.target.value })} />
                </label>
                <label>
                  Deductions (INR) <input type="number" step="0.01" min="0" value={draft.deductions} onChange={e => setDraft({ ...draft, deductions: e.target.value })} />
                </label>
                <label>
                  Advance Recovery (INR) <input type="number" step="0.01" min="0" value={draft.advance} onChange={e => setDraft({ ...draft, advance: e.target.value })} />
                </label>
              </div>
              <div className="accounts-actions">
                <button type="submit" disabled={busy}>
                  Post Payroll Run
                </button>
                <button type="button" onClick={() => setDraft(null)}>
                  Cancel
                </button>
              </div>
            </form>
          )}

          <div className="accounts-scroll">
            <table>
              <thead>
                <tr>
                  <th>Employee</th>
                  <th>Department</th>
                  <th>Role</th>
                  <th>Status</th>
                  <th>Net Pay</th>
                  <th>Action</th>
                </tr>
              </thead>
              <tbody>
                {visibleStaff.map(emp => {
                  const run = payrollRuns.find(r => r.employeeId === emp.id || r.employee === emp.name);
                  const disbursed =
                    run &&
                    records.some(
                      r =>
                        r.kind === 'transaction' &&
                        r.head === 'Payroll Payable' &&
                        r.date?.startsWith(payMonth) &&
                        (r.beneficiary === run.employee || Math.abs((Number(r.amount) || 0) - run.amount) <= 100)
                    );
                  return (
                    <tr key={emp.id}>
                      <td>
                        <strong>{emp.name}</strong>
                      </td>
                      <td>{emp.department}</td>
                      <td>{emp.role}</td>
                      <td>
                        {run ? (
                          <span style={{ color: disbursed ? '#2e7d32' : '#b86a36', fontWeight: 600 }}>
                            {disbursed ? '✓ Disbursed' : 'Posted (Payable)'}
                          </span>
                        ) : (
                          'To prepare'
                        )}
                      </td>
                      <td>{run ? formatMoney(run.amount) : '—'}</td>
                      <td>
                        {run ? (
                          <div className="accounts-actions" style={{ margin: 0 }}>
                            <button type="button" onClick={() => setSelectedRun(run)}>
                              Payslip
                            </button>
                            {!disbursed && !readOnly && (
                              <button type="button" disabled={busy} onClick={() => disburseViaKotak(run)}>
                                Disburse via Kotak
                              </button>
                            )}
                          </div>
                        ) : (
                          !readOnly && (
                            <button type="button" onClick={() => openPrepare(emp)}>
                              Prepare payroll
                            </button>
                          )
                        )}
                      </td>
                    </tr>
                  );
                })}
                {!visibleStaff.length && (
                  <tr>
                    <td colSpan={6}>No active employees found in Users directory.</td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>

          {selectedRun && (
            <section className="accounts-preview">
              <div className="accounts-actions">
                <button type="button" onClick={() => window.print()}>
                  <Printer size={14} /> Print / Save PDF
                </button>
                <button type="button" onClick={() => setSelectedRun(null)}>
                  Close Payslip
                </button>
              </div>
              <article style={{ background: '#fff', padding: 20, border: '1px solid var(--studio-rule)', maxWidth: 660, margin: 'auto' }}>
                <div style={{ textAlign: 'center', borderBottom: '2px solid #222', paddingBottom: 10, marginBottom: 14 }}>
                  <h2 style={{ margin: 0 }}>{RETINA_COMPANY_NAME}</h2>
                  <p style={{ margin: '4px 0', fontSize: 12 }}>PAYSLIP FOR {monthLabel(selectedRun.date.slice(0, 7)).toUpperCase()}</p>
                </div>
                <p>
                  <strong>Employee:</strong> {selectedRun.employee} · Working {selectedRun.working} days · Present {selectedRun.present} · Leave {selectedRun.leave}
                </p>
                <table>
                  <thead>
                    <tr>
                      <th>Pay Component</th>
                      <th style={{ textAlign: 'right' }}>Amount (INR)</th>
                    </tr>
                  </thead>
                  <tbody>
                    <tr>
                      <td>Basic &amp; Earned Pay</td>
                      <td style={{ textAlign: 'right' }}>{formatMoney(selectedRun.earned)}</td>
                    </tr>
                    <tr>
                      <td>Allowances</td>
                      <td style={{ textAlign: 'right' }}>{selectedRun.allowances ? formatMoney(selectedRun.allowances) : '—'}</td>
                    </tr>
                    <tr>
                      <td>Overtime</td>
                      <td style={{ textAlign: 'right' }}>{selectedRun.overtime ? formatMoney(selectedRun.overtime) : '—'}</td>
                    </tr>
                    <tr>
                      <td>Deductions &amp; Advance Recovery</td>
                      <td style={{ textAlign: 'right' }}>{formatMoney((selectedRun.deductions || 0) + (selectedRun.advance || 0))}</td>
                    </tr>
                    <tr data-status="report-total">
                      <td>Net Salary Payable</td>
                      <td style={{ textAlign: 'right' }}>{formatMoney(selectedRun.amount)}</td>
                    </tr>
                  </tbody>
                </table>
                <p style={{ marginTop: 14, fontSize: 12 }}>
                  In words: <strong>{numberWords(Math.floor(selectedRun.amount / 100))} Rupees Only</strong>
                </p>
              </article>
            </section>
          )}

          <h2>Payroll History</h2>
          <div className="accounts-scroll">
            <table>
              <thead>
                <tr>
                  <th>Employee</th>
                  <th>Month</th>
                  <th>Earned</th>
                  <th>Overtime</th>
                  <th>Deductions</th>
                  <th>Net Pay</th>
                  <th>Action</th>
                </tr>
              </thead>
              <tbody>
                {allRuns.map(r => (
                  <tr key={r.id}>
                    <td>{r.employee}</td>
                    <td>{r.date.slice(0, 7)}</td>
                    <td>{formatMoney(r.earned)}</td>
                    <td>{formatMoney(r.overtime)}</td>
                    <td>{formatMoney((r.deductions || 0) + (r.advance || 0))}</td>
                    <td>{formatMoney(r.amount)}</td>
                    <td>
                      <button type="button" onClick={() => setSelectedRun(r)}>
                        Payslip
                      </button>
                    </td>
                  </tr>
                ))}
                {!allRuns.length && (
                  <tr>
                    <td colSpan={7}>No payroll history yet.</td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </>
      )}

      {subTab === 'attendance' && (
        <section>
          <div className="accounts-toolbar">
            {!readOnly && (
              <button type="button" onClick={() => setHolidayDraft({ date: todayIst(), name: '' })}>
                + Add Holiday Date
              </button>
            )}
          </div>
          {holidayDraft && (
            <form className="accounts-form" onSubmit={saveHoliday}>
              <div className="accounts-fields">
                <label>
                  Date <input type="date" required value={holidayDraft.date} onChange={e => setHolidayDraft({ ...holidayDraft, date: e.target.value })} />
                </label>
                <label>
                  Holiday Name <input required value={holidayDraft.name} onChange={e => setHolidayDraft({ ...holidayDraft, name: e.target.value })} />
                </label>
              </div>
              <div className="accounts-actions">
                <button type="submit" disabled={busy}>
                  Save Holiday
                </button>
                <button type="button" onClick={() => setHolidayDraft(null)}>
                  Cancel
                </button>
              </div>
            </form>
          )}
          <h3>Accounts Attendance Log &amp; Holidays</h3>
          <div className="accounts-scroll">
            <table>
              <thead>
                <tr>
                  <th>Date</th>
                  <th>User / Holiday</th>
                  <th>Check In</th>
                  <th>Check Out</th>
                </tr>
              </thead>
              <tbody>
                {holidays.map(h => (
                  <tr key={h.id}>
                    <td>{h.date}</td>
                    <td>Holiday · {h.name}</td>
                    <td>—</td>
                    <td>—</td>
                  </tr>
                ))}
                {attendanceLogs.map(a => (
                  <tr key={a.id}>
                    <td>{a.day}</td>
                    <td>{a.userName || a.userEmail}</td>
                    <td>{a.checkIn ? new Date(a.checkIn).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata' }) : '—'}</td>
                    <td>{a.checkOut ? new Date(a.checkOut).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata' }) : 'Open'}</td>
                  </tr>
                ))}
                {!holidays.length && !attendanceLogs.length && (
                  <tr>
                    <td colSpan={4}>No holidays or Accounts attendance records yet.</td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {subTab === 'salary-policy' && (
        <article className="accounts-form">
          <h2>Retina Salary &amp; Payroll Policy</h2>
          <ol style={{ lineHeight: 1.7 }}>
            <li>Standard monthly salaries are calculated based on Working Days or Calendar Days depending on department role.</li>
            <li>Payroll is prepared on or before the 1st of each month and disbursed via Kotak Mahindra Bank (••4112).</li>
            <li>Approved Staff Advances recorded under Employee Advances can be recovered cleanly inside monthly payroll runs.</li>
            <li>Overtime hours are calculated on hourly gross equivalent when approved by the workshop / studio lead.</li>
          </ol>
        </article>
      )}
    </div>
  );
}
