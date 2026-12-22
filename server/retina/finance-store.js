import { businessDate } from './business-date.js';
import { digest, HttpError, same, schema } from './database.js';

const clean = value=>String(value ?? '').trim();
const blank=value=>clean(value)||null;
const minor=value=>{
  const parsed=Number(value ?? 0);
  if (!Number.isSafeInteger(parsed) || parsed<0) throw new HttpError(400,'Invalid minor-unit amount.');
  return parsed;
};
const headUsage={'accounts receivable':'receivable','accounts payable':'payable',cash:'cash',kotak:'bank'};

export async function accountHead(tx,name,usage) {
  const result=await tx.query(`SELECT id FROM ${schema}.account_heads WHERE lower(name)=lower($1)
    AND active AND ($2::text IS NULL OR system_usage=$2) LIMIT 2`,[name,usage || null]);
  if (result.rows.length!==1) throw new HttpError(409,'An approved account head is required for this posting.');
  return result.rows[0].id;
}

async function party(tx,existingId,label,gstin) {
  if (existingId) return existingId;
  const name=clean(label);
  if (!name) throw new HttpError(400,'The journal requires a customer or party.');
  const id='runtime-party:'+digest(name.toLowerCase()).slice(0,32);
  await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[id]);
  const {rows}=await tx.query(`SELECT id,gstin FROM ${schema}.parties WHERE lower(btrim(name))=lower($1) LIMIT 2`,[name]);
  if (rows.length>1 || (gstin && rows[0]?.gstin && rows[0].gstin.toUpperCase()!==gstin.toUpperCase())) {
    throw new HttpError(409,'The billing name or GST identifier matches conflicting party records.');
  }
  if (rows[0]) return rows[0].id;
  await tx.query(`INSERT INTO ${schema}.parties(id,name,kind,gstin) VALUES($1,$2,'Customer',$3)`,[id,name,blank(gstin)]);
  return id;
}

export async function writeJournal(tx,{id,reference,date,currency,kind,actor,description},postings) {
  const entries=postings.filter(row=>row.debit || row.credit);
  if (entries.length<2 || entries.reduce((sum,line)=>sum+BigInt(line.debit || 0)-BigInt(line.credit || 0),0n)!==0n) {
    throw new HttpError(409,'Posting must be balanced before saving.');
  }
  await tx.query(`INSERT INTO ${schema}.journal_entries(id,reference,entry_date,currency,kind,description,actor)
    VALUES($1,$2,$3,$4,$5,$6,$7)`,[id,blank(reference),date,currency,kind,blank(description),actor]);
  await tx.query(`INSERT INTO ${schema}.journal_postings(id,journal_id,account_id,party_id,debit_minor,credit_minor)
    SELECT $1||':'||ord::text,$1,x->>'account',x->>'party',coalesce((x->>'debit')::bigint,0),coalesce((x->>'credit')::bigint,0)
    FROM jsonb_array_elements($2::jsonb) WITH ORDINALITY AS rows(x,ord)`,
  [id,JSON.stringify(entries)]);
  await tx.query(`UPDATE ${schema}.journal_entries SET posted=true WHERE id=$1`,[id]);
}

function taxGroups(invoice) {
  const groups=new Map();
  for (const line of invoice.lines || []) {
    const hsn=clean(line.hsn);
    if (!hsn) throw new HttpError(409,'A tax invoice requires an HSN on every line.');
    const unit=minor(line.cents);
    const quantity=Number(line.count);
    if (!Number.isFinite(quantity)||quantity<=0) throw new HttpError(400,'Invoice quantity is invalid.');
    const lineSubtotal=minor(Math.round(unit*quantity));
    groups.set(hsn,minor((groups.get(hsn)||0)+lineSubtotal));
  }
  if (!['local','interstate'].includes(invoice.gstMode)) throw new HttpError(409,'Select GST treatment before issuing.');
  const rates=invoice.gstMode==='local' ? [['Output CGST',9],['Output SGST',9]] : [['Output IGST',18]];
  return rates.map(([name,rate])=>[name,[...groups.values()].reduce((total,base)=>total+Math.round(base*rate/100),0)]);
}

const profile = async (tx,id)=>(await tx.query(`SELECT * FROM ${schema}.invoices WHERE id=$1 FOR UPDATE`,[id])).rows[0];

export async function updateInvoice(tx,invoice,action,actor,currency) {
  if (!invoice?.id) return;
  let row=await profile(tx,invoice.id);
  const previousIssued=row?.status==='Issued';
  if (!row) {
    const customer = clean(invoice.customerName || invoice.customer || invoice.project);
    const partyId=customer ? await party(tx,null,customer,invoice.customerGstin) : null;
    await tx.query(`INSERT INTO ${schema}.invoices(id,number,party_id,currency,status,gst_mode,customer_label,subtotal_minor,total_minor,historical_advance_minor)
     VALUES($1,$2,$3,$4,'Draft',$5,$6,$7,$8,$9)`,[invoice.id,clean(invoice.number || invoice.id),partyId,currency,
      blank(invoice.gstMode),blank(customer),invoice.subtotalCents ?? null,invoice.totalCents ?? null,minor(invoice.advanceCents)]);
    row=await profile(tx,invoice.id);
    for (const [index,line] of (invoice.lines || []).entries()) {
      await tx.query(`INSERT INTO ${schema}.invoice_lines(id,invoice_id,sku,description,quantity,hsn,unit,unit_price_minor)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8)`,
      ['runtime-line:'+digest([invoice.id,index]).slice(0,40),invoice.id,blank(line.sku || line.code),blank(line.name),
        line.count,blank(line.hsn),blank(line.unit),line.cents ?? null]);
    }
  }
  if (action!=='invoiceIssue' || previousIssued) return;
  const account=await accountHead(tx,'Accounts Receivable','receivable');
  const subtotal=minor(invoice.subtotalCents);
  const total=minor(invoice.totalCents);
  const taxes=taxGroups(invoice);
  if (subtotal+taxes.reduce((sum,[,value])=>sum+value,0)!==total || total===0) throw new HttpError(409,'Invoice and GST totals do not reconcile.');
  const partyId=await party(tx,row.party_id,invoice.customerName || invoice.project,invoice.customerGstin);
  const revenue=await accountHead(tx,process.env.RETINA_INVOICE_REVENUE_HEAD || 'Luminaire Sales');
  const postings=[{account,party:partyId,debit:total},{account:revenue,credit:subtotal}];
  for (const [name,value] of taxes) if (value) postings.push({account:await accountHead(tx,name),credit:value});
  const journal='runtime-invoice:'+invoice.id;
  const issueDate=businessDate(new Date(invoice.issuedAt));
  await writeJournal(tx,{id:journal,date:issueDate,reference:row.number,currency,kind:'invoice_issue',actor},postings);
  const advance=minor(invoice.advanceCents);
  if (advance) {
    const liability=await accountHead(tx,process.env.RETINA_ADVANCE_LIABILITY_HEAD || 'Customer Advances');
    const order=clean(invoice.salesOrderRef);
    const evidence=await tx.query(`SELECT 1 FROM ${schema}.journal_entries WHERE id=$1 AND posted`,['runtime-advance:'+order]);
    if (!evidence.rowCount) throw new HttpError(409,'The sales order advance needs an approved journal before invoice issue.');
    await writeJournal(tx,{id:journal+':advance',date:issueDate,reference:row.number,currency,kind:'advance_application',actor},
      [{account:liability,debit:advance},{account,party:partyId,credit:advance}]);
  }
  await tx.query(`UPDATE ${schema}.invoices SET status='Issued',issued_on=$2,issued_at=$3,party_id=$4,
    runtime_receivable_journal_id=$5,posting_enabled=true WHERE id=$1`,[invoice.id,issueDate,invoice.issuedAt,partyId,journal]);
}

export async function postPayment(tx,{invoice,reference,amount,method,actor,date}) {
  const ref=clean(reference);
  const clearing=await accountHead(tx,method==='Cash'?'Cash':(process.env.RETINA_BANK_HEAD || 'Kotak'),method==='Cash'?'cash':'bank');
  const ar=await accountHead(tx,'Accounts Receivable','receivable');
  const id='runtime-payment:'+digest([invoice,ref]).slice(0,48);
  try {
    const result=await tx.query(`SELECT * FROM ${schema}.post_invoice_payment($1,$2,$3,$4,$5,$6,$7,$8)`,
      [id,invoice,ref,minor(amount),date,clearing,ar,actor]);
    return result.rows[0];
  } catch (error) {
    if (['P0001','P0002','23505'].includes(error.code)) throw new HttpError(409,'Invoice balance, reference or historical posting approval prevents payment.');
    throw error;
  }
}

export async function recordAdvance(tx,result,actor,currency) {
  if (!result?.salesOrder?.ref || !result.payment?.cents) return;
  const id='runtime-advance:'+result.salesOrder.ref;
  const exists=await tx.query(`SELECT 1 FROM ${schema}.journal_entries WHERE id=$1`,[id]);
  if (exists.rowCount) return;
  const configured=process.env.RETINA_ADVANCE_CLEARING_HEAD;
  if (!configured) throw new HttpError(503,'Set the approved clearing head for sales advances first.');
  const clearing=await accountHead(tx,configured);
  const liability=await accountHead(tx,process.env.RETINA_ADVANCE_LIABILITY_HEAD || 'Customer Advances');
  const received=minor(result.payment.cents);
  await writeJournal(tx,{id,date:businessDate(new Date(result.payment.receivedAt)),reference:result.payment.reference,currency,kind:'sales_advance',actor},
    [{account:clearing,debit:received},{account:liability,credit:received}]);
}

export async function applyAccountsJournals(tx,previous,next,revision,actor,currency='INR',change={}) {
  const before=new Map((previous.records || []).map(r=>[r.id,r]));
  const after=new Map((next.records || []).map(r=>[r.id,r]));
  const heads=new Map((previous.heads || []).map(row=>[clean(row[0]).toLowerCase(),row]));
  for (const [name,type,group] of next.heads || []) {
    const old=heads.get(clean(name).toLowerCase());
    if (old && same(old,[name,type,group])) continue;
    await tx.query(`INSERT INTO ${schema}.account_heads AS current (id,name,kind,account_group,system_usage)
      VALUES($1,$2,$3,$4,$5) ON CONFLICT(name) DO UPDATE SET kind=excluded.kind,account_group=excluded.account_group,active=true`,
      ['runtime-head:'+digest(clean(name).toLowerCase()).slice(0,32),name,type,blank(group),headUsage[clean(name).toLowerCase()] || null]);
  }
  if (change.type==='saveHead' && change.remove && change.previous) {
    await tx.query(`UPDATE ${schema}.account_heads SET active=false WHERE name=$1 AND system_usage IS NULL`,[change.previous]);
  }
  // Keep the original posted journal and reverse it explicitly on an authorized edit/deletion.
  for (const id of new Set([...before.keys(),...after.keys()])) {
    const old=before.get(id), row=after.get(id);
    if (same(old,row)) continue;
    if (row?.kind==='receipt' && row.invoiceId) throw new HttpError(409,'Use the invoice payment action for a receipt linked to an invoice.');
    if (!(old?.postings?.length || row?.postings?.length)) continue;
    const existing=(await tx.query(`SELECT journal_id FROM ${schema}.api_accounts_journal_links WHERE record_id=$1`,[id])).rows[0];
    if (old?.postings?.some(line=>line.debit || line.credit) && !existing) {
      throw new HttpError(409,'This historical posting needs reconciliation before it can be edited.');
    }
    const revisionKey='runtime-accounts:'+digest([id,revision]).slice(0,44);
    if (existing) {
      const history=await tx.query(`SELECT p.account_id AS account,p.party_id AS party,p.credit_minor::text AS debit,p.debit_minor::text AS credit,
        j.currency FROM ${schema}.journal_postings p JOIN ${schema}.journal_entries j ON j.id=p.journal_id WHERE j.posted AND p.journal_id=$1`,[existing.journal_id]);
      if (history.rows.length<2) throw new HttpError(409,'This historical posting needs reconciliation before reversal.');
      const reversed=history.rows.map(({account,party,debit,credit})=>({account,party,debit:minor(debit),credit:minor(credit)}));
      await writeJournal(tx,{id:revisionKey+':reversal',date:businessDate(),reference:old?.reference || id,
        currency:history.rows[0].currency,kind:'accounts_reversal',actor},reversed);
      await tx.query(`DELETE FROM ${schema}.api_accounts_journal_links WHERE record_id=$1`,[id]);
    }
    if (!row?.postings?.some(line=>line.debit || line.credit)) continue;
    const label=blank(row.partyName || row.client || row.beneficiary);
    const postings=[];
    for (const line of row.postings) {
      const debit=minor(line.debit),credit=minor(line.credit);
      if (!debit && !credit) continue;
      const usage=headUsage[clean(line.head).toLowerCase()];
      postings.push({account:await accountHead(tx,line.head),debit,credit,
        party:label && ['receivable','payable'].includes(usage) ? await party(tx,null,label) : null});
    }
    await writeJournal(tx,{id:revisionKey,date:row.date,reference:row.reference,currency,
      kind:row.entryType==='Contra'||row.mode==='contra'?'contra':row.kind,actor,description:row.description},postings);
    await tx.query(`INSERT INTO ${schema}.api_accounts_journal_links(record_id,journal_id) VALUES($1,$2)`,[id,revisionKey]);
  }
  const changed=[...after.values()].filter(row=>!same(before.get(row.id),row));
  for (const row of changed.filter(r=>r.kind==='partyProfile')) {
    await tx.query(`INSERT INTO ${schema}.parties(id,name,kind,gstin,email,phone,address) VALUES($1,$2,$3,$4,$5,$6,$7)
      ON CONFLICT(id) DO UPDATE SET name=excluded.name,kind=excluded.kind,gstin=excluded.gstin,email=excluded.email,
        phone=excluded.phone,address=excluded.address`,[row.id,row.name,blank(row.partyType),blank(row.gstin),blank(row.contactEmail),
      blank(row.phone),blank(row.address)]);
  }
  for (const row of changed.filter(r=>r.kind==='statement')) {
    const account=await accountHead(tx,row.bank);
    const signature=digest([account,row.date,row.direction,row.amount,clean(row.reference).toLowerCase(),clean(row.description).toLowerCase()]);
    await tx.query(`INSERT INTO ${schema}.bank_statement_lines(id,account_id,transaction_date,reference,description,amount_minor,
      balance_minor,direction,source_fingerprint) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT(id) DO NOTHING`,
    [row.id,account,row.date,blank(row.reference),blank(row.description),row.amount,row.statementBalance ?? null,row.direction,signature]);
  }
  for (const row of changed.filter(r=>r.kind==='reconciliation')) {
    await tx.query(`DELETE FROM ${schema}.api_retired_entities WHERE table_name='bank_reconciliations' AND record_id=$1 AND revision<=$2`,[row.id,revision]);
    const current=await tx.query(`SELECT journal_id FROM ${schema}.api_accounts_journal_links WHERE record_id=$1`,[row.id]);
    await tx.query(`INSERT INTO ${schema}.bank_reconciliations(id,statement_line_id,journal_id,mode,reference,matched_amount_minor)
      VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(id) DO UPDATE SET journal_id=excluded.journal_id,mode=excluded.mode,
      reference=excluded.reference,matched_amount_minor=excluded.matched_amount_minor`,[row.id,row.statementId,
      current.rows[0]?.journal_id || null,blank(row.mode),blank(row.reference),row.amount ?? null]);
    await tx.query(`DELETE FROM ${schema}.bank_reconciliation_matches WHERE reconciliation_id=$1`,[row.id]);
    for (const recordId of new Set(row.matchIds || [])) {
      await tx.query(`INSERT INTO ${schema}.bank_reconciliation_matches(id,reconciliation_id,journal_id)
        SELECT $1,$2,journal_id FROM ${schema}.api_accounts_journal_links WHERE record_id=$3 ON CONFLICT DO NOTHING`,
      ['runtime-bank-match:'+digest([row.id,recordId]).slice(0,32),row.id,recordId]);
    }
  }
  for (const row of before.values()) if (!after.has(row.id) && ['partyProfile','reconciliation'].includes(row.kind)) {
    const table=row.kind==='partyProfile'?'parties':'bank_reconciliations';
    await tx.query(`INSERT INTO ${schema}.api_retired_entities(table_name,record_id,revision) VALUES($1,$2,$3)
      ON CONFLICT(table_name,record_id) DO UPDATE SET revision=excluded.revision`,[table,row.id,revision]);
  }
}

export async function displayPayments(db) {
  const {rows}=await db.query(`SELECT p.id,p.invoice_id AS "invoiceId",p.received_on::text AS date,p.reference,
     p.amount_minor::text AS amount,h.name AS bank,a.name AS client
    FROM ${schema}.invoice_payments p JOIN ${schema}.invoices i ON i.id=p.invoice_id
    JOIN ${schema}.account_heads h ON h.id=p.clearing_account_id LEFT JOIN ${schema}.parties a ON a.id=i.party_id
    ORDER BY p.received_on,p.id`);
  return rows.map(r=>({...r,kind:'receipt',direction:'Inflow',amount:Number(r.amount),
    postings:[{head:r.bank,debit:Number(r.amount),credit:0},{head:'Accounts Receivable',debit:0,credit:Number(r.amount)}]}));
}
