export const RETINA_COMPANY_NAME = 'Retina Lighting Systems';
export const RETINA_GSTIN_PLACEHOLDER = 'Update GSTIN in Settings / GST';
export const BANK_ACCOUNTS = ['Kotak', 'Cash'];
export const BANK_LABELS = {
  Kotak: 'Kotak Mahindra Bank (••4112)',
  Cash: 'Cash in Hand'
};

export const DEFAULT_ACCOUNTS_HEADS = [
  ['Kotak', 'Asset', 'Kotak Mahindra Bank (••4112)'],
  ['Cash', 'Asset', 'Cash in Hand / Petty Cash'],
  ['Accounts Receivable', 'Asset', 'Trade Debtors'],
  ['Inventory & Raw Materials', 'Asset', 'Stock in Hand'],
  ['Input CGST', 'Asset', 'GST Input Credit'],
  ['Input SGST', 'Asset', 'GST Input Credit'],
  ['Input IGST', 'Asset', 'GST Input Credit'],
  ['Employee Advances', 'Asset', 'Staff Advances'],
  ['Security Deposits', 'Asset', 'Deposits'],
  ['Fixed Assets · Machinery & Tools', 'Asset', 'Fixed Assets'],
  ['Accounts Payable', 'Liability', 'Trade Creditors'],
  ['Output CGST', 'Liability', 'GST Output Liability'],
  ['Output SGST', 'Liability', 'GST Output Liability'],
  ['Output IGST', 'Liability', 'GST Output Liability'],
  ['GST Payable (Net)', 'Liability', 'Statutory Dues'],
  ['TDS Payable', 'Liability', 'Statutory Dues'],
  ['Payroll Payable', 'Liability', 'Salaries Payable'],
  ['Advance from Customers', 'Liability', 'Customer Advances'],
  ['Overdraft / Short-Term Borrowings', 'Liability', 'Bank Borrowing'],
  ['Proprietor Capital Account', 'Equity', 'Proprietorship Capital'],
  ['Proprietor Drawings', 'Equity', 'Owner Drawings'],
  ['Opening Balance Equity', 'Equity', 'Opening Balances'],
  ['Luminaire Sales', 'Revenue', 'Product Sales'],
  ['Custom Fabrication & Project Sales', 'Revenue', 'Project Billing'],
  ['Freight & Logistics Recovered', 'Revenue', 'Other Operating Revenue'],
  ['Other Income', 'Revenue', 'Miscellaneous Income'],
  ['LED & Driver Purchases', 'Direct expense', 'Direct Material'],
  ['Housing & Aluminium Extrusions', 'Direct expense', 'Direct Material'],
  ['Optics, PCBs & Components', 'Direct expense', 'Direct Material'],
  ['Outsourced Coating & Machining', 'Direct expense', 'Job Work'],
  ['Freight & Courier Inward', 'Direct expense', 'Direct Freight'],
  ['Salaries & Wages', 'Expense', 'Payroll'],
  ['Workshop & Office Rent', 'Expense', 'Occupancy'],
  ['Electricity & Utilities', 'Expense', 'Utilities'],
  ['Freight, Porter & Local Conveyance', 'Expense', 'Logistics & Travel'],
  ['Travel & Site Visits', 'Expense', 'Travel'],
  ['Marketing & Samples', 'Expense', 'Business Development'],
  ['Software & Cloud Subscriptions', 'Expense', 'IT & Tools'],
  ['Professional & Accounting Fees', 'Expense', 'Legal & Compliance'],
  ['Petty Cash & Pantry Expenses', 'Expense', 'Office Welfare'],
  ['Bank Charges & OD Interest', 'Expense', 'Finance Charges'],
  ['Repairs & Maintenance', 'Expense', 'Workshop Maintenance'],
  ['Home / Personal Drawings via Bank', 'Equity', 'Proprietor Drawings']
];

const inrFormatter = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR' });
export const formatMoney = (paise = 0) => inrFormatter.format((Number(paise) || 0) / 100);
export const todayIst = () => new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Kolkata' });
export const isoDate = date => date.toISOString().slice(0, 10);
export const fiscalStart = date => Number(date.slice(0, 4)) - (date.slice(5, 7) < '04' ? 1 : 0);
export const monthLabel = key => {
  if (!key || !/^\d{4}-\d{2}/.test(key)) return key || '';
  return new Intl.DateTimeFormat('en-IN', { month: 'short', year: '2-digit', timeZone: 'UTC' }).format(new Date(key.slice(0, 7) + '-01'));
};
export const monthsFor = year => Array.from({ length: 12 }, (_, i) => isoDate(new Date(Date.UTC(year, 3 + i, 1))).slice(0, 7));

export function numberWords(n) {
  const num = Math.max(0, Math.floor(Number(n) || 0));
  if (!num) return 'Zero';
  const small = ['Zero', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen'];
  const tens = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];
  const two = x => x < 20 ? small[x] : tens[Math.floor(x / 10)] + (x % 10 ? ' ' + small[x % 10] : '');
  const parts = [];
  const crore = Math.floor(num / 10000000);
  const lakh = Math.floor((num % 10000000) / 100000);
  const thousand = Math.floor((num % 100000) / 1000);
  const hundred = Math.floor((num % 1000) / 100);
  const rest = num % 100;
  if (crore) parts.push(two(crore) + ' Crore');
  if (lakh) parts.push(two(lakh) + ' Lakh');
  if (thousand) parts.push(two(thousand) + ' Thousand');
  if (hundred) parts.push(small[hundred] + ' Hundred');
  if (rest) parts.push(two(rest));
  return parts.join(' ');
}

export const isCashPosting = record => record.entryType !== 'Contra' && /^cash$/i.test(String(record.bank || '').trim());

export function reconciliationIds(records) {
  return new Set(
    (records || [])
      .filter(r => r.kind === 'reconciliation')
      .flatMap(r => (Array.isArray(r.matchIds) ? r.matchIds : r.matchId ? [r.matchId] : []))
  );
}

export function reconciliationCandidates(records, statement, used, split = false) {
  if (!statement) return [];
  const target = Math.round(Number(statement.amount) * 100);
  return records.filter(row => {
    const amount = Math.round(Number(row.amount) * 100);
    return ['transaction', 'receipt'].includes(row.kind) &&
      row.bank === statement.bank && row.direction === statement.direction &&
      !used.has(row.id) && amount > 0 && (split ? amount < target : amount === target);
  }).sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')) ||
    String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
}

export function statementReconciliation(statement, records) {
  return (records || []).find(
    r =>
      r.kind === 'reconciliation' &&
      (r.statementId === statement.id ||
        (r.bank === statement.bank &&
          r.date === statement.date &&
          r.direction === statement.direction &&
          r.amount === statement.amount &&
          String(r.reference || '').toLowerCase() === String(statement.reference || '').toLowerCase()))
  );
}

const statementKey = r => JSON.stringify([r.bank, r.date, r.direction, r.amount, String(r.reference || '').toLowerCase()]);

export function reconciliationIndex(records) {
  const byId = new Map();
  const byKey = new Map();
  for (const r of records || []) {
    if (r.kind !== 'reconciliation') continue;
    if (r.statementId && !byId.has(r.statementId)) byId.set(r.statementId, r);
    const key = statementKey(r);
    if (!byKey.has(key)) byKey.set(key, r);
  }
  return row => byId.get(row.id) || byKey.get(statementKey(row));
}

export function invoicePaymentBookRecords(invoices = [], records = []) {
  const paymentKey = (bank, amount, reference) =>
    JSON.stringify([bank, amount, String(reference || '').trim().toLowerCase()]);
  const posted = new Set(records
    .filter(row => ['transaction', 'receipt', 'reconciliation'].includes(row.kind) && row.reference && row.direction === 'Inflow' && row.entryType !== 'Contra' && row.mode !== 'contra')
    .flatMap(row => (row.postings || [])
      .filter(posting => posting.head === row.bank && posting.debit > 0)
      .map(posting => paymentKey(row.bank, Number(posting.debit), row.reference))));
  return invoices.flatMap(invoice => (invoice.payments || []).flatMap(payment => {
    const amount = payment.cents;
    const reference = String(payment.reference || '').trim();
    const bank = payment.method === 'Cash' ? 'Cash' : payment.method === 'Bank' ? 'Kotak' : '';
    const received = new Date(payment.receivedAt || '');
    if (!bank || !reference || !Number.isSafeInteger(amount) || amount <= 0 || !Number.isFinite(+received)) return [];
    if (posted.has(paymentKey(bank, amount, reference))) return [];
    return [{
      id: JSON.stringify(['invoice-payment', invoice.id, reference]),
      kind: 'invoicePayment',
      invoiceId: invoice.id,
      date: received.toLocaleDateString('sv-SE', { timeZone: 'Asia/Kolkata' }),
      direction: 'Inflow',
      bank,
      amount,
      reference,
      beneficiary: invoice.customerName || invoice.customer || invoice.client || invoice.project || '',
      projectName: invoice.project || invoice.projectName || '',
      head: 'Accounts Receivable',
      description: `Invoice payment · ${invoice.number || invoice.invoiceNumber || invoice.id}`,
      postings: [{ head: bank, debit: amount, credit: 0 }, { head: 'Accounts Receivable', debit: 0, credit: amount }]
    }];
  }));
}

export function bankBookEntries(records, bank) {
  const matched = reconciliationIds((records || []).filter(r => r.kind !== 'reconciliation' || r.bank === bank));
  let balance = 0;
  return (records || [])
    .map((r, index) => ({ ...r, index }))
    .filter(r => (r.postings || []).some(p => p.head === bank && (p.debit || p.credit)))
    .sort((a, b) => String(a.date).localeCompare(String(b.date)) || a.index - b.index)
    .map(r => {
      const net = (r.postings || []).filter(p => p.head === bank).reduce((n, p) => n + (Number(p.debit) || 0) - (Number(p.credit) || 0), 0);
      balance += net;
      return {
        ...r,
        bookAmount: Math.abs(net),
        bookDirection: net >= 0 ? 'Inflow' : 'Outflow',
        runningBalance: balance,
        reconciled: (r.kind === 'reconciliation' && r.bank === bank) || matched.has(r.id),
        status:
          bank === 'Cash' && r.kind !== 'opening'
            ? 'Cash book'
            : r.kind === 'reconciliation' && r.bank === bank
              ? 'Categorized'
              : matched.has(r.id)
                ? 'Matched'
                : r.kind === 'opening'
                  ? 'Opening'
                  : r.kind === 'invoicePayment' ? 'Invoice payment' : 'Manually Added'
      };
    });
}

export function reconciliationSummary(records, through = '9999-12-31') {
  const eligible = (records || []).filter(row => row.date <= through);
  const match = reconciliationIndex(eligible);
  const accounts = new Map([['Kotak', { bank: 'Kotak', latest: '', from: '', to: '', count: 0 }]]);
  for (const row of eligible) {
    if (row.kind !== 'statement' || !row.bank || row.bank === 'Cash' || !row.date) continue;
    if (!accounts.has(row.bank)) accounts.set(row.bank, { bank: row.bank, latest: '', from: '', to: '', count: 0 });
    const range = accounts.get(row.bank);
    if (row.date > range.latest) range.latest = row.date;
    if (match(row)) continue;
    range.count++;
    if (!range.from || row.date < range.from) range.from = row.date;
    if (row.date > range.to) range.to = row.date;
  }
  return [...accounts.values()];
}

const DEBIT_NORMAL_TYPES = new Set(['Asset', 'Direct expense', 'Expense']);
const CREDIT_NORMAL_TYPES = new Set(['Liability', 'Revenue']);

export function trialBalanceSides(row) {
  const value = Number(row?.balance) || 0;
  if (!value) return { debit: 0, credit: 0 };
  const type = String(row?.type || '');
  if (DEBIT_NORMAL_TYPES.has(type)) return { debit: value, credit: 0 };
  if (CREDIT_NORMAL_TYPES.has(type) || (type === 'Equity' && !/drawings?/i.test(String(row?.name || '')))) {
    return { debit: 0, credit: -value };
  }
  return value >= 0 ? { debit: value, credit: 0 } : { debit: 0, credit: -value };
}

export function buildTrialBalance(heads, records, start, end) {
  const accounts = new Map((heads || []).map(([name, type]) => [name, { name, type, opening: 0, movement: 0 }]));
  for (const record of records || []) {
    if (!record.date || record.date > end) continue;
    const bucket = start && record.date < start ? 'opening' : 'movement';
    for (const posting of record.postings || []) {
      if (!posting.head) continue;
      if (!accounts.has(posting.head)) accounts.set(posting.head, { name: posting.head, type: 'Unclassified', opening: 0, movement: 0 });
      accounts.get(posting.head)[bucket] += (Number(posting.debit) || 0) - (Number(posting.credit) || 0);
    }
  }
  const rows = Array.from(accounts.values(), account => ({ ...account, balance: account.opening + account.movement }));
  const totals = rows.reduce(
    (sum, row) => {
      const { debit, credit } = trialBalanceSides(row);
      sum.debit += debit;
      sum.credit += credit;
      return sum;
    },
    { debit: 0, credit: 0 }
  );
  return { rows, ...totals };
}

export function buildTrialLedger(records, head, opening) {
  const entries = (records || [])
    .flatMap(record => {
      const postings = (record.postings || []).filter(posting => posting.head === head);
      if (!postings.length) return [];
      const amounts = postings.reduce(
        (sum, posting) => {
          sum.debit += Number(posting.debit) || 0;
          sum.credit += Number(posting.credit) || 0;
          return sum;
        },
        { debit: 0, credit: 0 }
      );
      return [{ record, ...amounts }];
    })
    .sort((a, b) => String(a.record.date).localeCompare(String(b.record.date)));
  let balance = opening;
  const rows = entries.map(row => {
    balance += row.debit - row.credit;
    return { ...row, balance };
  });
  return { rows, closing: balance };
}

export function journalParty(record, recordsById) {
  const name = row => row?.beneficiary || row?.partyName || row?.client || row?.employee || '';
  const direct = name(record);
  if (direct) return direct;
  const ids = [record.invoiceId, record.proformaId, ...(record.matchIds || []), record.matchId];
  return [
    ...new Set(
      ids
        .filter(Boolean)
        .map(id => {
          const linked = recordsById.get(id);
          return name(linked) || name(recordsById.get(linked?.invoiceId || linked?.proformaId));
        })
        .filter(Boolean)
    )
  ].join(' · ');
}

function partyNameMatchKey(name) {
  return name.toLowerCase()
    .replaceAll('&', ' and ')
    .replaceAll('.', '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .replace(/ (?:pvt|private)(?: (?:ltd|limited))?$/, ' private limited')
    .replace(/ ltd$/, ' limited');
}

export function partyLedger(records, invoices = [], bills = []) {
  const parties = new Map();
  const names = new Map();
  const registerParty = (nameStr, profile = null) => {
    const cleanName = String(nameStr || '').trim().replace(/\s+/g, ' ');
    if (!cleanName) return null;
    const key = cleanName.toLowerCase();
    if (!parties.has(key)) {
      parties.set(key, { name: cleanName, profile: profile || { name: cleanName, aliases: [] }, entries: [], debit: 0, credit: 0 });
    } else if (profile && (!parties.get(key).profile?.id || profile.id)) {
      parties.get(key).profile = profile;
    }
    names.set(key, key);
    for (const alias of profile?.aliases || []) {
      const ak = String(alias || '').trim().replace(/\s+/g, ' ').toLowerCase();
      if (ak) names.set(ak, key);
    }
    return key;
  };

  for (const profile of (records || []).filter(r => r.kind === 'partyProfile')) {
    registerParty(profile.name, profile);
  }
  for (const inv of invoices) registerParty(inv.client);
  for (const bill of bills) registerParty(bill.supplier);
  for (const d of (records || []).filter(r => r.kind === 'debtorEntry')) registerParty(d.partyName);

  const normalizedNames = new Map();
  for (const [name, key] of names) {
    const normalized = partyNameMatchKey(name);
    if (!normalized) continue;
    if (!normalizedNames.has(normalized)) normalizedNames.set(normalized, key);
    else if (normalizedNames.get(normalized) !== key) normalizedNames.set(normalized, null);
  }

  const ledgerBills = [];
  const importedInvoices = new Map();
  for (const bill of bills) {
    const reference = String(bill.importedInvoiceReference || '').trim().toLowerCase();
    const supplier = String(bill.supplier || '').trim().replace(/\s+/g, ' ').toLowerCase();
    if (!reference || !supplier || supplier === 'supplier') {
      ledgerBills.push(bill);
      continue;
    }
    const key = JSON.stringify([names.get(supplier) || supplier, reference]);
    const invoice = importedInvoices.get(key);
    if (invoice) {
      invoice.amountPaise += Number(bill.amountPaise) || 0;
      if (bill.date && (!invoice.date || bill.date < invoice.date)) invoice.date = bill.date;
    } else {
      const firstLine = { ...bill, amountPaise: Number(bill.amountPaise) || 0 };
      importedInvoices.set(key, firstLine);
      ledgerBills.push(firstLine);
    }
  }

  const synthetic = [
    ...invoices.map(inv => ({
      id: inv.id,
      kind: 'invoice',
      documentType: inv.documentType || 'Tax Invoice',
      number: inv.number,
      date: inv.date,
      client: inv.client,
      projectName: inv.projectName,
      description: 'Sales Invoice · ' + (inv.number || ''),
      amount: inv.amountPaise,
      paidPaise: inv.paidPaise || 0,
      postings: [{ head: 'Accounts Receivable', debit: inv.amountPaise, credit: 0 }]
    })),
    ...ledgerBills.map(bill => ({
      id: bill.id,
      kind: 'supplierBill',
      documentType: bill.sourceKind || 'Purchase Bill',
      number: bill.invoice,
      date: bill.date,
      beneficiary: bill.supplier,
      description: bill.description || 'Supplier Bill',
      amount: bill.amountPaise,
      paidPaise: bill.paidPaise || 0,
      postings: [{ head: 'Accounts Payable', debit: 0, credit: bill.amountPaise }]
    })),
    ...(records || []).filter(r => r.kind !== 'partyProfile')
  ].sort((a, b) => String(a.date || '').localeCompare(String(b.date || '')));

  for (const record of synthetic) {
    let name = '';
    let debit = 0;
    let credit = 0;
    if (record.kind === 'invoice' || record.kind === 'receipt') {
      name = record.client || '';
      if (record.kind === 'invoice') debit = Number(record.amount) || 0;
      else credit = Number(record.amount) || 0;
    } else if (record.kind === 'supplierBill') {
      name = record.beneficiary || '';
      credit = Number(record.amount) || 0;
      if (record.paidPaise > 0) debit = 0;
    } else if (record.kind === 'debtorEntry') {
      name = record.partyName || '';
      debit = (Number(record.bankAmount) || 0) + (Number(record.cashAmount) || 0) + (Number(record.freightAmount) || 0);
      credit = (Number(record.receivedBank) || 0) + (Number(record.receivedCash) || 0) + (Number(record.rateDiff) || 0);
    } else if (['transaction', 'reconciliation'].includes(record.kind) && record.entryType !== 'Contra' && record.mode !== 'contra') {
      name = record.beneficiary || '';
      for (const posting of record.postings || []) {
        if (!BANK_ACCOUNTS.includes(posting.head)) continue;
        debit += Number(posting.credit) || 0;
        credit += Number(posting.debit) || 0;
      }
    }
    const cleanName = String(name || '').trim().replace(/\s+/g, ' ');
    if (!cleanName || (!debit && !credit)) continue;
    const normalized = partyNameMatchKey(cleanName);
    const knownParty = names.get(cleanName.toLowerCase()) || normalizedNames.get(normalized);
    // A named, categorized payment can precede the first bill or party profile.
    const key = knownParty || registerParty(cleanName);
    if (normalized && !normalizedNames.has(normalized)) normalizedNames.set(normalized, key);
    const party = parties.get(key);
    party.debit += debit;
    party.credit += credit;
    party.entries.push({ record, debit, credit, balance: party.debit - party.credit });
  }
  return parties;
}

export function bridgeRetinaProductionData(productionDb, accountsData, employeesList = []) {
  const db = productionDb || {};
  const records = accountsData?.records || [];
  const billingProfiles = new Map(records.filter(r => r.kind === 'billingProfile').map(r => [r.projectId, r]));

  const projects = (db.salesProjects || []).map(p => ({
    id: p.id,
    projectNo: p.code || p.id,
    name: p.name || p.id,
    client: p.client || '',
    clientAddress: p.address || '',
    contractNumber: p.contractNumber || '',
    contractAmount: p.contractValue != null ? Math.round(Number(p.contractValue) * 100) : null,
    billing: billingProfiles.get(p.id) || null
  }));

  const receiptsByInvoice = new Map();
  for (const r of records.filter(x => x.kind === 'receipt' && x.invoiceId)) {
    receiptsByInvoice.set(r.invoiceId, (receiptsByInvoice.get(r.invoiceId) || 0) + (Number(r.amount) || 0));
  }

  const invoices = (db.invoices || []).map(inv => {
    const canonical = Number.isSafeInteger(inv.totalCents);
    const subtotalInr = Number(inv.total || inv.subtotal || 0);
    const gstTotalInr = Number(inv.gstTotal || inv.tax || 0);
    const grandTotalInr = Number(inv.grandTotal || (subtotalInr + gstTotalInr) || inv.amount || 0);
    const totalPaise = canonical ? inv.totalCents : Math.round(grandTotalInr * 100);
    const taxablePaise = canonical ? Number(inv.subtotalCents || 0) : Math.round((subtotalInr || grandTotalInr / 1.18) * 100);
    const taxPaise = Math.max(0, totalPaise - taxablePaise);
    const paidFromRetina = canonical ? Number(inv.advanceCents || 0) +
      (inv.payments || []).reduce((sum,row)=>sum+Number(row.cents || 0),0) : Math.round(Number(inv.paidAmount || 0) * 100);
    const paidFromAccounts = receiptsByInvoice.get(inv.id) || 0;
    const paidPaise = canonical ? paidFromRetina :
      Math.min(totalPaise, Math.max(paidFromRetina, paidFromAccounts) + (inv.status === 'Paid' && !paidFromRetina ? totalPaise : 0));
    const intrastate = canonical ? inv.gstMode === 'local' : String(inv.gstType || '').toLowerCase() !== 'igst';
    return {
      id: inv.id,
      number: inv.number || inv.invoiceNumber || inv.id,
      date: String(inv.date || inv.issuedAt || todayIst()).slice(0, 10),
      dueDate: String(inv.dueDate || inv.date || todayIst()).slice(0, 10),
      projectId: inv.projectId || '',
      projectName: inv.project || inv.projectName || '',
      client: inv.customerName || inv.customer || inv.client || 'Walk-in Client',
      gstin: inv.customerGstin || inv.gstin || '',
      state: inv.state || '',
      documentType: 'Tax Invoice',
      status: inv.status || 'Issued',
      taxablePaise,
      taxPaise,
      cgstPaise: intrastate ? Math.round(taxPaise / 2) : 0,
      sgstPaise: intrastate ? taxPaise - Math.round(taxPaise / 2) : 0,
      igstPaise: intrastate ? 0 : taxPaise,
      amountPaise: totalPaise,
      paidPaise,
      outstandingPaise: Math.max(0, totalPaise - paidPaise),
      dispatchStatus: inv.dispatchStatus || ''
    };
  });

  const bills = [];
  for (const gpr of db.generalPurchaseRequests || []) {
    if (!gpr.bill && !gpr.estimatedCost) continue;
    const totalInr = Number(gpr.bill?.amount || gpr.bill?.total || gpr.estimatedCost || 0);
    const totalPaise = Math.round(totalInr * 100);
    if (totalPaise <= 0) continue;
    const taxPaise = Math.round(Number(gpr.bill?.gst || totalInr * (18 / 118)) * 100);
    const settled = /paid|settled|closed/i.test(String(gpr.status || gpr.bill?.paymentStatus || ''));
    bills.push({
      id: 'GPR-' + gpr.id,
      sourceKind: 'General Purchase',
      invoice: gpr.bill?.invoice || gpr.id,
      date: String(gpr.bill?.date || gpr.requestedAt || todayIst()).slice(0, 10),
      dueDate: String(gpr.bill?.dueDate || gpr.neededBy || gpr.requestedAt || todayIst()).slice(0, 10),
      supplier: gpr.bill?.supplier || gpr.vendor || gpr.title || 'General Vendor',
      gstin: gpr.bill?.gstin || '',
      description: gpr.title || gpr.notes || 'General Purchase',
      taxablePaise: Math.max(0, totalPaise - taxPaise),
      taxPaise,
      amountPaise: totalPaise,
      paidPaise: settled ? totalPaise : 0,
      outstandingPaise: settled ? 0 : totalPaise,
      status: gpr.status || 'Pending'
    });
  }
  for (const po of db.purchaseOrders || []) {
    if (!po.lines?.length && !po.total) continue;
    const totalInr = Number(po.total || (po.lines || []).reduce((s, l) => s + Number(l.qty || 0) * Number(l.rate || l.cost || 0), 0));
    const totalPaise = Math.round(totalInr * 100);
    if (totalPaise <= 0) continue;
    const taxPaise = Math.round(totalPaise * 0.18 / 1.18);
    const settled = /paid|settled/i.test(String(po.paymentStatus || ''));
    bills.push({
      id: 'PO-' + po.id,
      sourceKind: 'Purchase Order',
      invoice: po.poNumber || po.invoice || po.id,
      date: String(po.date || po.releasedAt || todayIst()).slice(0, 10),
      dueDate: String(po.dueDate || po.date || todayIst()).slice(0, 10),
      supplier: po.supplier || 'Supplier',
      gstin: po.gstin || '',
      description: 'PO ' + (po.poNumber || po.id),
      taxablePaise: Math.max(0, totalPaise - taxPaise),
      taxPaise,
      amountPaise: totalPaise,
      paidPaise: settled ? totalPaise : 0,
      outstandingPaise: settled ? 0 : totalPaise,
      status: po.status || 'Released'
    });
  }
  for (const pp of db.previousPurchases || []) {
    const qty = Number(pp.qty || 1);
    const unitCost = Number(pp.cost || 0);
    const totalPaise = Math.round(qty * unitCost * 100);
    if (totalPaise <= 0) continue;
    const taxPaise = String(pp.purchaseType || 'Local') === 'Local' ? Math.round(totalPaise * 0.18 / 1.18) : 0;
    bills.push({
      id: 'PREV-' + (pp.id || pp.invoice + '-' + pp.sku),
      sourceKind: 'Purchase Bill',
      invoice: pp.invoice || 'BILL',
      importedInvoiceReference: pp.invoice || '',
      date: String(pp.invoiceDate || pp.received || todayIst()).slice(0, 10),
      dueDate: String(pp.invoiceDate || pp.received || todayIst()).slice(0, 10),
      supplier: pp.supplier || 'Supplier',
      gstin: '',
      description: pp.description || pp.sku || 'Component Purchase',
      taxablePaise: Math.max(0, totalPaise - taxPaise),
      taxPaise,
      amountPaise: totalPaise,
      paidPaise: totalPaise,
      outstandingPaise: 0,
      status: 'Recorded'
    });
  }

  return {
    projects,
    invoices,
    bills,
    estimates: db.estimates || [],
    readyDispatches: db.readyDispatches || [],
    employees: employeesList.length ? employeesList : []
  };
}

export function weeklyAccountsReport(records, from, to, invoices = []) {
  const through = (records || []).filter(row => row.date && row.date <= to);
  const cashHeads = new Set(BANK_ACCOUNTS);
  let incoming = 0;
  let spent = 0;
  for (const row of through) {
    if (row.date < from || row.kind === 'opening' || row.entryType === 'Contra') continue;
    const movement = (row.postings || []).reduce(
      (total, posting) => (cashHeads.has(posting.head) ? total + (Number(posting.debit) || 0) - (Number(posting.credit) || 0) : total),
      0
    );
    if (movement > 0) incoming += movement;
    if (movement < 0) spent -= movement;
  }
  const receivables = (invoices || [])
    .filter(inv => inv.outstandingPaise > 0)
    .map(inv => ({
      id: inv.id,
      client: inv.client,
      number: inv.number,
      project: inv.projectName,
      due: inv.dueDate || inv.date,
      balance: inv.outstandingPaise
    }))
    .sort((a, b) => a.due.localeCompare(b.due));
  return { from, to, incoming, spent, receivables, reconciliation: reconciliationSummary(through, to) };
}

export function accountsReportText(report) {
  const { from, to, incoming, spent, receivables, reconciliation, supplierBills = [], notes = '' } = report;
  const balance = receivables.reduce((s, r) => s + r.balance, 0);
  return [
    `Weekly accounts report · ${from} to ${to}`,
    `Money received: ${formatMoney(incoming)}`,
    `Money spent: ${formatMoney(spent)}`,
    `Outstanding client invoices: ${formatMoney(balance)}`,
    ...receivables.map(r => `${[r.number, r.client, r.project].filter(Boolean).join(' · ')} · ${formatMoney(r.balance)} · Due ${r.due}`),
    '',
    'Pending supplier bills',
    ...(supplierBills.length ? supplierBills.map(b => `${b.reference} · ${formatMoney(b.balance)}`) : ['None reported by Accounts.']),
    '',
    'Statement reconciliation',
    ...reconciliation.map(r => `${BANK_LABELS[r.bank] || r.bank} · ${r.count ? `${r.count} pending (${r.from} to ${r.to})` : 'All imported lines matched'} · Imported through ${r.latest || 'none'}`),
    ...(notes ? ['', 'Accountant notes', notes] : [])
  ].join('\n');
}

export function quarterPeriodsForFy(fyStart) {
  return [
    { id: `Q1-${fyStart}`, label: `Q1 (Apr–Jun ${fyStart})`, months: [`${fyStart}-04`, `${fyStart}-05`, `${fyStart}-06`], gstr1Due: `${fyStart}-07-13`, gstr3bDue: `${fyStart}-07-22` },
    { id: `Q2-${fyStart}`, label: `Q2 (Jul–Sep ${fyStart})`, months: [`${fyStart}-07`, `${fyStart}-08`, `${fyStart}-09`], gstr1Due: `${fyStart}-10-13`, gstr3bDue: `${fyStart}-10-22` },
    { id: `Q3-${fyStart}`, label: `Q3 (Oct–Dec ${fyStart})`, months: [`${fyStart}-10`, `${fyStart}-11`, `${fyStart}-12`], gstr1Due: `${fyStart + 1}-01-13`, gstr3bDue: `${fyStart + 1}-01-22` },
    { id: `Q4-${fyStart}`, label: `Q4 (Jan–Mar ${fyStart + 1})`, months: [`${fyStart + 1}-01`, `${fyStart + 1}-02`, `${fyStart + 1}-03`], gstr1Due: `${fyStart + 1}-04-13`, gstr3bDue: `${fyStart + 1}-04-22` }
  ];
}
