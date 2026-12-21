import React, { useCallback, useEffect, useMemo, useState } from 'react';
import './accounts.css';
import PRODUCT_CHART from './retina-product-chart.json';

const bankChartHeads = new Set(['Retina | Cash', 'Retina | Kotak']);
const ENTRY_HEADS = PRODUCT_CHART.filter(([head]) => !bankChartHeads.has(head));
const reportTypes = {
  Income: 'Revenue', 'Cost of Goods Sold': 'Direct expense',
  'Current Asset': 'Asset', 'Current Liability': 'Liability'
};
const REPORT_HEADS = PRODUCT_CHART.filter(([head]) => !bankChartHeads.has(head))
  .map(([head, type, subhead]) => [head, reportTypes[type] || type, subhead]);
import {
  bridgeRetinaProductionData,
  invoicePaymentBookRecords,
  DEFAULT_ACCOUNTS_HEADS,
  todayIst
} from './lib/accounting.js';
import AccountsHome from './components/AccountsHome.jsx';
import PaymentDashboard from './components/PaymentDashboard.jsx';
import ProjectBilling from './components/ProjectBilling.jsx';
import DebitCreditTransactions from './components/DebitCreditTransactions.jsx';
import BankingWorkspace from './components/BankingWorkspace.jsx';
import ChartOfAccounts from './components/ChartOfAccounts.jsx';
import PartyLedger from './components/PartyLedger.jsx';
import FinancialReports from './components/FinancialReports.jsx';
import GstWorkspace from './components/GstWorkspace.jsx';
import PayrollWorkspace from './components/PayrollWorkspace.jsx';
import {
  AccountsPerformance,
  AccountsTasks,
  AccountsTimeline,
  PettyCashReconciliation
} from './components/PettyCashTasksTimeline.jsx';

const PAGE_META = {
  30: { title: 'Accounts overview', kicker: 'RETINA / ACCOUNTS' },
  31: { title: 'Payment Dashboard', kicker: 'DEBTORS, CREDITORS & COLLECTIONS' },
  32: { title: 'Projects & Clients', kicker: 'BILLING PROFILES & CONTRACTS' },
  33: { title: 'Debit / Credit', kicker: 'VOUCHERS & KOTAK / CASH JOURNAL' },
  34: { title: 'Petty Cash Reconciliation', kicker: 'PHYSICAL CASH VERIFICATION' },
  35: { title: 'Banking', kicker: 'KOTAK MAHINDRA BANK & CASH BOOK' },
  36: { title: 'Chart of Accounts', kicker: 'PROPRIETORSHIP LEDGER HEADS' },
  37: { title: 'Party Ledger', kicker: 'DEBTORS & CREDITORS STATEMENTS' },
  38: { title: 'Financial Reports', kicker: 'P&L, BALANCE SHEET, CASH FLOW & TRIAL BALANCE' },
  39: { title: 'GST Compliance & Filing', kicker: 'PROPRIETORSHIP REGULAR GST · QUARTERLY QRMP + MONTHLY REVIEW' },
  40: { title: 'Payroll', kicker: 'MONTHLY SALARIES, ATTENDANCE & POLICY' },
  41: { title: 'Performance', kicker: 'ACCOUNTS KPIs' },
  42: { title: 'Timeline', kicker: 'ATTENDANCE & DAILY ACTIVITY' },
  43: { title: 'Tasks', kicker: 'RECURRING CHECKLISTS & WORK' }
};

export default function AccountsRoot({ page, productionDb, onNavigatePage }) {
  const [data, setData] = useState(null);
  const [revision, setRevision] = useState(0);
  const [employees, setEmployees] = useState([]);
  const [userEmail, setUserEmail] = useState('');
  const [needsScriptDeploy, setNeedsScriptDeploy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [subContext, setSubContext] = useState({});

  const loadAccounts = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const res = await fetch('/api/inventory', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({ action: 'accountsLoad' })
      });
      const json = await res.json();
      if (!res.ok) throw Error(json.error || 'Unable to load Accounts.');
      setNeedsScriptDeploy(Boolean(json.accountsNeedsScriptDeploy));
      setRevision(json.revision || 0);
      setEmployees(json.employees || []);
      setUserEmail(json.email || '');
      setData(
        json.data || {
          records: [],
          heads: DEFAULT_ACCOUNTS_HEADS,
          recurringTasks: [],
          manualTasks: [],
          attendance: [],
          holidays: [],
          recurringSettings: {}
        }
      );
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadAccounts();
  }, [loadAccounts]);

  const handleNavigate = (targetPage, context = {}) => {
    setSubContext(context);
    onNavigatePage(targetPage);
  };

  const handleMutation = async change => {
    setBusy(true);
    setError('');
    try {
      const request = async (action, payload = {}) => {
        const response = await fetch('/api/inventory', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'same-origin',
          body: JSON.stringify({ action, ...payload })
        });
        return { response, json: await response.json() };
      };
      const save = currentRevision => request('accountsSave', { revision: currentRevision, change });
      let { response, json } = await save(revision);
      if (response.status === 409 && (change.type === 'importHeads' || (change.type === 'saveHead' && !change.remove))) {
        const latest = await request('accountsLoad');
        if (!latest.response.ok) throw Error(latest.json.error || 'Unable to refresh Accounts.');
        const currentData = latest.json.data;
        const currentRevision = latest.json.revision;
        if (!currentData || !Number.isSafeInteger(currentRevision)) throw Error('Unable to refresh the Accounts revision.');
        setData(currentData);
        setRevision(currentRevision);
        if (change.previous) {
          const original = data?.heads?.find(([name]) => name === change.previous);
          const current = currentData.heads?.find(([name]) => name === change.previous);
          if (!original || !current || JSON.stringify(original) !== JSON.stringify(current)) {
            throw Object.assign(Error('This account head changed elsewhere. Reopen the updated head to edit it.'), { code: 'HEAD_CHANGED' });
          }
        }
        ({ response, json } = await save(currentRevision));
      }
      if (!response.ok) throw Error(json.error || 'Failed to save Accounts update.');
      if (json.data) setData(json.data);
      if (Number.isSafeInteger(json.revision)) setRevision(json.revision);
      return json;
    } catch (err) {
      setError(err.message);
      throw err;
    } finally {
      setBusy(false);
    }
  };

  const bridge = useMemo(() => bridgeRetinaProductionData(productionDb, data, employees), [productionDb, data, employees]);
  const invoicePayments = useMemo(
    () => invoicePaymentBookRecords(productionDb?.invoices, data?.records),
    [productionDb?.invoices, data?.records]
  );
  const readOnly = needsScriptDeploy;
  const entryData = data && { ...data, heads: ENTRY_HEADS };
  const productChartData = data && { ...data, heads: PRODUCT_CHART };
  const reportData = data && {
    ...data,
    heads: [...new Map([...REPORT_HEADS, ...(data.heads || [])].map(row => [row[0], row])).values()]
  };
  const today = todayIst();
  const meta = PAGE_META[page] || PAGE_META[30];
  const user = { email: userEmail, name: userEmail };

  return (
    <div className="retina-accounts">
      <div style={{ marginBottom: 14, borderBottom: '1px solid var(--rule)', paddingBottom: 10 }}>
        <div style={{ fontSize: 11, letterSpacing: '0.1em', color: 'var(--muted)', textTransform: 'uppercase' }}>{meta.kicker}</div>
        <h1 className="accounts-page-title">{meta.title}</h1>
      </div>

      {needsScriptDeploy && (
        <div className="accounts-setup-banner" role="status">
          <span>
            <strong>Read-only bridge active:</strong> Deploy updated <code>apps-script/Accounts.gs</code> &amp; <code>Code.gs</code> in Google Apps Script to enable saving Debit/Credit, Kotak CSV imports, GST filings, Payroll &amp; Party Ledger writes.
          </span>
          <button type="button" onClick={loadAccounts}>
            Retry Sync
          </button>
        </div>
      )}

      {error && (
        <div className="accounts-error" role="alert">
          {error}
        </div>
      )}

      {page === 30 && <AccountsHome data={reportData} bridge={bridge} today={today} onNavigate={handleNavigate} loading={loading && !data} />}
      {page === 31 && (
        <PaymentDashboard
          data={data}
          bridge={bridge}
          initialTab={subContext.tab || 'debtors'}
          onSaveMutation={handleMutation}
          onNavigate={handleNavigate}
          readOnly={readOnly}
          busy={busy}
        />
      )}
      {page === 32 && <ProjectBilling bridge={bridge} loading={loading && !data} onSaveMutation={handleMutation} readOnly={readOnly} />}
      {page === 33 && (
        <DebitCreditTransactions
          records={[...(data?.records || []), ...invoicePayments]}
          projects={bridge.projects || []}
          heads={ENTRY_HEADS}
          onSaveMutation={handleMutation}
          readOnly={readOnly}
          busy={busy}
          onReconcile={row => handleNavigate(35, { bank: row.bank, focusTransactionId: row.id })}
        />
      )}
      {page === 34 && <PettyCashReconciliation data={data} onSaveMutation={handleMutation} onNavigate={handleNavigate} readOnly={readOnly} busy={busy} />}
      {page === 35 && (
        <BankingWorkspace
          invoicePayments={invoicePayments}
          data={entryData}
          bridge={bridge}
          initialBank={subContext.bank || null}
          focusTransactionId={subContext.focusTransactionId || null}
          onSaveMutation={handleMutation}
          onNavigate={handleNavigate}
          readOnly={readOnly}
          busy={busy}
        />
      )}
      {page === 36 && <ChartOfAccounts data={productChartData} readOnly />}
      {page === 37 && <PartyLedger data={data} bridge={bridge} onSaveMutation={handleMutation} readOnly={readOnly} busy={busy} />}
      {page === 38 && <FinancialReports data={reportData} bridge={bridge} onSaveMutation={handleMutation} readOnly={readOnly} busy={busy} />}
      {page === 39 && <GstWorkspace data={data} bridge={bridge} onSaveMutation={handleMutation} readOnly={readOnly} busy={busy} />}
      {page === 40 && <PayrollWorkspace data={data} bridge={bridge} onSaveMutation={handleMutation} onNavigate={handleNavigate} readOnly={readOnly} busy={busy} />}
      {page === 41 && <AccountsPerformance data={data} bridge={bridge} />}
      {page === 42 && <AccountsTimeline data={data} user={user} onSaveMutation={handleMutation} onNavigate={handleNavigate} readOnly={readOnly} busy={busy} />}
      {page === 43 && <AccountsTasks data={data} onSaveMutation={handleMutation} onNavigate={handleNavigate} readOnly={readOnly} busy={busy} />}
    </div>
  );
}
