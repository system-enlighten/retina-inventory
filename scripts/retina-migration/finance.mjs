import { clean, date, generatedId, hash, integer, key, list, text } from './common.mjs';
import { register, relation } from './operations.mjs';

const normalized = value => text(value).replace(/\s+/g,' ').toLowerCase();
const accountKinds = { cash:'cash',kotak:'bank','accounts receivable':'receivable','accounts payable':'payable' };
const email = value => text(value).toLowerCase();
const emp = (ctx,value) => ctx.has('employees',email(value)) ? email(value) : null;
const id = (v,s,namespace) => text(v.id) || generatedId(namespace,s);
const kindOf = record => record.entryType === 'Contra' || record.mode === 'contra' ? 'contra' : record.kind;
const amount = row => integer(row.amount);

export function financeMasters(ctx) {
  const data = ctx.accounts || {};
  ctx.heads = new Map();
  ctx.partyNames = new Map();
  for (const [i,value] of list(data.heads).entries()) {
    const [name,kind,group] = Array.isArray(value) ? value : [value.name || value.head,value.type || value.kind,value.group || value.subhead];
    const s = key('accounts','head',i);
    const nameKey = normalized(name);
    if (!nameKey || !kind || ctx.heads.has(nameKey)) {
      ctx.issue('accounts','blocked','invalid-or-duplicate-head',s,'Account head is missing a type/name or duplicates another normalized name.');
      continue;
    }
    const headId = text(value.id) || generatedId('head',nameKey);
    ctx.heads.set(nameKey,ctx.entity('account_heads',{
      id:headId,code:clean(value.code),name:text(name),kind:text(kind),account_group:clean(group),
      system_usage:accountKinds[nameKey] || null,
    },s,'accounts'));
  }
  register(ctx,data,'accounts','records','accounts',(v,s)=>{
    if (v.kind !== 'partyProfile') return;
    const party = ctx.entity('parties',{id:text(v.id),name:text(v.name),kind:clean(v.partyType),
      gstin:clean(v.gstin),email:clean(v.contactEmail),phone:clean(v.phone),address:clean(v.address)},s,'accounts');
    if (!party) return;
    for (const label of [v.name,...list(v.aliases)]) {
      const name = normalized(label);
      const existing = ctx.partyNames.get(name);
      if (existing && existing !== party) {
        ctx.partyNames.set(name,false);
        ctx.issue('accounts','blocked','ambiguous-party-alias',s,'A party name or alias identifies more than one record.');
      } else if (name && existing !== false) ctx.partyNames.set(name,party);
    }
  });
}

export function partyFor(ctx,v) {
  const party = text(v.partyId);
  if (party && ctx.has('parties',party)) return party;
  const labels = [v.partyName,v.client,v.customerName,v.customer,v.beneficiary];
  const matches = new Set(labels.map(label=>ctx.partyNames.get(normalized(label))).filter(Boolean));
  return matches.size === 1 ? [...matches][0] : null;
}

export function finance(ctx) {
  const source = ctx.accounts || {};
  const records = (name,fn) => register(ctx,source,'accounts',name,'accounts',fn);
  const head = name => ctx.heads.get(normalized(name)) || null;
  const add = (table,row,s) => ctx.entity(table,row,s,'accounts');
  records('records',(v,s)=>{
    const recordId = text(v.id);
    if (!recordId) throw Error('Missing accounts record ID');
    ctx.accountsRecords.push({ sourceKey:s,value:v });
    const postings = list(v.postings);
    if (!postings.length) {
      if (['opening','receipt','payroll','transaction'].includes(v.kind) && BigInt(amount(v) || '0') !== 0n) {
        ctx.issue('accounts','blocked','missing-historical-postings',s,'A monetary record has no historical postings. No journal was synthesized.');
      }
      return;
    }
    let net = 0n;
    const lines = postings.map((line,index)=>{
      const debit = BigInt(integer(line.debit) || 0);
      const credit = BigInt(integer(line.credit) || 0);
      net += debit-credit;
      const account = head(line.head);
      if (!account || debit < 0n || credit < 0n || (debit>0n && credit>0n)) return null;
      const party = normalized(line.head) === 'accounts receivable' || normalized(line.head) === 'accounts payable'
        ? partyFor(ctx,v) : null;
      return { id:text(line.id) || generatedId('posting',recordId,index),journal_id:recordId,account_id:account,
        party_id:party,debit_minor:debit.toString(),credit_minor:credit.toString() };
    }).filter(line=>!line || line.debit_minor !== '0' || line.credit_minor !== '0');
    if (net !== 0n || lines.includes(null) || lines.length < 2) {
      ctx.issue('accounts','blocked','historical-journal-conflict',s,'Postings are unbalanced, invalid, or reference an unrecognized account. Original postings retained unchanged.');
      return;
    }
    const journal = add('journal_entries',{id:recordId,reference:clean(v.reference),entry_date:date(v.date),
      currency:text(v.currency || ctx.production.currency || 'INR').toUpperCase(),
      kind:kindOf(v),description:clean(v.description),actor:clean(v.createdBy)},s);
    if (journal) {
      for (const line of lines) add('journal_postings',line,s);
      ctx.postedJournals.add(journal);
    }
  });
  records('records',(v,s)=>{
    const uid = text(v.id);
    const party = partyFor(ctx,v);
    const journal = ctx.has('journal_entries',uid) ? uid : null;
    const project = v.projectId ? relation(ctx,'projects',v.projectId,s,'accounts') : null;
    const received = date(v.date);
    if (v.kind === 'statement') {
      const account = head(v.bank);
      if (!account) ctx.issue('accounts','blocked','statement-account-not-mapped',s,'Statement bank name has no account head.');
      add('bank_statement_lines',{ id:uid,account_id:account,transaction_date:received,reference:clean(v.reference),
        description:clean(v.description),amount_minor:amount(v),balance_minor:integer(v.statementBalance),direction:clean(v.direction),
        source_fingerprint:hash([account,received,v.direction,v.amount,normalized(v.reference),normalized(v.description)]) },s);
    } else if (v.kind === 'reconciliation') {
      const exists = ctx.accountsRecords.some(r=>r.value.id===v.statementId && r.value.kind==='statement');
      const statement = exists ? v.statementId : relation(ctx,'bank_statement_lines',v.statementId,s,'accounts');
      add('bank_reconciliations',{id:uid,statement_line_id:statement,journal_id:journal,
        mode:clean(v.mode),reference:clean(v.reference),matched_amount_minor:amount(v)},s);
      for (const matched of new Set(list(v.matchIds))) {
        const entry = relation(ctx,'journal_entries',matched,s,'accounts');
        if (entry) add('bank_reconciliation_matches',{id:key(uid,entry),reconciliation_id:uid,journal_id:entry},s);
      }
    } else if (v.kind === 'receipt' || v.kind === 'debtorEntry' || v.kind === 'opening') {
      const invoice = relation(ctx,'invoices',v.invoiceId,s,'accounts');
      add('party_ledger_evidence',{id:uid,party_id:party,invoice_id:invoice,journal_id:journal,evidence_kind:v.kind,
        reference:clean(v.reference || v.billNumber),evidence_date:received,amount_minor:amount(v),
        legacy_party_label:clean(v.partyName || v.client || v.beneficiary)},s);
      if (v.kind === 'receipt' && invoice) {
        linkInvoiceReceipt(ctx,v,s,invoice,uid,journal);
      }
    } else if (v.kind === 'payroll') {
      add('payroll_entries',{id:uid,employee_id:emp(ctx,v.employeeId),journal_id:journal,payment_date:received,
        gross_minor:integer(v.gross),earned_minor:integer(v.earned),overtime_minor:integer(v.overtime),allowances_minor:integer(v.allowances),
        deductions_minor:integer(v.deductions),advance_minor:integer(v.advance),net_minor:amount(v)},s);
    } else if (v.kind === 'gstFiling') {
      add('gst_filings',{id:uid,period:clean(v.period),filing_type:clean(v.returnType),filed_on:received,reference:clean(v.reference)},s);
    } else if (v.kind === 'milestone') {
      add('billing_milestones',{id:uid,project_id:project,party_id:party,name:clean(v.description),due_on:received,amount_minor:amount(v)},s);
    } else if (v.kind === 'billingProfile') {
      add('billing_profiles',{id:uid,project_id:project,party_id:party,customer_label:clean(v.client),gstin:clean(v.gstin)},s);
    } else if (!['partyProfile','transaction'].includes(v.kind)) {
      ctx.issue('accounts','review','unclassified-account-record',s,'An unrecognized record kind was preserved in raw evidence.');
    }
    if (v.attachmentUrl && journal) {
      const attachment = ctx.attachment(v.attachmentUrl,s);
      if (attachment) add('attachment_links',{id:generatedId('journal-attachment',uid,attachment),attachment_id:attachment,journal_id:journal},s);
    }
  });
  for (const group of ['recurringTasks','manualTasks']) records(group,(v,s)=>add('account_tasks',{
    id:id(v,s,'account-task'),assignee_id:emp(ctx,v.assigneeId || v.ownerId),title:clean(v.title),kind:group,state:clean(v.status),
    due_on:date(v.dueDate || v.due),schedule:v,
  },s));
  for (const group of ['attendance','holidays','machinePunches','attendanceEntries']) records(group,(v,s)=>{
    const recordId = id(v,s,'attendance');
    if (group === 'attendance') add('studio_days',{id:recordId,employee_id:emp(ctx,v.userEmail || v.employeeId),day:date(v.day || v.date),
      check_in:clean(v.checkIn),check_out:clean(v.checkOut),note:clean(v.notes)},s);
    else add('attendance_entries',{id:recordId,employee_id:emp(ctx,v.employeeId || v.userEmail),day:date(v.date || v.day),
      kind:group,status:clean(v.kind || v.status),source_time:clean(v.time || v.checkIn),note:clean(v.name || v.details)},s);
  });
  const settings = source.recurringSettings;
  if (settings) add('accounts_settings',{id:'retina-accounts',owner_id:emp(ctx,settings.ownerId),gstin:clean(settings.gstin),
    gst_frequency:clean(settings.gstFrequency),configuration:settings},'accounts-settings');
}

function linkInvoiceReceipt(ctx,v,s,invoice,uid,journal) {
  const observed = ctx.invoiceEvidence.get(invoice);
  const amountMinor = amount(v);
  const rule = ctx.policy.invoiceReceipts?.[uid];
  let reference = clean(v.reference);
  if (rule?.disposition === 'matched' && text(rule.reason)) reference = clean(rule.invoicePaymentReference);
  const match = observed?.payments.find(p=>p.reference && p.reference===reference);
  let disposition;
  let paymentId = null;
  let reason;
  if (rule?.disposition === 'outside_invoice' && text(rule.reason)) {
    disposition = 'outside_invoice';
    reason = text(rule.reason);
  } else if (match && match.amount_minor===amountMinor &&
    !ctx.rows('invoice_receipt_evidence_links').some(row=>row.historical_payment_id===match.id)) {
    disposition = 'matched';
    paymentId = match.id;
    reason = text(rule?.reason) || 'Exact invoice, reference and amount match';
  } else if (!match && rule?.disposition === 'counted' && text(rule.reason) && reference && journal &&
             observed?.total!==null && observed && amountMinor!==null && BigInt(amountMinor)>0n) {
    const nextReceived = BigInt(observed.received)+BigInt(amountMinor);
    if (nextReceived <= BigInt(observed.total)) {
      paymentId = generatedId('historical-account-receipt',invoice,uid);
      const payment = {id:paymentId,reference,invoice_id:invoice,amount_minor:amountMinor,source_kind:'approved-accounts-receipt',method:clean(v.bank)};
      ctx.entity('historical_invoice_payments',payment,s,'accounts');
      observed.payments.push(payment);
      observed.received = nextReceived.toString();
      observed.outstanding = (BigInt(observed.total)-nextReceived).toString();
      disposition = 'counted';
      reason = text(rule.reason);
    }
  }
  if (!disposition) {
    ctx.issue('accounts','blocked',match ? 'receipt-amount-or-duplicate-conflict' : 'receipt-link-unresolved',s,
      'Accounts receipt has no unique matching invoice payment or approved disposition. No amount was inferred.');
    return;
  }
  ctx.entity('invoice_receipt_evidence_links',{id:uid,invoice_id:invoice,evidence_id:uid,historical_payment_id:paymentId,
    disposition,decision_note:reason},s,'accounts');
}
