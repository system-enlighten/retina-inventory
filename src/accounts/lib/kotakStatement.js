import * as XLSX from 'xlsx/xlsx.mjs';

const norm = v => String(v ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
const clean = v => String(v ?? '').trim();

const KOTAK_HEADERS = [
  'Sl. No.', 'Transaction Date', 'Value Date', 'Description', 'Chq /Ref No.',
  'Amount', 'Dr / Cr', 'Balance', 'Dr / Cr'
];

export const KOTAK_STATEMENT_CSV_TEMPLATE =
  KOTAK_HEADERS.map(header => `"${header}"`).join(',') + '\n';

export function parseCsvMatrix(text) {
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  const s = String(text || '').replace(/^\uFEFF/, '');
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '"') {
      if (quoted && s[i + 1] === '"') {
        cell += '"';
        i++;
      } else {
        quoted = !quoted;
      }
    } else if (c === ',' && !quoted) {
      row.push(cell.trim());
      cell = '';
    } else if ((c === '\n' || c === '\r') && !quoted) {
      if (c === '\r' && s[i + 1] === '\n') i++;
      row.push(cell.trim());
      if (row.some(v => v)) rows.push(row);
      row = [];
      cell = '';
    } else {
      cell += c;
    }
  }
  row.push(cell.trim());
  if (row.some(v => v)) rows.push(row);
  return rows;
}

export function normalizeDateStr(value) {
  if (value instanceof Date && !Number.isNaN(+value)) {
    return [value.getFullYear(), String(value.getMonth() + 1).padStart(2, '0'), String(value.getDate()).padStart(2, '0')].join('-');
  }
  const s = clean(value).replace(/\s+\d{1,2}:\d{2}(:\d{2})?.*$/, '');
  if (!s) return '';
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  let m = s.match(/^(\d{1,2})[/.\-](\d{1,2})[/.\-](\d{4})$/);
  if (m) return `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  m = s.match(/^(\d{4})[/.\-](\d{1,2})[/.\-](\d{1,2})$/);
  if (m) return `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
  m = s.match(/^(\d{1,2})[- /]([A-Za-z]{3})[- /](\d{4})$/);
  if (m) {
    const idx = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'].indexOf(m[2].toLowerCase());
    if (idx >= 0) return `${m[3]}-${String(idx + 1).padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  }
  return '';
}

export function parseMoneyStr(value) {
  const s = clean(value).replace(/[₹$,\s]/g, '');
  if (!s) return '';
  const n = Number(s);
  return Number.isFinite(n) && n !== 0 ? Math.abs(n).toFixed(2) : '';
}

function titleCase(str) {
  return clean(str)
    .toLowerCase()
    .replace(/\b\w/g, c => c.toUpperCase());
}

/**
 * Classifies raw Kotak Mahindra Bank descriptions (`SentIMPS...`, `Recd:IMPS...`,
 * `UPI/...`, `REV-UPI/...`, `MB:SENT TO ...`, `Int.Coll:...`) into sensible defaults
 * for Debit/Credit and Reconciliation.
 */
export function classifyKotakNarration(description = '', direction = 'Outflow', reference = '') {
  const desc = clean(description);
  const upper = desc.toUpperCase();
  let mode = 'NEFT/RTGS/IMPS';
  let beneficiary = '';
  let head = '';
  let entryType = 'Payment';
  let toAccount = '';
  const reversalFlag = /^REV[- ]?UPI\b/i.test(upper);

  if (reversalFlag || /^UPI\//i.test(upper)) {
    mode = 'UPI';
    const parts = desc.replace(/^REV-/i, '').split('/');
    beneficiary = clean(parts[1] || '');
  } else if (/^SENTIMPS/i.test(upper)) {
    mode = 'NEFT/RTGS/IMPS';
    const stripped = desc.replace(/^SentIMPS\d+/i, '');
    const parts = stripped.split('/');
    beneficiary = clean(parts[0] || '');
  } else if (/^RECD:IMPS/i.test(upper)) {
    mode = 'NEFT/RTGS/IMPS';
    const parts = desc.split('/');
    beneficiary = clean(parts[2] || '');
  } else if (/^MB:SENT TO /i.test(upper)) {
    mode = 'NEFT/RTGS/IMPS';
    beneficiary = clean(desc.replace(/^MB:SENT TO /i, ''));
  } else if (/^MB:BILLPAY/i.test(upper)) {
    mode = 'UPI';
    beneficiary = clean(desc.replace(/^MB:BILLPAY FOR /i, ''));
  } else if (/^INT\.COLL/i.test(upper)) {
    mode = 'Bank Charge';
    beneficiary = 'Kotak Mahindra Bank';
    head = 'Bank Charges & OD Interest';
  }

  if (beneficiary) beneficiary = titleCase(beneficiary.replace(/\s+/g, ' '));

  if (reversalFlag) {
    head = 'Other Income';
  } else if (/\/PETTY\b/i.test(upper) || /\bPETTY\b/i.test(upper)) {
    entryType = 'Contra';
    toAccount = direction === 'Outflow' ? 'Cash' : 'Kotak';
  } else if (/\bSALARY\b/i.test(upper)) {
    head = 'Payroll Payable';
  } else if (/\bADVANCE\b/i.test(upper)) {
    head = 'Employee Advances';
  } else if (/\bGST\s*PAY/i.test(upper)) {
    head = 'GST Payable (Net)';
  } else if (/\b(PORTER|UBER|CAB)\b/i.test(upper)) {
    head = 'Freight, Porter & Local Conveyance';
  } else if (/\b(PETROL|FILLING)\b/i.test(upper)) {
    head = 'Travel & Site Visits';
  } else if (/\b(DRIVER|PROFILE|SKIRTING|SCREWS|ELECTRICAL|LIGHTING)\b/i.test(upper)) {
    head = 'LED & Driver Purchases';
  } else if (/\b(ZEPTO|BLINKIT|GROCERY|FOOD|MAID|HOME)\b/i.test(upper)) {
    head = /HOME|MAID/i.test(upper) ? 'Home / Personal Drawings via Bank' : 'Petty Cash & Pantry Expenses';
  } else if (/\b(IRCTC|APPLE MEDIA|AMAZON)\b/i.test(upper)) {
    head = /IRCTC/i.test(upper) ? 'Travel & Site Visits' : 'Software & Cloud Subscriptions';
  } else if (/INT\.COLL/i.test(upper)) {
    head = 'Bank Charges & OD Interest';
  }

  return {
    mode,
    beneficiary,
    suggestedHead: head,
    entryType,
    toAccount,
    reversalFlag,
    reference: clean(reference)
  };
}

function isKotakHeader(row) {
  const headers = row.map(norm);
  return headers.includes('transactiondate') && headers.includes('amount') && headers.includes('drcr') &&
    headers.some(header => ['description', 'particulars'].includes(header));
}

export function isKotakMatrix(matrix) {
  return matrix.some(isKotakHeader);
}

export function parseKotakStatementMatrix(matrix, defaultBank = 'Kotak') {
  const headerIndex = matrix.findIndex(isKotakHeader);
  if (headerIndex < 0) throw Error('Kotak statement header row not found.');
  const headers = matrix[headerIndex].map(h => clean(h).toLowerCase());
  const dateIdx = headers.findIndex(h => /transaction date/.test(h));
  const valDateIdx = headers.findIndex(h => /value date/.test(h));
  const descIdx = headers.findIndex(h => /description|particulars/.test(h));
  const refIdx = headers.findIndex(h => /chq|ref/.test(h));
  const amtIdx = headers.findIndex(h => h === 'amount');
  const drcrIdx = headers.findIndex((h, i) => i > amtIdx && /dr\s*\/\s*cr/.test(h));
  const balIdx = headers.findIndex(h => h === 'balance');
  const balDrCrIdx = headers.findIndex((h, i) => i > balIdx && /dr\s*\/\s*cr/.test(h));

  const parsed = [];
  for (let i = headerIndex + 1; i < matrix.length; i++) {
    const row = matrix[i];
    const first = clean(row[0]);
    if (!first || /^closing balance/i.test(first) || /^important note/i.test(first)) break;
    const date = normalizeDateStr(row[dateIdx]);
    const valueDate = normalizeDateStr(row[valDateIdx]) || date;
    const amount = parseMoneyStr(row[amtIdx]);
    if (!date || !amount) continue;
    const drCr = clean(row[drcrIdx]).toUpperCase();
    const direction = drCr === 'CR' ? 'Inflow' : 'Outflow';
    const description = clean(row[descIdx]);
    const reference = clean(row[refIdx]);
    let statementBalance;
    if (balIdx >= 0 && clean(row[balIdx])) {
      const rawBal = Number(clean(row[balIdx]).replace(/[₹,\s]/g, ''));
      if (Number.isFinite(rawBal)) {
        const balSign = balDrCrIdx >= 0 && clean(row[balDrCrIdx]).toUpperCase() === 'DR' ? -Math.abs(rawBal) : rawBal;
        statementBalance = balSign.toFixed(2);
      }
    }
    const hint = classifyKotakNarration(description, direction, reference);
    parsed.push({
      id: crypto.randomUUID(),
      bank: defaultBank,
      date,
      valueDate,
      direction,
      amount,
      statementBalance,
      reference,
      description,
      beneficiary: hint.beneficiary,
      suggestedHead: hint.suggestedHead,
      suggestedMode: hint.mode,
      entryType: hint.entryType,
      toAccount: hint.toAccount,
      reversalFlag: hint.reversalFlag
    });
  }
  return parsed;
}

function isStandardStatementHeader(row) {
  const headers = row.map(norm);
  return headers.some(header => ['date', 'transactiondate'].includes(header)) &&
    headers.some(header => /^(debit|dr|withdrawal|outflow)/.test(header)) &&
    headers.some(header => /^(credit|cr|deposit|inflow)/.test(header));
}

export function parseStandardStatementMatrix(matrix, defaultBank = 'Kotak') {
  const headerIndex = matrix.findIndex(isStandardStatementHeader);
  if (headerIndex < 0) {
    throw Error('Statement must contain Date, Debit and Credit columns (or raw Kotak CSV format).');
  }
  const headers = matrix[headerIndex].map(s => clean(s).toLowerCase());
  const findIdx = re => headers.findIndex(h => re.test(h));
  const dateIdx = findIdx(/transaction\s*date|^date$/);
  const valDateIdx = findIdx(/value\s*date/);
  const descIdx = findIdx(/desc|particular|narration|remark|detail/);
  const refIdx = findIdx(/ref|utr|chq|cheque/);
  const debitIdx = findIdx(/^(debit|dr|withdrawal|outflow)/);
  const creditIdx = findIdx(/^(credit|cr|deposit|inflow)/);
  const balIdx = findIdx(/balance/);

  const parsed = [];
  for (let i = headerIndex + 1; i < matrix.length; i++) {
    const row = matrix[i];
    const date = normalizeDateStr(row[dateIdx]);
    if (!date) continue;
    const debit = parseMoneyStr(row[debitIdx]);
    const credit = parseMoneyStr(row[creditIdx]);
    if (!debit && !credit) continue;
    const direction = credit ? 'Inflow' : 'Outflow';
    const amount = credit || debit;
    const description = clean(row[descIdx]);
    const reference = clean(row[refIdx]);
    const hint = classifyKotakNarration(description, direction, reference);
    parsed.push({
      id: crypto.randomUUID(),
      bank: defaultBank,
      date,
      valueDate: normalizeDateStr(row[valDateIdx]) || date,
      direction,
      amount,
      statementBalance: balIdx >= 0 ? clean(row[balIdx]).replace(/[₹,\s]/g, '') : undefined,
      reference,
      description,
      beneficiary: hint.beneficiary,
      suggestedHead: hint.suggestedHead,
      suggestedMode: hint.mode,
      reversalFlag: hint.reversalFlag
    });
  }
  return parsed;
}

// Excel can display dates in a locale-specific format even though the cells store numeric serials.
function normalizeWorksheetDates(book, sheet, matrix, headerIndex) {
  const range = XLSX.utils.decode_range(sheet['!ref']);
  const date1904 = Boolean(book.Workbook?.WBProps?.date1904);
  matrix[headerIndex].forEach((header, column) => {
    if (!['date', 'paymentdate', 'transactiondate', 'valuedate'].includes(norm(header))) return;
    for (let index = headerIndex + 1; index < matrix.length; index++) {
      const cell = sheet[XLSX.utils.encode_cell({ r: range.s.r + index, c: range.s.c + column })];
      if (cell?.t !== 'n') continue;
      const date = XLSX.SSF.parse_date_code(cell.v, { date1904 });
      if (date) matrix[index][column] = normalizeDateStr(`${date.y}-${date.m}-${date.d}`);
    }
  });
}

export async function readBankStatementFile(file, defaultBank = 'Kotak') {
  if (file.size > 5 * 1024 * 1024) throw Error('Choose a statement smaller than 5 MB.');
  if (/\.(csv|tsv)$/i.test(file.name)) {
    const matrix = parseCsvMatrix(await file.text());
    return isKotakMatrix(matrix) ? parseKotakStatementMatrix(matrix, defaultBank) : parseStandardStatementMatrix(matrix, defaultBank);
  }
  if (!/\.xlsx?$/i.test(file.name)) throw Error('Choose a CSV, XLS or XLSX statement.');
  const book = XLSX.read(await file.arrayBuffer(), { type: 'array', cellDates: false, sheetRows: 10001 });
  for (const name of book.SheetNames) {
    const sheet = book.Sheets[name];
    if (!sheet['!ref']) continue;
    const matrix = XLSX.utils.sheet_to_json(sheet, { header: 1, defval: '', raw: false });
    const headerIndex = matrix.findIndex(row => isKotakHeader(row) || isStandardStatementHeader(row));
    if (headerIndex < 0) continue;
    normalizeWorksheetDates(book, sheet, matrix, headerIndex);
    const parse = isKotakHeader(matrix[headerIndex]) ? parseKotakStatementMatrix : parseStandardStatementMatrix;
    const rows = parse(matrix, defaultBank);
    if (rows.length) return rows;
  }
  throw Error('No valid Kotak or Date/Debit/Credit statement sheet found.');
}

function normalizeTemplateDate(value, monthFirst) {
  const slashDate = clean(value).match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:\s+\d{1,2}:\d{2}.*)?$/);
  const date = monthFirst && slashDate
    ? normalizeDateStr(`${slashDate[2]}/${slashDate[1]}/${slashDate[3]}`)
    : normalizeDateStr(value);
  const parsed = new Date(date);
  return Number.isFinite(+parsed) && parsed.toISOString().slice(0, 10) === date ? date : '';
}

function isTransactionHeader(row) {
  const headers = row.map(norm);
  return headers.some(value => ['paymentdate', 'date'].includes(value)) &&
    headers.some(value => ['debitcredit', 'direction', 'pleaseselect'].includes(value));
}

export async function readDebitCreditImportFile(file, heads = []) {
  if (file.size > 5 * 1024 * 1024) throw Error('Use a file below 5 MB.');
  let matrix;
  if (/\.csv$/i.test(file.name)) {
    matrix = parseCsvMatrix(await file.text());
  } else if (/\.xlsx?$/i.test(file.name)) {
    const book = XLSX.read(await file.arrayBuffer(), { type: 'array', cellDates: false, sheetRows: 10001 });
    const sheet = book.SheetNames.map(name => {
      const worksheet = book.Sheets[name];
      return { worksheet, rows: XLSX.utils.sheet_to_json(worksheet, { header: 1, defval: '', raw: false }) };
    }).find(({ rows }) => isKotakMatrix(rows) || rows.some(isTransactionHeader));
    if (!sheet) throw Error('No Debit / Credit or Kotak statement worksheet found.');
    matrix = sheet.rows;
    normalizeWorksheetDates(book, sheet.worksheet, matrix, matrix.findIndex(row => isKotakHeader(row) || isTransactionHeader(row)));
  } else {
    throw Error('Choose CSV, XLS or XLSX.');
  }

  // Allow direct upload of raw Kotak statement CSVs inside Debit / Credit as well!
  if (isKotakMatrix(matrix)) {
    const kotakRows = parseKotakStatementMatrix(matrix, 'Kotak');
    return {
      sourceType: 'kotak',
      rows: kotakRows.map(k => ({
        id: crypto.randomUUID(),
        date: k.date,
        valueDate: k.valueDate,
        entryType: k.entryType || 'Payment',
        fromAccount: k.entryType === 'Contra' ? (k.direction === 'Inflow' ? 'Cash' : 'Kotak') : '',
        toAccount: k.toAccount || '',
        direction: k.direction,
        bank: 'Kotak',
        paymentMode: k.suggestedMode || 'UPI',
        amount: k.amount,
        head: k.suggestedHead || '',
        beneficiary: k.beneficiary || '',
        projectName: '',
        billNumber: '',
        reference: k.reference || '',
        description: k.description || '',
        paymentType: '',
        attachmentUrl: '',
        selected: !k.reversalFlag,
        reversalFlag: k.reversalFlag
      }))
    };
  }

  const headerIndex = matrix.findIndex(
    row => row.some(v => ['debitcredit', 'direction', 'pleaseselect'].includes(norm(v))) && row.some(v => ['paymentdate', 'date'].includes(norm(v)))
  );
  if (headerIndex < 0) {
    throw Error('No valid transaction header row found. Download the Debit/Credit template or upload a raw Kotak CSV.');
  }
  const headers = matrix[headerIndex].map(norm);
  // Sheets exports the Enlighten template using month/day/year. Legacy Retina
  // templates and raw Kotak statements retain their own date conventions.
  const monthFirst = headers.includes('timestamp') && headers.includes('emailaddress');
  const headLookup = new Map();
  for (const [head] of heads) {
    const key = norm(head);
    if (headLookup.has(key) && headLookup.get(key) !== head) headLookup.set(key, null);
    else headLookup.set(key, head);
  }
  const rows = [];
  for (let i = headerIndex + 1; i < matrix.length; i++) {
    const cells = matrix[i];
    if (!cells.some(c => clean(c))) continue;
    const get = names => {
      for (const n of names) {
        const idx = headers.indexOf(norm(n));
        if (idx >= 0 && clean(cells[idx])) return clean(cells[idx]);
      }
      return '';
    };
    const type = get(['Debit / Credit', 'Direction', 'Please Select']);
    if (!type) continue;
    const isContra = /^contra$/i.test(type);
    const direction = /^(credit|inflow)$/i.test(type) ? 'Inflow' : 'Outflow';
    const date = normalizeTemplateDate(get(['Payment Date', 'Date']), monthFirst);
    const amount = parseMoneyStr(get(['Amount']));
    const rawHead = get(['Payment Head', 'Ledger Head', 'Payment Subhead']);
    const exactHead = heads.find(([name]) => name === rawHead)?.[0];
    const head = exactHead || headLookup.get(norm(rawHead)) || rawHead;
    const mode = get(['Mode of Payment', 'Payment Mode']) || 'UPI';
    const bank = /^cash$/i.test(mode) ? 'Cash' : get(['Bank / Cash Account', 'Account', 'Bank']) || 'Kotak';
    rows.push({
      id: crypto.randomUUID(),
      date,
      valueDate: date,
      entryType: isContra ? 'Contra' : 'Payment',
      fromAccount: get(['From Account']) || (isContra ? '' : 'Kotak'),
      toAccount: get(['To Account']) || (isContra ? '' : 'Cash'),
      direction,
      bank,
      paymentMode: mode,
      amount,
      head: isContra ? '' : head,
      beneficiary: get(['Party / Individual', 'Party', 'Beneficiary']),
      projectName: get(['Project Name', 'Project']),
      billNumber: get(['Bill Number', 'Bill No.', 'Invoice No.']),
      reference: get(['UTR / Reference', 'Reference', 'UTR']),
      description: get(['Narration', 'Description']),
      paymentType: get(['Payment Type']),
      attachmentUrl: get(['Attachment', 'Attachment URL']),
      selected: true
    });
  }
  return { sourceType: 'template', rows };
}

const TRANSACTION_TEMPLATE_HEADERS = ['Timestamp','Debit / Credit','Project Name','Payment Date','Mode of Payment','Amount','Attachment','Payment Head','Narration','Email Address','Party / Individual','Bill Number','Payment Type','From Account','To Account'];

export function downloadDebitCreditTemplate(format = 'csv') {
  if (format === 'csv') {
    const content = '\uFEFF' + TRANSACTION_TEMPLATE_HEADERS.map(header => `"${header}"`).join(',');
    const url = URL.createObjectURL(new Blob([content], { type: 'text/csv;charset=utf-8' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = 'Retina_Debit_Credit_Template.csv';
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    return;
  }
  const book = XLSX.utils.book_new();
  const sheet = XLSX.utils.aoa_to_sheet([TRANSACTION_TEMPLATE_HEADERS]);
  sheet['!cols'] = TRANSACTION_TEMPLATE_HEADERS.map(h => ({ wch: Math.max(18, h.length + 3) }));
  XLSX.utils.book_append_sheet(book, sheet, 'Debit Credit');
  XLSX.writeFile(book, `Retina_Debit_Credit_Template.${format}`, { bookType: format === 'xls' ? 'biff8' : 'xlsx' });
}

export async function readDebtorLedgerFile(file) {
  if (file.size > 5 * 1024 * 1024) throw Error('Choose a file under 5 MB.');
  let matrix;
  if (/\.csv$/i.test(file.name)) {
    matrix = parseCsvMatrix(await file.text());
  } else if (/\.xlsx?$/i.test(file.name)) {
    const book = XLSX.read(await file.arrayBuffer(), { type: 'array', cellDates: false, sheetRows: 5000 });
    const first = book.Sheets[book.SheetNames[0]];
    matrix = XLSX.utils.sheet_to_json(first, { header: 1, defval: '', raw: false });
  } else {
    throw Error('Choose CSV, XLS or XLSX.');
  }
  const firstTitle = clean(matrix[0]?.[0] || '').replace(/\s*-\s*Consolidated Ledger$/i, '');
  const partyFallback = firstTitle || clean(file.name.replace(/\.[^.]+$/, ''));
  const rows = [];
  let sectionCategory = 'Product';
  for (let i = 0; i < matrix.length; i++) {
    const row = matrix[i].map(clean);
    if (!row.some(Boolean)) continue;
    if (/furniture/i.test(row[0]) && !row[1]) {
      sectionCategory = 'Furniture Product';
      continue;
    }
    if (/^(date|total|received|debit balance|summary|grand total|ledger)$/i.test(row[0])) continue;
    const date = normalizeDateStr(row[0]);
    if (!date && !row[1]) continue;
    const bankAmount = parseMoneyStr(row[2]) || '0';
    const secondColText = clean(row[3]);
    const cashAmount = /^\d|₹/.test(secondColText) ? parseMoneyStr(secondColText) || '0' : '0';
    const totalCol = parseMoneyStr(row[4]);
    const freightAmount = parseMoneyStr(row[5]) || '0';
    if (!Number(bankAmount) && !Number(cashAmount) && !Number(totalCol) && !Number(freightAmount)) continue;
    rows.push({
      id: crypto.randomUUID(),
      partyName: partyFallback,
      date: date || new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Kolkata' }),
      billNo: row[1] || 'Estimate',
      category: row[6] || sectionCategory,
      bankAmount: Number(bankAmount) ? bankAmount : (totalCol || '0'),
      cashAmount,
      freightAmount,
      receivedBank: '0',
      receivedCash: '0',
      rateDiff: '0',
      notes: /^\d|₹/.test(secondColText) ? '' : secondColText
    });
  }
  return { partyName: partyFallback, rows };
}

export async function readChartOfAccountsFile(file) {
  let matrix;
  if (/\.csv$/i.test(file.name)) {
    matrix = parseCsvMatrix(await file.text());
  } else if (/\.xlsx?$/i.test(file.name)) {
    const book = XLSX.read(await file.arrayBuffer(), { type: 'array', cellDates: false, sheetRows: 2000 });
    matrix = XLSX.utils.sheet_to_json(book.Sheets[book.SheetNames[0]], { header: 1, defval: '', raw: false });
  } else {
    throw Error('Choose CSV, XLS or XLSX.');
  }
  const hIdx = matrix.findIndex(r => r.some(c => /head|account/i.test(c)) && r.some(c => /type|category/i.test(c)));
  if (hIdx < 0) throw Error('Include Type and Head columns (optional Sub-head column).');
  const h = matrix[hIdx].map(norm);
  const headIdx = h.findIndex(v => v.includes('head') || v.includes('account'));
  const typeIdx = h.findIndex(v => v.includes('type') || v.includes('category'));
  const subIdx = h.findIndex(v => v.includes('sub'));
  const typeMap = t => {
    const s = clean(t).toLowerCase();
    if (/direct/.test(s)) return 'Direct expense';
    if (/expense|cogs|cost/.test(s)) return 'Expense';
    if (/rev|income|sales/.test(s)) return 'Revenue';
    if (/liab|payable/.test(s)) return 'Liability';
    if (/equit|capital|drawing/.test(s)) return 'Equity';
    return 'Asset';
  };
  return matrix
    .slice(hIdx + 1)
    .map(r => [clean(r[headIdx]), typeMap(r[typeIdx]), subIdx >= 0 ? clean(r[subIdx]) : ''])
    .filter(([name]) => Boolean(name));
}
