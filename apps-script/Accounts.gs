/**
 * RETINA LIGHTING SYSTEMS — ACCOUNTS & COMPLIANCE BACKEND
 * Stores ledger transactions, Kotak/Cash bank statements, reconciliations,
 * proprietorship chart of accounts, party ledgers, consolidated debtor sheets,
 * Regular GST (monthly compliance + quarterly QRMP filings), payroll,
 * recurring tasks, and Accounts attendance in 'Retina Accounts Register'.
 */

function retinaDefaultAccountsHeads_() {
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

function retinaAccounts_(input) {
  var sheetName = 'Retina Accounts Register';
  var schema = 'RETINA_ACCOUNTS_V1';
  var chunkSize = 40000;
  var chunkCount = 30;
  var fieldCount = 3 + chunkCount;

  var lock = LockService.getScriptLock();
  lock.waitLock(12000);
  try {
    var spreadsheet = getSpreadsheet_();
    var existing = retinaReadChunkedSheet_(spreadsheet, sheetName, schema, fieldCount);
    var revision = existing ? existing.revision : 0;
    var data = existing && existing.data && typeof existing.data === 'object'
      ? existing.data
      : {
          records: [],
          heads: retinaDefaultAccountsHeads_(),
          recurringTasks: [],
          recurringSettings: { ownerId: '', managers: [], gstFrequency: 'quarterly', gstCompliance: 'monthly', gstin: '', gst: [] },
          manualTasks: [],
          attendance: [],
          holidays: [],
          machinePunches: [],
          attendanceEntries: []
        };

    if (!Array.isArray(data.records)) data.records = [];
    if (!Array.isArray(data.heads) || !data.heads.length) data.heads = retinaDefaultAccountsHeads_();
    if (!Array.isArray(data.recurringTasks)) data.recurringTasks = [];
    if (!data.recurringSettings || typeof data.recurringSettings !== 'object') {
      data.recurringSettings = { ownerId: '', managers: [], gstFrequency: 'quarterly', gstCompliance: 'monthly', gstin: '', gst: [] };
    }
    if (!Array.isArray(data.manualTasks)) data.manualTasks = [];
    if (!Array.isArray(data.attendance)) data.attendance = [];
    if (!Array.isArray(data.holidays)) data.holidays = [];
    if (!Array.isArray(data.machinePunches)) data.machinePunches = [];
    if (!Array.isArray(data.attendanceEntries)) data.attendanceEntries = [];

    if (input.action === 'accountsLoad') {
      return { ok: true, revision: revision, data: data };
    }

    if (input.action !== 'accountsSave') {
      throw Error('Unsupported Accounts action: ' + input.action);
    }

    if (!Number.isSafeInteger(input.revision) || input.revision < 0) {
      throw Error('Invalid Accounts revision.');
    }
    if (input.revision !== revision) {
      return { ok: false, conflict: true, error: 'Accounts data changed elsewhere. Reload and try again.' };
    }

    var change = input.change || {};
    var type = String(change.type || '').trim();
    var nowIso = new Date().toISOString();
    var todayIst = Utilities.formatDate(new Date(), 'Asia/Kolkata', 'yyyy-MM-dd');
    var email = String(input.email || '').trim().toLowerCase();
    var out = {};

    function clean(v, len) { return String(v == null ? '' : v).trim().slice(0, len || 250); }
    function toPaise(v) {
      var n = Math.round(Number(v || 0) * 100);
      return isFinite(n) ? n : 0;
    }
    function buildPostingsForTx(row) {
      var amt = Number(row.amount) || 0;
      if (!amt) return [];
      if (row.entryType === 'Contra') {
        return [
          { head: row.toAccount || 'Cash', debit: amt, credit: 0 },
          { head: row.fromAccount || 'Kotak', debit: 0, credit: amt }
        ];
      }
      var bankHead = row.bank || 'Kotak';
      var ledgerHead = row.head || 'Uncategorised';
      if (row.direction === 'Inflow') {
        return [
          { head: bankHead, debit: amt, credit: 0 },
          { head: ledgerHead, debit: 0, credit: amt }
        ];
      }
      return [
        { head: ledgerHead, debit: amt, credit: 0 },
        { head: bankHead, debit: 0, credit: amt }
      ];
    }
    function txFingerprint(row) {
      return [row.date, row.bank, row.entryType, row.direction, row.amount, row.head, clean(row.reference, 80)].join('|');
    }

    if (type === 'importTransactions' || type === 'saveTransaction' || type === 'editTransaction') {
      var rowsInput = type === 'importTransactions' ? (change.rows || []) : [change.row || change];
      if (!Array.isArray(rowsInput) || !rowsInput.length || rowsInput.length > 500) {
        throw Error('Submit between 1 and 500 transactions.');
      }
      var existingKeys = {};
      data.records.forEach(function(r) {
        if (r.kind === 'transaction') {
          existingKeys[[r.date, r.bank || '', r.direction || '', r.amount, clean(r.reference, 80), clean(r.description, 120)].join('|')] = true;
        }
      });
      var imported = 0, duplicates = 0, matched = 0, savedRecord = null;
      rowsInput.forEach(function(raw) {
        var id = clean(raw.id, 80) || Utilities.getUuid();
        var amt = toPaise(raw.amount);
        if (amt <= 0) throw Error('Transaction amount must be positive.');
        var date = clean(raw.date, 10);
        if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw Error('Invalid transaction date: ' + date);
        var entryType = raw.entryType === 'Contra' ? 'Contra' : 'Payment';
        var bank = entryType === 'Contra' ? (clean(raw.fromAccount, 40) || 'Kotak') : (clean(raw.bank, 40) || 'Kotak');
        var direction = entryType === 'Contra' ? 'Outflow' : (raw.direction === 'Inflow' ? 'Inflow' : 'Outflow');
        var rec = {
          id: id,
          kind: 'transaction',
          company: 'Retina',
          entryType: entryType,
          fromAccount: entryType === 'Contra' ? clean(raw.fromAccount, 40) : '',
          toAccount: entryType === 'Contra' ? clean(raw.toAccount, 40) : '',
          direction: direction,
          date: date,
          valueDate: clean(raw.valueDate, 10) || date,
          amount: amt,
          bank: bank,
          paymentMode: clean(raw.paymentMode, 40) || (bank === 'Cash' ? 'Cash' : 'UPI'),
          head: entryType === 'Contra' ? 'Contra' : clean(raw.head, 120),
          projectId: clean(raw.projectId, 80),
          projectName: clean(raw.projectName, 140),
          beneficiary: clean(raw.beneficiary, 140),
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
        rec.postings = buildPostingsForTx(rec);
        rec.deleteFingerprint = txFingerprint(rec);

        if (type === 'editTransaction') {
          var idx = data.records.findIndex(function(r) { return r.id === rec.id; });
          if (idx < 0) throw Error('Transaction not found.');
          data.records[idx] = rec;
          savedRecord = rec;
          imported++;
          return;
        }
        var dupKey = [rec.date, rec.bank || '', rec.direction || '', rec.amount, clean(rec.reference, 80), clean(rec.description, 120)].join('|');
        if (type === 'importTransactions' && existingKeys[dupKey]) {
          duplicates++;
          return;
        }
        existingKeys[dupKey] = true;
        var prevIdx = data.records.findIndex(function(r) { return r.id === rec.id; });
        if (prevIdx >= 0) data.records[prevIdx] = rec;
        else data.records.push(rec);
        savedRecord = rec;
        imported++;

        if (change.autoMatch && rec.entryType !== 'Contra') {
          var unmatchedStmt = data.records.filter(function(s) {
            return s.kind === 'statement' && s.bank === rec.bank && s.date === rec.date && s.direction === rec.direction && s.amount === rec.amount &&
              !data.records.some(function(rc) { return rc.kind === 'reconciliation' && rc.statementId === s.id; });
          });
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
      });
      out = { imported: imported, duplicates: duplicates, matched: matched, unmatched: Math.max(0, imported - matched), record: savedRecord };
    } else if (type === 'deleteTransaction') {
      var ids = (change.transactions || []).map(function(t) { return t.id; });
      if (!ids.length) throw Error('No transactions selected.');
      var idSet = {};
      ids.forEach(function(id) { idSet[id] = true; });
      var before = data.records.length;
      var unmatchedCount = 0;
      data.records = data.records.filter(function(r) {
        if (idSet[r.id]) return false;
        if (r.kind === 'reconciliation' && Array.isArray(r.matchIds) && r.matchIds.some(function(mid) { return idSet[mid]; })) {
          unmatchedCount++;
          return false;
        }
        return true;
      });
      out = { count: before - data.records.length, unmatched: unmatchedCount };
    } else if (type === 'importStatements') {
      var stRows = change.rows || [];
      if (!Array.isArray(stRows) || !stRows.length || stRows.length > 1000) throw Error('Provide between 1 and 1,000 statement rows.');
      var existingSt = {};
      data.records.forEach(function(r) {
        if (r.kind === 'statement') {
          existingSt[[r.bank, r.date, r.direction, r.amount, clean(r.reference, 100).toLowerCase(), clean(r.description, 140).toLowerCase()].join('|')] = true;
        }
      });
      var stImported = 0, stDup = 0, stMatched = 0;
      stRows.forEach(function(raw) {
        var amt = toPaise(raw.amount);
        if (amt <= 0) return;
        var date = clean(raw.date, 10);
        if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return;
        var st = {
          id: clean(raw.id, 80) || Utilities.getUuid(),
          kind: 'statement',
          bank: clean(raw.bank, 40) || 'Kotak',
          date: date,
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
        var k = [st.bank, st.date, st.direction, st.amount, clean(st.reference, 100).toLowerCase(), clean(st.description, 140).toLowerCase()].join('|');
        if (existingSt[k]) { stDup++; return; }
        existingSt[k] = true;
        data.records.push(st);
        stImported++;
        if (change.autoMatch) {
          var bookCandidates = data.records.filter(function(b) {
            return (b.kind === 'transaction' || b.kind === 'receipt') && b.bank === st.bank && b.date === st.date &&
              b.direction === st.direction && b.amount === st.amount && b.entryType !== 'Contra' &&
              !data.records.some(function(rc) { return rc.kind === 'reconciliation' && Array.isArray(rc.matchIds) && rc.matchIds.indexOf(b.id) >= 0; });
          });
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
      });
      out = { imported: stImported, duplicates: stDup, matched: stMatched };
    } else if (type === 'saveReconciliation') {
      var stmt = data.records.find(function(r) { return r.id === change.statementId; });
      if (!stmt) throw Error('Statement line not found.');
      var recAmount = stmt.amount;
      var matchIds = Array.isArray(change.matchIds) ? change.matchIds : [];
      var matchedSum = data.records.filter(function(r) { return matchIds.indexOf(r.id) >= 0; }).reduce(function(s, r) { return s + (Number(r.amount) || 0); }, 0);
      var rem = Math.max(0, recAmount - matchedSum);
      var postings = [];
      if (change.mode === 'contra') {
        var other = stmt.bank === 'Cash' ? 'Kotak' : 'Cash';
        if (change.confirmSeparateContra || !change.contraMatchId) {
          var fromAcc = stmt.direction === 'Inflow' ? other : stmt.bank;
          var toAcc = stmt.direction === 'Inflow' ? stmt.bank : other;
          postings = [{ head: toAcc, debit: recAmount, credit: 0 }, { head: fromAcc, debit: 0, credit: recAmount }];
        }
      } else if ((change.mode === 'manual' || change.mode === 'split') && rem > 0) {
        var rHead = clean(change.head, 120);
        if (!rHead) throw Error('Select a ledger head.');
        postings = stmt.direction === 'Inflow'
          ? [{ head: stmt.bank, debit: rem, credit: 0 }, { head: rHead, debit: 0, credit: rem }]
          : [{ head: rHead, debit: rem, credit: 0 }, { head: stmt.bank, debit: 0, credit: rem }];
      }
      var recRecord = {
        id: stmt.id + '-REC',
        kind: 'reconciliation',
        statementId: stmt.id,
        bank: stmt.bank,
        date: stmt.date,
        direction: stmt.direction,
        amount: recAmount,
        categorizedAmount: postings.length ? (rem || recAmount) : 0,
        reference: stmt.reference,
        description: clean(change.description, 400) || stmt.description,
        beneficiary: clean(change.beneficiary, 140),
        projectId: clean(change.projectId, 80),
        head: clean(change.head, 120),
        classification: clean(change.classification, 60),
        mode: clean(change.mode, 30),
        matchIds: change.contraMatchId ? [change.contraMatchId] : matchIds,
        postings: postings,
        createdAt: nowIso,
        createdBy: email
      };
      data.records = data.records.filter(function(r) { return r.id !== recRecord.id; });
      data.records.push(recRecord);
      out = recRecord;
    } else if (type === 'convertContraTransfer') {
      var bankRec = data.records.find(function(r) { return r.id === change.bankId; });
      var cashRec = data.records.find(function(r) { return r.id === change.cashId; });
      if (!bankRec || !cashRec) throw Error('Transfer pair not found.');
      var contra = Object.assign({}, bankRec, {
        entryType: 'Contra',
        fromAccount: bankRec.direction === 'Outflow' ? bankRec.bank : cashRec.bank,
        toAccount: bankRec.direction === 'Outflow' ? cashRec.bank : bankRec.bank,
        head: 'Contra',
        postings: [
          { head: bankRec.direction === 'Outflow' ? cashRec.bank : bankRec.bank, debit: bankRec.amount, credit: 0 },
          { head: bankRec.direction === 'Outflow' ? bankRec.bank : cashRec.bank, debit: 0, credit: bankRec.amount }
        ]
      });
      data.records = data.records.filter(function(r) { return r.id !== bankRec.id && r.id !== cashRec.id; });
      data.records.push(contra);
      out = { converted: true };
    } else if (type === 'saveHead') {
      var headName = clean(change.head, 120);
      var headType = clean(change.headType || change.accountType, 40);
      var subhead = clean(change.subhead, 120);
      var prev = clean(change.previous, 120);
      if (change.remove) {
        if (!prev) throw Error('Missing head name.');
        if (['Kotak', 'Cash', 'Accounts Receivable', 'Accounts Payable', 'Proprietor Capital Account', 'Proprietor Drawings'].indexOf(prev) >= 0) {
          throw Error('Core system account head cannot be deleted.');
        }
        data.heads = data.heads.filter(function(h) { return h[0] !== prev; });
      } else {
        if (!headName || !headType) throw Error('Enter account head and type.');
        if (prev) {
          data.heads = data.heads.map(function(h) { return h[0] === prev ? [headName, headType, subhead] : h; });
        } else {
          if (data.heads.some(function(h) { return h[0].toLowerCase() === headName.toLowerCase(); })) {
            throw Error('An account head with that name already exists.');
          }
          data.heads.push([headName, headType, subhead]);
        }
      }
      out = { heads: data.heads };
    } else if (type === 'importHeads') {
      var list = change.heads || [];
      if (!Array.isArray(list) || !list.length) throw Error('No account heads provided.');
      var added = 0;
      list.forEach(function(item) {
        var hName = clean(item.head || item[0], 120);
        var hType = clean(item.type || item[1], 40);
        var hSub = clean(item.subhead || item[2], 120);
        if (!hName || !hType) return;
        if (!data.heads.some(function(h) { return h[0].toLowerCase() === hName.toLowerCase(); })) {
          data.heads.push([hName, hType, hSub]);
          added++;
        }
      });
      out = { added: added, heads: data.heads };
    } else if (type === 'saveParty') {
      var pName = clean(change.name, 140);
      if (!pName) throw Error('Enter party name.');
      var partyRec = {
        id: clean(change.id, 80) || Utilities.getUuid(),
        kind: 'partyProfile',
        date: todayIst,
        name: pName,
        partyType: clean(change.partyType, 30) || 'Both',
        address: clean(change.address, 300),
        contact: clean(change.contact, 120),
        phone: clean(change.phone, 40),
        contactEmail: clean(change.contactEmail, 140),
        gstin: clean(change.gstin, 20).toUpperCase(),
        aliases: Array.isArray(change.aliases) ? change.aliases.map(function(a) { return clean(a, 100); }).filter(Boolean) : []
      };
      data.records = data.records.filter(function(r) { return r.id !== partyRec.id; });
      data.records.push(partyRec);
      out = partyRec;
    } else if (type === 'deleteParty') {
      var did = clean(change.id, 80);
      var beforeLen = data.records.length;
      data.records = data.records.filter(function(r) { return !(r.id === did && r.kind === 'partyProfile'); });
      out = { deleted: data.records.length < beforeLen };
    } else if (type === 'saveBillingProfile') {
      var bp = {
        id: clean(change.id, 80) || ('BILLING-' + clean(change.projectId, 80)),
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
      data.records = data.records.filter(function(r) { return !(r.kind === 'billingProfile' && r.projectId === bp.projectId); });
      data.records.push(bp);
      out = bp;
    } else if (type === 'saveDebtorEntry' || type === 'importDebtorEntries') {
      var dRows = type === 'importDebtorEntries' ? (change.rows || []) : [change];
      var dSaved = 0;
      dRows.forEach(function(item) {
        var partyName = clean(item.partyName, 140);
        if (!partyName) return;
        var entry = {
          id: clean(item.id, 80) || Utilities.getUuid(),
          kind: 'debtorEntry',
          partyName: partyName,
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
        data.records = data.records.filter(function(r) { return r.id !== entry.id; });
        data.records.push(entry);
        dSaved++;
      });
      out = { saved: dSaved };
    } else if (type === 'deleteDebtorEntry') {
      var delDebtorId = clean(change.id, 80);
      data.records = data.records.filter(function(r) { return !(r.id === delDebtorId && r.kind === 'debtorEntry'); });
      out = { deleted: true };
    } else if (type === 'saveMilestone' || type === 'saveReceipt' || type === 'saveOpening' || type === 'saveGstFiling' || type === 'savePayroll') {
      var recId = clean(change.id, 80) || Utilities.getUuid();
      var rDate = clean(change.date, 10) || todayIst;
      var saved = null;
      if (type === 'saveMilestone') {
        saved = {
          id: recId, kind: 'milestone', date: rDate,
          projectId: clean(change.projectId, 80), projectName: clean(change.projectName, 140),
          description: clean(change.description, 250), amount: toPaise(change.amount)
        };
      } else if (type === 'saveReceipt') {
        var rcAmt = toPaise(change.amount);
        var rcBank = clean(change.bank, 40) || 'Kotak';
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
        var opAmt = toPaise(change.amount);
        saved = {
          id: recId, kind: 'opening', date: rDate,
          debitHead: clean(change.debitHead, 120), creditHead: clean(change.creditHead, 120),
          description: clean(change.description, 300), amount: opAmt,
          postings: [{ head: clean(change.debitHead, 120), debit: opAmt, credit: 0 }, { head: clean(change.creditHead, 120), debit: 0, credit: opAmt }]
        };
      } else if (type === 'saveGstFiling') {
        saved = {
          id: recId, kind: 'gstFiling', date: rDate,
          period: clean(change.period, 10),
          returnType: clean(change.returnType, 80),
          scope: clean(change.scope, 30) || 'Monthly Compliance',
          reference: clean(change.reference, 120),
          taxPaid: toPaise(change.taxPaid || 0),
          notes: clean(change.notes, 400)
        };
      } else if (type === 'savePayroll') {
        var working = Number(change.working) || 26;
        var present = Number(change.present) || 0;
        var leave = Number(change.leave) || 0;
        var gross = toPaise(change.gross);
        var daily = change.method === 'Calendar days' ? gross / 30 : gross / Math.max(1, working);
        var earned = Math.round(daily * Math.min(working, present + leave));
        var allowances = toPaise(change.allowances);
        var overtime = Math.round((gross / Math.max(1, working) / 9) * (Number(change.hours) || 0) * (Number(change.multiplier) || 1));
        var deductions = toPaise(change.deductions);
        var advance = toPaise(change.advance);
        var netPay = Math.max(0, earned + allowances + overtime - deductions - advance);
        saved = {
          id: recId, kind: 'payroll', date: rDate,
          employeeId: clean(change.employeeId, 80), employee: clean(change.employee, 140),
          method: clean(change.method, 40) || 'Working days',
          working: working, present: present, leave: leave, hours: Number(change.hours) || 0,
          multiplier: Number(change.multiplier) || 1,
          gross: gross, earned: earned, allowances: allowances, overtime: overtime,
          deductions: deductions, advance: advance, amount: netPay,
          postings: [
            { head: 'Salaries & Wages', debit: netPay, credit: 0 },
            { head: 'Payroll Payable', debit: 0, credit: netPay }
          ]
        };
      }
      data.records = data.records.filter(function(r) { return r.id !== saved.id; });
      data.records.push(saved);
      out = saved;
    } else if (type === 'recurringTask') {
      var rAction = clean(change.taskAction, 30);
      if (rAction === 'schedule') {
        data.recurringSettings = Object.assign({}, data.recurringSettings, change.settings || {});
        out = data.recurringSettings;
      } else {
        var tId = clean(change.id, 80);
        var tIdx = data.recurringTasks.findIndex(function(t) { return t.id === tId; });
        var taskObj = tIdx >= 0 ? data.recurringTasks[tIdx] : {
          id: tId, kind: clean(change.kind, 30), title: clean(change.title, 120),
          from: clean(change.from, 10), to: clean(change.to, 10), due: clean(change.due, 10),
          status: 'Ready', notes: '', supplierBills: []
        };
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
      var mCmd = clean(change.command, 30);
      if (mCmd === 'create') {
        var newTask = {
          id: clean(change.id, 80) || Utilities.getUuid(),
          title: clean(change.title, 140),
          narration: clean(change.narration, 300),
          status: 'Ready',
          createdAt: nowIso,
          createdBy: email
        };
        data.manualTasks.push(newTask);
        out = newTask;
      } else {
        var mId = clean(change.id, 80);
        var mTask = data.manualTasks.find(function(t) { return t.id === mId; });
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
      var sAction = clean(change.dayAction, 20);
      var logDay = clean(change.day, 10) || todayIst;
      var dayRec = data.attendance.find(function(a) { return a.userEmail === email && a.day === logDay; });
      if (!dayRec) {
        dayRec = { id: Utilities.getUuid(), userEmail: email, userName: clean(change.userName, 120) || email, day: logDay, checkIn: '', breakStart: '', checkOut: '' };
        data.attendance.push(dayRec);
      }
      if (sAction === 'in' && !dayRec.checkIn) dayRec.checkIn = nowIso;
      else if (sAction === 'break' && dayRec.checkIn && !dayRec.checkOut) dayRec.breakStart = nowIso;
      else if (sAction === 'resume') dayRec.breakStart = '';
      else if (sAction === 'out' && dayRec.checkIn) { dayRec.breakStart = ''; dayRec.checkOut = nowIso; }
      else if (sAction === 'reopen') { dayRec.checkOut = ''; dayRec.reopenReason = clean(change.reason, 300); }
      out = dayRec;
    } else if (type === 'importHolidays') {
      (change.entries || []).forEach(function(h) {
        var hd = clean(h.date, 10);
        if (!/^\d{4}-\d{2}-\d{2}$/.test(hd)) return;
        data.holidays = data.holidays.filter(function(x) { return x.date !== hd; });
        data.holidays.push({ id: Utilities.getUuid(), date: hd, name: clean(h.name, 140) || 'Holiday' });
      });
      out = { saved: (change.entries || []).length };
    } else if (type === 'saveAttendanceEntry') {
      var ent = {
        id: clean(change.id, 80) || Utilities.getUuid(),
        kind: clean(change.entryKind, 30) || 'siteVisit',
        date: clean(change.date, 10) || todayIst,
        employeeId: clean(change.employeeId, 80),
        details: clean(change.details, 250),
        start: clean(change.start, 20),
        end: clean(change.end, 20)
      };
      if (ent.kind === 'holiday') {
        data.holidays = data.holidays.filter(function(x) { return x.date !== ent.date; });
        data.holidays.push({ id: ent.id, date: ent.date, name: ent.details || 'Holiday' });
      } else {
        data.attendanceEntries.push(ent);
      }
      out = ent;
    } else {
      throw Error('Unknown Accounts mutation: ' + type);
    }

    var nextRevision = revision + 1;
    retinaWriteChunkedSheet_(spreadsheet, sheetName, schema, nextRevision, data, chunkSize, fieldCount);
    SpreadsheetApp.flush();
    return { ok: true, revision: nextRevision, result: out, data: data };
  } finally {
    lock.releaseLock();
  }
}
