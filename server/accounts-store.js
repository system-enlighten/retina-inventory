import crypto from 'node:crypto';

export function defaultAccountsHeads() {
  return [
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
}

export function normalizeAccountsData(raw) {
  const data = raw && typeof raw === 'object' ? { ...raw } : {};
  if (!Array.isArray(data.records)) data.records = [];
  if (!Array.isArray(data.heads) || !data.heads.length) data.heads = defaultAccountsHeads();
  if (!Array.isArray(data.recurringTasks)) data.recurringTasks = [];
  if (!data.recurringSettings || typeof data.recurringSettings !== 'object') {
    data.recurringSettings = { ownerId: '', managers: [], gstFrequency: 'quarterly', gstCompliance: 'monthly', gstin: '', gst: [] };
  }
  if (!Array.isArray(data.manualTasks)) data.manualTasks = [];
  if (!Array.isArray(data.attendance)) data.attendance = [];
  if (!Array.isArray(data.holidays)) data.holidays = [];
  if (!Array.isArray(data.machinePunches)) data.machinePunches = [];
  if (!Array.isArray(data.attendanceEntries)) data.attendanceEntries = [];
  return data;
}

const clean = (v, len = 250) => String(v == null ? '' : v).trim().slice(0, len);
const toPaise = v => {
  const n = Math.round(Number(v || 0) * 100);
  return Number.isFinite(n) ? n : 0;
};
const buildPostings = row => {
  const amt = Number(row.amount) || 0;
  if (!amt) return [];
  if (row.entryType === 'Contra') {
    return [
      { head: row.toAccount || 'Cash', debit: amt, credit: 0 },
      { head: row.fromAccount || 'Kotak', debit: 0, credit: amt }
    ];
  }
  const bankHead = row.bank || 'Kotak';
  const ledgerHead = row.head || 'Uncategorised';
  return row.direction === 'Inflow'
    ? [{ head: bankHead, debit: amt, credit: 0 }, { head: ledgerHead, debit: 0, credit: amt }]
    : [{ head: ledgerHead, debit: amt, credit: 0 }, { head: bankHead, debit: 0, credit: amt }];
};

export function applyAccountsMutation(rawData, change = {}, email = '') {
  const data = normalizeAccountsData(structuredClone(rawData || {}));
  const type = String(change.type || '').trim();
  const nowIso = new Date().toISOString();
  const todayIst = new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Kolkata' });
  let out = {};

  if (type === 'editCategorizedTransaction') {
    const record = data.records.find(row => row.id === change.id && row.kind === 'reconciliation' && row.postings?.length);
    if (!record) throw Error('Categorized transaction not found.');
    record.beneficiary = clean(change.beneficiary, 140);
    record.projectId = clean(change.projectId, 80);
    record.projectName = clean(change.projectName, 160);
    record.description = clean(change.description, 400);
    if (record.mode === 'manual' || record.mode === 'split') {
      var head = clean(change.head, 120);
      if (!head || head === record.bank || head === 'Cash' || head === 'Kotak') throw Error('Select a ledger head.');
      record.postings.forEach(function(posting) {
        if (posting.head === record.head && posting.head !== record.bank) posting.head = head;
      });
      record.head = head;
    }
    out = record;
  } else if (type === 'importTransactions' || type === 'saveTransaction' || type === 'editTransaction') {
    const rowsInput = type === 'importTransactions' ? change.rows || [] : [change.row || change];
    if (!Array.isArray(rowsInput) || !rowsInput.length || rowsInput.length > 500) {
      throw Error('Submit between 1 and 500 transactions.');
    }
    const existingKeys = new Set(
      data.records
        .filter(r => r.kind === 'transaction')
        .map(r => [r.date, r.bank || '', r.direction || '', r.amount, clean(r.reference, 80), clean(r.description, 120)].join('|'))
    );
    let imported = 0;
    let duplicates = 0;
    let matched = 0;
    let savedRecord = null;
    for (const raw of rowsInput) {
      const id = clean(raw.id, 80) || crypto.randomUUID();
      const amt = toPaise(raw.amount);
      if (amt <= 0) throw Error('Transaction amount must be positive.');
      const date = clean(raw.date, 10);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw Error('Invalid transaction date: ' + date);
      const entryType = raw.entryType === 'Contra' ? 'Contra' : 'Payment';
      if (entryType === 'Contra' && (['Kotak', 'Cash'].indexOf(raw.fromAccount) < 0 ||
          ['Kotak', 'Cash'].indexOf(raw.toAccount) < 0 || raw.fromAccount === raw.toAccount)) {
        throw Error('Choose different From and To accounts (Kotak and Cash).');
      }
      const bank = entryType === 'Contra' ? clean(raw.fromAccount, 40) || 'Kotak' : clean(raw.bank, 40) || 'Kotak';
      const direction = entryType === 'Contra' ? 'Outflow' : raw.direction === 'Inflow' ? 'Inflow' : 'Outflow';
      const rec = {
        id,
        kind: 'transaction',
        company: 'Retina',
        entryType,
        fromAccount: entryType === 'Contra' ? clean(raw.fromAccount, 40) : '',
        toAccount: entryType === 'Contra' ? clean(raw.toAccount, 40) : '',
        direction,
        date,
        valueDate: clean(raw.valueDate, 10) || date,
        amount: amt,
        bank,
        paymentMode: clean(raw.paymentMode, 40) || (bank === 'Cash' ? 'Cash' : 'UPI'),
        head: entryType === 'Contra' ? 'Contra' : clean(raw.head, 120),
        projectId: clean(raw.projectId, 80),
        projectName: clean(raw.projectName, 140),
        beneficiary: entryType === 'Contra' ? '' : clean(raw.beneficiary, 140),
        billNumber: clean(raw.billNumber, 80),
        reference: clean(raw.reference, 120),
        description: clean(raw.description, 500),
        classification: clean(raw.classification, 60),
        paymentType: clean(raw.paymentType, 40),
        employeeId: clean(raw.employeeId, 80),
        attachmentUrl: clean(raw.attachmentUrl, 500),
        createdAt: nowIso,
        createdBy: email
      };
      rec.postings = buildPostings(rec);
      rec.deleteFingerprint = [rec.date, rec.bank, rec.entryType, rec.direction, rec.amount, rec.head, clean(rec.reference, 80)].join('|');

      if (type === 'editTransaction') {
        const idx = data.records.findIndex(r => r.id === rec.id);
        if (idx < 0) throw Error('Transaction not found.');
        data.records[idx] = rec;
        savedRecord = rec;
        imported++;
        continue;
      }
      const dupKey = [rec.date, rec.bank || '', rec.direction || '', rec.amount, clean(rec.reference, 80), clean(rec.description, 120)].join('|');
      if (type === 'importTransactions' && existingKeys.has(dupKey)) {
        duplicates++;
        continue;
      }
      existingKeys.add(dupKey);
      const prevIdx = data.records.findIndex(r => r.id === rec.id);
      if (prevIdx >= 0) data.records[prevIdx] = rec;
      else data.records.push(rec);
      savedRecord = rec;
      imported++;

      if (change.autoMatch && rec.entryType !== 'Contra') {
        const unmatchedStmt = data.records.filter(
          s =>
            s.kind === 'statement' &&
            s.bank === rec.bank &&
            s.date === rec.date &&
            s.direction === rec.direction &&
            s.amount === rec.amount &&
            !data.records.some(rc => rc.kind === 'reconciliation' && rc.statementId === s.id)
        );
        if (unmatchedStmt.length === 1) {
          data.records.push({
            id: unmatchedStmt[0].id + '-REC',
            kind: 'reconciliation',
            statementId: unmatchedStmt[0].id,
            bank: rec.bank,
            date: unmatchedStmt[0].date,
            direction: unmatchedStmt[0].direction,
            amount: unmatchedStmt[0].amount,
            reference: unmatchedStmt[0].reference,
            description: unmatchedStmt[0].description,
            mode: 'match',
            matchIds: [rec.id],
            postings: [],
            createdAt: nowIso,
            createdBy: email
          });
          matched++;
        }
      }
    }
    out = { imported, duplicates, matched, unmatched: Math.max(0, imported - matched), record: savedRecord };
  } else if (type === 'deleteTransaction') {
    const idSet = new Set((change.transactions || []).map(t => t.id));
    if (!idSet.size) throw Error('No transactions selected.');
    const before = data.records.length;
    let unmatchedCount = 0;
    data.records = data.records.filter(r => {
      if (idSet.has(r.id)) return false;
      if (r.kind === 'reconciliation' && Array.isArray(r.matchIds) && r.matchIds.some(mid => idSet.has(mid))) {
        unmatchedCount++;
        return false;
      }
      return true;
    });
    out = { count: before - data.records.length, unmatched: unmatchedCount };
  } else if (type === 'importStatements') {
    const stRows = change.rows || [];
    if (!Array.isArray(stRows) || !stRows.length || stRows.length > 1000) throw Error('Provide between 1 and 1,000 statement rows.');
    const existingSt = new Set(
      data.records
        .filter(r => r.kind === 'statement')
        .map(r => [r.bank, r.date, r.direction, r.amount, clean(r.reference, 100).toLowerCase(), clean(r.description, 140).toLowerCase()].join('|'))
    );
    let stImported = 0;
    let stDup = 0;
    let stMatched = 0;
    for (const raw of stRows) {
      const amt = toPaise(raw.amount);
      if (amt <= 0) continue;
      const date = clean(raw.date, 10);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) continue;
      const st = {
        id: clean(raw.id, 80) || crypto.randomUUID(),
        kind: 'statement',
        bank: clean(raw.bank, 40) || 'Kotak',
        date,
        valueDate: clean(raw.valueDate, 10) || date,
        direction: raw.direction === 'Inflow' ? 'Inflow' : 'Outflow',
        amount: amt,
        statementBalance: raw.statementBalance != null && raw.statementBalance !== '' ? toPaise(raw.statementBalance) : undefined,
        reference: clean(raw.reference, 120),
        description: clean(raw.description, 400),
        beneficiary: clean(raw.beneficiary, 140),
        suggestedHead: clean(raw.suggestedHead, 120),
        suggestedMode: clean(raw.suggestedMode, 40),
        reversalFlag: Boolean(raw.reversalFlag),
        createdAt: nowIso
      };
      const k = [st.bank, st.date, st.direction, st.amount, clean(st.reference, 100).toLowerCase(), clean(st.description, 140).toLowerCase()].join('|');
      if (existingSt.has(k)) {
        stDup++;
        continue;
      }
      existingSt.add(k);
      data.records.push(st);
      stImported++;
      if (change.autoMatch) {
        const bookCandidates = data.records.filter(
          b =>
            (b.kind === 'transaction' || b.kind === 'receipt') &&
            b.bank === st.bank &&
            b.date === st.date &&
            b.direction === st.direction &&
            b.amount === st.amount &&
            b.entryType !== 'Contra' &&
            !data.records.some(rc => rc.kind === 'reconciliation' && Array.isArray(rc.matchIds) && rc.matchIds.includes(b.id))
        );
        if (bookCandidates.length === 1) {
          data.records.push({
            id: st.id + '-REC',
            kind: 'reconciliation',
            statementId: st.id,
            bank: st.bank,
            date: st.date,
            direction: st.direction,
            amount: st.amount,
            reference: st.reference,
            description: st.description,
            mode: 'match',
            matchIds: [bookCandidates[0].id],
            postings: [],
            createdAt: nowIso,
            createdBy: email
          });
          stMatched++;
        }
      }
    }
    out = { imported: stImported, duplicates: stDup, matched: stMatched };
  } else if (type === 'undoReconciliation') {
    const id = clean(change.id, 160);
    const index = data.records.findIndex(row => row.id === id && row.kind === 'reconciliation');
    if (index < 0) throw Error('Reconciliation not found. Refresh and try again.');
    data.records.splice(index, 1);
    out = { undone: true };
  } else if (type === 'saveReconciliation') {
    const stmt = data.records.find(r => r.id === change.statementId);
    if (!stmt) throw Error('Statement line not found.');
    const recAmount = stmt.amount;
    const matchIds = Array.isArray(change.matchIds) ? change.matchIds : [];
    const matchedSum = data.records.filter(r => matchIds.includes(r.id)).reduce((s, r) => s + (Number(r.amount) || 0), 0);
    const rem = Math.max(0, recAmount - matchedSum);
    let postings = [];
    if (change.mode === 'contra') {
      const other = stmt.bank === 'Cash' ? 'Kotak' : 'Cash';
      if (change.confirmSeparateContra || !change.contraMatchId) {
        const fromAcc = stmt.direction === 'Inflow' ? other : stmt.bank;
        const toAcc = stmt.direction === 'Inflow' ? stmt.bank : other;
        postings = [{ head: toAcc, debit: recAmount, credit: 0 }, { head: fromAcc, debit: 0, credit: recAmount }];
      }
    } else if ((change.mode === 'manual' || change.mode === 'split') && rem > 0) {
      const rHead = clean(change.head, 120);
      if (!rHead) throw Error('Select a ledger head.');
      postings =
        stmt.direction === 'Inflow'
          ? [{ head: stmt.bank, debit: rem, credit: 0 }, { head: rHead, debit: 0, credit: rem }]
          : [{ head: rHead, debit: rem, credit: 0 }, { head: stmt.bank, debit: 0, credit: rem }];
    }
    const recRecord = {
      id: stmt.id + '-REC',
      kind: 'reconciliation',
      statementId: stmt.id,
      bank: stmt.bank,
      date: stmt.date,
      direction: stmt.direction,
      amount: recAmount,
      categorizedAmount: postings.length ? rem || recAmount : 0,
      reference: stmt.reference,
      description: clean(change.description, 400) || stmt.description,
      beneficiary: clean(change.beneficiary, 140),
      projectId: clean(change.projectId, 80),
      head: clean(change.head, 120),
      classification: clean(change.classification, 60),
      mode: clean(change.mode, 30),
      matchIds: change.contraMatchId ? [change.contraMatchId] : matchIds,
      postings,
      createdAt: nowIso,
      createdBy: email
    };
    data.records = data.records.filter(r => r.id !== recRecord.id);
    data.records.push(recRecord);
    out = recRecord;
  } else if (type === 'convertContraTransfer') {
    const bankRec = data.records.find(r => r.id === change.bankId);
    const cashRec = data.records.find(r => r.id === change.cashId);
    if (!bankRec || !cashRec) throw Error('Transfer pair not found.');
    const fromAcc = bankRec.direction === 'Outflow' ? bankRec.bank : cashRec.bank;
    const toAcc = bankRec.direction === 'Outflow' ? cashRec.bank : bankRec.bank;
    const contra = {
      ...bankRec,
      entryType: 'Contra',
      fromAccount: fromAcc,
      toAccount: toAcc,
      head: 'Contra',
      postings: [{ head: toAcc, debit: bankRec.amount, credit: 0 }, { head: fromAcc, debit: 0, credit: bankRec.amount }]
    };
    data.records = data.records.filter(r => r.id !== bankRec.id && r.id !== cashRec.id);
    data.records.push(contra);
    out = { converted: true };
  } else if (type === 'saveHead') {
    const headName = clean(change.head, 120);
    const headType = clean(change.headType || change.accountType, 40);
    const subhead = clean(change.subhead, 120);
    const prev = clean(change.previous, 120);
    if (change.remove) {
      if (!prev) throw Error('Missing head name.');
      if (['Kotak', 'Cash', 'Accounts Receivable', 'Accounts Payable', 'Proprietor Capital Account', 'Proprietor Drawings'].includes(prev)) {
        throw Error('Core system account head cannot be deleted.');
      }
      data.heads = data.heads.filter(h => h[0] !== prev);
    } else {
      if (!headName || !headType) throw Error('Enter account head and type.');
      if (prev) data.heads = data.heads.map(h => (h[0] === prev ? [headName, headType, subhead] : h));
      else {
        if (data.heads.some(h => h[0].toLowerCase() === headName.toLowerCase())) throw Error('An account head with that name already exists.');
        data.heads.push([headName, headType, subhead]);
      }
    }
    out = { heads: data.heads };
  } else if (type === 'importHeads') {
    const list = change.heads || [];
    let added = 0;
    for (const item of list) {
      const hName = clean(item.head || item[0], 120);
      const hType = clean(item.type || item[1], 40);
      const hSub = clean(item.subhead || item[2], 120);
      if (!hName || !hType) continue;
      if (!data.heads.some(h => h[0].toLowerCase() === hName.toLowerCase())) {
        data.heads.push([hName, hType, hSub]);
        added++;
      }
    }
    out = { added, heads: data.heads };
  } else if (type === 'saveParty') {
    const pName = clean(change.name, 140);
    if (!pName) throw Error('Enter party name.');
    const partyRec = {
      id: clean(change.id, 80) || crypto.randomUUID(),
      kind: 'partyProfile',
      date: todayIst,
      name: pName,
      partyType: clean(change.partyType, 30) || 'Both',
      address: clean(change.address, 300),
      contact: clean(change.contact, 120),
      phone: clean(change.phone, 40),
      contactEmail: clean(change.contactEmail, 140),
      gstin: clean(change.gstin, 20).toUpperCase(),
      aliases: Array.isArray(change.aliases) ? change.aliases.map(a => clean(a, 100)).filter(Boolean) : []
    };
    data.records = data.records.filter(r => r.id !== partyRec.id);
    data.records.push(partyRec);
    out = partyRec;
  } else if (type === 'deleteParty') {
    const did = clean(change.id, 80);
    const beforeLen = data.records.length;
    data.records = data.records.filter(r => !(r.id === did && r.kind === 'partyProfile'));
    out = { deleted: data.records.length < beforeLen };
  } else if (type === 'saveBillingProfile') {
    const bp = {
      id: clean(change.id, 80) || `BILLING-${clean(change.projectId, 80)}`,
      kind: 'billingProfile',
      projectId: clean(change.projectId, 80),
      date: todayIst,
      client: clean(change.client, 140),
      address: clean(change.address, 300),
      state: clean(change.state, 60),
      stateCode: clean(change.stateCode, 10),
      gstin: clean(change.gstin, 20).toUpperCase(),
      contact: clean(change.contact, 120),
      contactEmail: clean(change.contactEmail, 140),
      phone: clean(change.phone, 40)
    };
    data.records = data.records.filter(r => !(r.kind === 'billingProfile' && r.projectId === bp.projectId));
    data.records.push(bp);
    out = bp;
  } else if (type === 'saveDebtorEntry' || type === 'importDebtorEntries') {
    const dRows = type === 'importDebtorEntries' ? change.rows || [] : [change];
    let dSaved = 0;
    for (const item of dRows) {
      const partyName = clean(item.partyName, 140);
      if (!partyName) continue;
      const entry = {
        id: clean(item.id, 80) || crypto.randomUUID(),
        kind: 'debtorEntry',
        partyName,
        date: clean(item.date, 10) || todayIst,
        billNo: clean(item.billNo, 80),
        category: clean(item.category, 80) || 'Product',
        bankAmount: toPaise(item.bankAmount),
        cashAmount: toPaise(item.cashAmount),
        freightAmount: toPaise(item.freightAmount),
        receivedBank: toPaise(item.receivedBank),
        receivedCash: toPaise(item.receivedCash),
        rateDiff: toPaise(item.rateDiff),
        notes: clean(item.notes, 300),
        createdAt: nowIso
      };
      data.records = data.records.filter(r => r.id !== entry.id);
      data.records.push(entry);
      dSaved++;
    }
    out = { saved: dSaved };
  } else if (type === 'deleteDebtorEntry') {
    const delDebtorId = clean(change.id, 80);
    data.records = data.records.filter(r => !(r.id === delDebtorId && r.kind === 'debtorEntry'));
    out = { deleted: true };
  } else if (['saveMilestone', 'saveReceipt', 'saveOpening', 'saveGstFiling', 'savePayroll'].includes(type)) {
    const recId = clean(change.id, 80) || crypto.randomUUID();
    const rDate = clean(change.date, 10) || todayIst;
    let saved = null;
    if (type === 'saveMilestone') {
      saved = {
        id: recId, kind: 'milestone', date: rDate,
        projectId: clean(change.projectId, 80), projectName: clean(change.projectName, 140),
        description: clean(change.description, 250), amount: toPaise(change.amount)
      };
    } else if (type === 'saveReceipt') {
      const rcAmt = toPaise(change.amount);
      const rcBank = clean(change.bank, 40) || 'Kotak';
      saved = {
        id: recId, kind: 'receipt', date: rDate,
        projectId: clean(change.projectId, 80), projectName: clean(change.projectName, 140),
        invoiceId: clean(change.invoiceId, 80), proformaId: clean(change.proformaId, 80),
        client: clean(change.client, 140), bank: rcBank, direction: 'Inflow',
        reference: clean(change.reference, 120), description: clean(change.description, 300),
        amount: rcAmt,
        postings: [{ head: rcBank, debit: rcAmt, credit: 0 }, { head: 'Accounts Receivable', debit: 0, credit: rcAmt }]
      };
    } else if (type === 'saveOpening') {
      const opAmt = toPaise(change.amount);
      saved = {
        id: recId, kind: 'opening', date: rDate,
        debitHead: clean(change.debitHead, 120), creditHead: clean(change.creditHead, 120),
        description: clean(change.description, 300), amount: opAmt,
        postings: [{ head: clean(change.debitHead, 120), debit: opAmt, credit: 0 }, { head: clean(change.creditHead, 120), debit: 0, credit: opAmt }]
      };
    } else if (type === 'saveGstFiling') {
      saved = {
        id: recId, kind: 'gstFiling', date: rDate,
        period: clean(change.period, 10), returnType: clean(change.returnType, 80),
        scope: clean(change.scope, 30) || 'Monthly Compliance',
        reference: clean(change.reference, 120), taxPaid: toPaise(change.taxPaid || 0),
        notes: clean(change.notes, 400)
      };
    } else if (type === 'savePayroll') {
      const working = Number(change.working) || 26;
      const present = Number(change.present) || 0;
      const leave = Number(change.leave) || 0;
      const gross = toPaise(change.gross);
      const daily = change.method === 'Calendar days' ? gross / 30 : gross / Math.max(1, working);
      const earned = Math.round(daily * Math.min(working, present + leave));
      const allowances = toPaise(change.allowances);
      const overtime = Math.round((gross / Math.max(1, working) / 9) * (Number(change.hours) || 0) * (Number(change.multiplier) || 1));
      const deductions = toPaise(change.deductions);
      const advance = toPaise(change.advance);
      const netPay = Math.max(0, earned + allowances + overtime - deductions - advance);
      saved = {
        id: recId, kind: 'payroll', date: rDate,
        employeeId: clean(change.employeeId, 80), employee: clean(change.employee, 140),
        method: clean(change.method, 40) || 'Working days',
        working, present, leave, hours: Number(change.hours) || 0, multiplier: Number(change.multiplier) || 1,
        gross, earned, allowances, overtime, deductions, advance, amount: netPay,
        postings: [{ head: 'Salaries & Wages', debit: netPay, credit: 0 }, { head: 'Payroll Payable', debit: 0, credit: netPay }]
      };
    }
    data.records = data.records.filter(r => r.id !== saved.id);
    data.records.push(saved);
    out = saved;
  } else if (type === 'recurringTask') {
    const rAction = clean(change.taskAction, 30);
    if (rAction === 'schedule') {
      data.recurringSettings = { ...data.recurringSettings, ...(change.settings || {}) };
      out = data.recurringSettings;
    } else {
      const tId = clean(change.id, 80);
      const tIdx = data.recurringTasks.findIndex(t => t.id === tId);
      const taskObj =
        tIdx >= 0
          ? { ...data.recurringTasks[tIdx] }
          : { id: tId, kind: clean(change.kind, 30), title: clean(change.title, 120), from: clean(change.from, 10), to: clean(change.to, 10), due: clean(change.due, 10), status: 'Ready', notes: '', supplierBills: [] };
      if (rAction === 'start') {
        taskObj.status = 'In Progress';
        taskObj.startedAt = taskObj.startedAt || nowIso;
      } else if (rAction === 'saveDraft') {
        taskObj.notes = clean(change.notes, 4000);
        if (Array.isArray(change.supplierBills)) taskObj.supplierBills = change.supplierBills;
      } else if (rAction === 'complete') {
        taskObj.status = 'Completed';
        taskObj.completedAt = nowIso;
        taskObj.completedBy = email;
        taskObj.notes = clean(change.notes, 4000);
        if (Array.isArray(change.supplierBills)) taskObj.supplierBills = change.supplierBills;
      }
      if (tIdx >= 0) data.recurringTasks[tIdx] = taskObj;
      else data.recurringTasks.push(taskObj);
      out = taskObj;
    }
  } else if (type === 'manualTask') {
    const mCmd = clean(change.command, 30);
    if (mCmd === 'create') {
      const newTask = { id: clean(change.id, 80) || crypto.randomUUID(), title: clean(change.title, 140), narration: clean(change.narration, 300), status: 'Ready', createdAt: nowIso, createdBy: email };
      data.manualTasks.push(newTask);
      out = newTask;
    } else {
      const mId = clean(change.id, 80);
      let mTask = data.manualTasks.find(t => t.id === mId);
      if (!mTask) {
        mTask = { id: mId, title: clean(change.title, 140) || 'Accounts Task', status: 'Ready', createdAt: nowIso };
        data.manualTasks.push(mTask);
      }
      if (mCmd === 'start' || mCmd === 'resume') mTask.status = 'In Progress';
      else if (mCmd === 'pause') mTask.status = 'Paused';
      else if (mCmd === 'stop' || mCmd === 'complete') mTask.status = 'Completed';
      mTask.updatedAt = nowIso;
      out = mTask;
    }
  } else if (type === 'studioDay') {
    const sAction = clean(change.dayAction, 20);
    const logDay = clean(change.day, 10) || todayIst;
    let dayRec = data.attendance.find(a => a.userEmail === email && a.day === logDay);
    if (!dayRec) {
      dayRec = { id: crypto.randomUUID(), userEmail: email, userName: clean(change.userName, 120) || email, day: logDay, checkIn: '', breakStart: '', checkOut: '' };
      data.attendance.push(dayRec);
    }
    if (sAction === 'in' && !dayRec.checkIn) dayRec.checkIn = nowIso;
    else if (sAction === 'break' && dayRec.checkIn && !dayRec.checkOut) dayRec.breakStart = nowIso;
    else if (sAction === 'resume') dayRec.breakStart = '';
    else if (sAction === 'out' && dayRec.checkIn) {
      dayRec.breakStart = '';
      dayRec.checkOut = nowIso;
    } else if (sAction === 'reopen') {
      dayRec.checkOut = '';
      dayRec.reopenReason = clean(change.reason, 300);
    }
    out = dayRec;
  } else if (type === 'importHolidays') {
    for (const h of change.entries || []) {
      const hd = clean(h.date, 10);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(hd)) continue;
      data.holidays = data.holidays.filter(x => x.date !== hd);
      data.holidays.push({ id: crypto.randomUUID(), date: hd, name: clean(h.name, 140) || 'Holiday' });
    }
    out = { saved: (change.entries || []).length };
  } else if (type === 'saveAttendanceEntry') {
    const ent = {
      id: clean(change.id, 80) || crypto.randomUUID(),
      kind: clean(change.entryKind, 30) || 'siteVisit',
      date: clean(change.date, 10) || todayIst,
      employeeId: clean(change.employeeId, 80),
      details: clean(change.details, 250),
      start: clean(change.start, 20),
      end: clean(change.end, 20)
    };
    if (ent.kind === 'holiday') {
      data.holidays = data.holidays.filter(x => x.date !== ent.date);
      data.holidays.push({ id: ent.id, date: ent.date, name: ent.details || 'Holiday' });
    } else {
      data.attendanceEntries.push(ent);
    }
    out = ent;
  } else {
    throw Error('Unknown Accounts mutation: ' + type);
  }

  return { data, result: out };
}
