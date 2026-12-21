import React, { useState } from 'react';
import { ArrowUpRight, CalendarDays, ChartNoAxesCombined } from 'lucide-react';
import { fiscalStart, formatMoney, monthLabel, quarterPeriodsForFy, RETINA_COMPANY_NAME, todayIst } from '../lib/accounting.js';

const MONTHLY_CHECKS = [
  { key: 'Monthly GSTR-1 / IFF Review', label: 'Monthly Sales & GSTR-1/IFF Outward Check', dueDay: 13 },
  { key: 'Monthly GSTR-2B ITC Reconciliation', label: 'Monthly Purchase Bills & GSTR-2B ITC Match', dueDay: 14 },
  { key: 'Monthly PMT-06 / Tax Deposit', label: 'Monthly Liability & PMT-06 Challan Check', dueDay: 25 }
];

const QUARTERLY_RETURNS = ['GSTR-1 (Quarterly QRMP)', 'GSTR-3B (Quarterly QRMP)', 'GSTR-9 (Annual Return)'];

export default function GstWorkspace({ data, bridge, onSaveMutation, readOnly, busy }) {
  const today = todayIst();
  const [period, setPeriod] = useState(today.slice(0, 7));
  const [history, setHistory] = useState(false);
  const [draft, setDraft] = useState(null);

  const records = data?.records || [];
  const filings = records.filter(r => r.kind === 'gstFiling').sort((a, b) => String(b.period).localeCompare(a.period));
  const gstin = data?.recurringSettings?.gstin || 'Proprietorship · Regular GST (QRMP)';

  const monthInvoices = (bridge.invoices || []).filter(inv => String(inv.date || '').startsWith(period));
  const monthBills = (bridge.bills || []).filter(b => String(b.date || '').startsWith(period));
  const monthOutput = monthInvoices.reduce((s, inv) => s + (inv.taxPaise || 0), 0);
  const monthTaxable = monthInvoices.reduce((s, inv) => s + (inv.taxablePaise || 0), 0);
  const monthCgst = monthInvoices.reduce((s, inv) => s + (inv.cgstPaise || 0), 0);
  const monthSgst = monthInvoices.reduce((s, inv) => s + (inv.sgstPaise || 0), 0);
  const monthIgst = monthInvoices.reduce((s, inv) => s + (inv.igstPaise || 0), 0);

  const billItc = monthBills.reduce((s, b) => s + (b.taxPaise || 0), 0);
  const voucherItc = records
    .filter(r => r.kind === 'transaction' && r.date?.startsWith(period) && /^Input (CGST|SGST|IGST)$/i.test(r.head || ''))
    .reduce((s, r) => s + (Number(r.amount) || 0), 0);
  const totalItc = billItc + voucherItc;
  const netPayable = Math.max(0, monthOutput - totalItc);
  const carriedCredit = Math.max(0, totalItc - monthOutput);

  const fy = fiscalStart(period + '-01');
  const quarters = quarterPeriodsForFy(fy);
  const activeQuarter = quarters.find(q => q.months.includes(period)) || quarters[0];
  const quarterInvoices = (bridge.invoices || []).filter(inv => activeQuarter.months.some(m => String(inv.date || '').startsWith(m)));
  const quarterOutput = quarterInvoices.reduce((s, inv) => s + (inv.taxPaise || 0), 0);
  const quarterBills = (bridge.bills || []).filter(b => activeQuarter.months.some(m => String(b.date || '').startsWith(m)));
  const quarterItc = quarterBills.reduce((s, b) => s + (b.taxPaise || 0), 0);

  const shownFilings = history ? filings : filings.filter(f => f.period === period || f.period === activeQuarter.id);

  async function saveFiling(e) {
    e.preventDefault();
    await onSaveMutation({ type: 'saveGstFiling', ...draft });
    setDraft(null);
  }

  return (
    <div className="accounts-gst-grid">
      <section className="accounts-overview-card">
        <header>
          <h2>{RETINA_COMPANY_NAME} · Regular GST (QRMP)</h2>
          <label className="accounts-period-control">
            <CalendarDays size={15} />
            <input type="month" aria-label="Compliance Month" value={period} onChange={e => e.target.value && setPeriod(e.target.value)} />
          </label>
        </header>
        <div className="accounts-overview-body">
          <p>
            <strong>Proprietorship Regular GST:</strong> {gstin} · Quarterly Return Filing (QRMP) with <strong>Monthly Compliance Review</strong> so liabilities never pile up.
          </p>

          <h3>Monthly Compliance Tracker · {monthLabel(period)}</h3>
          <div className="accounts-gst-steps">
            {MONTHLY_CHECKS.map(item => {
              const rec = filings.find(f => f.period === period && f.returnType === item.key);
              return (
                <div key={item.key} style={{ borderTopColor: rec ? '#2e7d32' : undefined }}>
                  <strong>{item.key}</strong>
                  <small style={{ display: 'block', margin: '4px 0', color: rec ? '#2e7d32' : '#962f24' }}>
                    {rec ? `✓ Done (${rec.date})` : `Due by ${item.dueDay}th · Pending`}
                  </small>
                  {!readOnly && !rec && (
                    <button
                      type="button"
                      onClick={() =>
                        setDraft({
                          period,
                          returnType: item.key,
                          scope: 'Monthly Compliance',
                          date: today,
                          reference: '',
                          taxPaid: ''
                        })
                      }
                    >
                      Mark Checked
                    </button>
                  )}
                </div>
              );
            })}
          </div>

          <h3>Quarterly Filing Register · {activeQuarter.label}</h3>
          <div className="accounts-gst-steps">
            {QUARTERLY_RETURNS.map(formName => {
              const rec = filings.find(f => f.period === activeQuarter.id && f.returnType === formName);
              return (
                <div key={formName} style={{ borderTopColor: rec ? '#2e7d32' : undefined }}>
                  <strong>{formName}</strong>
                  <small style={{ display: 'block', margin: '4px 0', color: rec ? '#2e7d32' : '#962f24' }}>
                    {rec ? `✓ Filed (${rec.reference})` : 'Quarterly Return'}
                  </small>
                  {!readOnly && !rec && (
                    <button
                      type="button"
                      onClick={() =>
                        setDraft({
                          period: activeQuarter.id,
                          returnType: formName,
                          scope: 'Quarterly Return',
                          date: today,
                          reference: '',
                          taxPaid: ''
                        })
                      }
                    >
                      Record Filing
                    </button>
                  )}
                </div>
              );
            })}
          </div>

          {draft && (
            <form className="accounts-form" onSubmit={saveFiling}>
              <h3>Record GST Compliance / Filing</h3>
              <div className="accounts-fields">
                <label>
                  Period / Quarter <input required value={draft.period} onChange={e => setDraft({ ...draft, period: e.target.value })} />
                </label>
                <label>
                  Compliance / Return <input required value={draft.returnType} onChange={e => setDraft({ ...draft, returnType: e.target.value })} />
                </label>
                <label>
                  Date <input type="date" required value={draft.date} onChange={e => setDraft({ ...draft, date: e.target.value })} />
                </label>
                <label>
                  ARN / Challan Reference <input required value={draft.reference} placeholder="ARN / PMT-06 / Reviewed by" onChange={e => setDraft({ ...draft, reference: e.target.value })} />
                </label>
                <label>
                  Cash Tax Paid (INR, optional) <input type="number" step="0.01" min="0" value={draft.taxPaid} onChange={e => setDraft({ ...draft, taxPaid: e.target.value })} />
                </label>
              </div>
              <div className="accounts-actions">
                <button type="submit" disabled={busy}>
                  Save GST Record
                </button>
                <button type="button" onClick={() => setDraft(null)}>
                  Cancel
                </button>
              </div>
            </form>
          )}

          <div className="accounts-toolbar">
            <button type="button" onClick={() => setHistory(h => !h)}>
              {history ? 'View Current Month & Quarter' : `View All Filing History (${filings.length})`}
            </button>
            {!readOnly && (
              <button
                type="button"
                className="accounts-overview-primary"
                onClick={() => setDraft({ period, returnType: 'Monthly GSTR-1 / IFF Review', scope: 'Monthly Compliance', date: today, reference: '', taxPaid: '' })}
              >
                + Record Filing / Review
              </button>
            )}
          </div>

          <div className="accounts-scroll">
            <table>
              <thead>
                <tr>
                  <th>Period</th>
                  <th>Type</th>
                  <th>Scope</th>
                  <th>Date</th>
                  <th>Reference / ARN</th>
                  <th>Tax Paid</th>
                </tr>
              </thead>
              <tbody>
                {shownFilings.map(f => (
                  <tr key={f.id}>
                    <td>{f.period}</td>
                    <td>{f.returnType}</td>
                    <td>{f.scope || '—'}</td>
                    <td>{f.date}</td>
                    <td>{f.reference}</td>
                    <td>{f.taxPaid ? formatMoney(f.taxPaid) : '—'}</td>
                  </tr>
                ))}
                {!shownFilings.length && (
                  <tr>
                    <td colSpan={6}>No GST compliance checks recorded yet for {monthLabel(period)}.</td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      </section>

      <section className="accounts-overview-card">
        <header>
          <h2>{monthLabel(period)} · GST Liability &amp; ITC</h2>
        </header>
        <div className="accounts-overview-body">
          <p>
            <ChartNoAxesCombined size={16} /> Tax Invoices Issued: <strong>{monthInvoices.length}</strong>
          </p>
          <p>
            Taxable Outward Sales: <strong>{formatMoney(monthTaxable)}</strong>
          </p>
          <div style={{ background: '#fafafa', border: '1px solid var(--studio-rule)', padding: 12, margin: '10px 0' }}>
            <strong>Output GST (Sales): {formatMoney(monthOutput)}</strong>
            <div style={{ fontSize: 12, marginTop: 6 }}>
              <div>CGST: {formatMoney(monthCgst)}</div>
              <div>SGST: {formatMoney(monthSgst)}</div>
              <div>IGST: {formatMoney(monthIgst)}</div>
            </div>
          </div>

          <div style={{ background: '#f0f7f4', border: '1px solid #c8e6c9', padding: 12, margin: '10px 0' }}>
            <strong>Eligible Input Tax Credit (Bills + Vouchers): {formatMoney(totalItc)}</strong>
            <div style={{ fontSize: 12, marginTop: 4 }}>From {monthBills.length} purchase bills &amp; ITC entries</div>
          </div>

          <div style={{ borderTop: '2px solid var(--studio-ink)', paddingTop: 10, marginTop: 10 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 14 }}>
              <span>{carriedCredit > 0 ? 'Net ITC Credit Balance:' : 'Net Monthly GST Payable:'}</span>
              <strong style={{ color: carriedCredit > 0 ? '#2e7d32' : '#962f24' }}>
                {formatMoney(carriedCredit > 0 ? carriedCredit : netPayable)}
              </strong>
            </div>
          </div>

          <hr style={{ border: 0, borderTop: '1px solid var(--studio-rule)', margin: '14px 0' }} />
          <p style={{ fontSize: 12 }}>
            <strong>{activeQuarter.label} Running Total:</strong> Output {formatMoney(quarterOutput)} − ITC {formatMoney(quarterItc)} ={' '}
            <strong>{formatMoney(Math.max(0, quarterOutput - quarterItc))}</strong>
          </p>
          <a href="https://www.gst.gov.in/" target="_blank" rel="noreferrer" style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 13 }}>
            Open GST Portal <ArrowUpRight size={14} />
          </a>
        </div>
      </section>
    </div>
  );
}
