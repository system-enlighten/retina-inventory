import { clean, date, decimal, generatedId, instant, integer, key, list, minor, present, text } from './common.mjs';
import { col, fromRegister, rawCol, tabular } from './snapshot.mjs';
import { knownStock, lookupItem } from './catalog-stock.mjs';

const id = v => text(v?.id);
const occurred = v => v && text(v).includes('T') ? instant(v) : null;
const employee = (ctx,email) => ctx.has('employees',text(email).toLowerCase()) ? text(email).toLowerCase() : null;
const currency = (ctx,value) => text(value || ctx.production.currency || 'INR').toUpperCase();

export function relation(ctx,table,value,s,area = 'data') {
  const target = text(value);
  if (!target) return null;
  if (ctx.has(table,target)) return target;
  ctx.issue(area,'review','unresolved-relationship',s,'A source reference has no normalized target in ' + table + '. Original reference retained in source evidence.');
  return null;
}

export function register(ctx,data,source,name,area,fn) {
  ctx.tryRows(fromRegister(data,name,source),area,({value,index},s) => fn(value,s,index));
}

function recordId(namespace,row,s) { return id(row) || generatedId(namespace,s); }
function nested(parent,name,fn) { list(parent?.[name]).forEach((v,i)=>fn(v,i)); }

export function operations(ctx) {
  const p = ctx.production;
  const records = (name,area,fn) => register(ctx,p,'production',name,area,fn);
  const add = (table,row,s,area) => ctx.entity(table,row,s,area);
  const taxDate = v => date(v.issuedOn || v.issuedAt || v.date);
  const projectRef = (value,s) => relation(ctx,'projects',value,s);
  const purchaseIds = new Map();
  const legacyPoIds = new Map();
  const estimateVersions = new Map();
  const orderIds = new Map();
  const requestIds = new Map();
  const workshop = value => ['industrial workbench','workbench','station'].includes(text(value).toLowerCase());
  if (!ctx.snapshot.workbooks.find(b=>b.roles.includes('supplier')).sheets.some(sh=>sh.properties.title==='Supplier Master')) {
    ctx.issue('purchase','blocked','supplier-tab-missing','Supplier Master','The supplier export lacks the audited source tab.');
  }
  ctx.tryRows(tabular(ctx,'supplier','Supplier Master',3),'purchase',(row,s) => {
    const values = Object.fromEntries(Object.keys(row.fields).map(k => [k,col(row,k)]));
    const name = clean(col(row,'supplier name','supplier','vendor name','company name','name','vendor'));
    if (!name) throw Error('Supplier name header requires verified mapping');
    const code = clean(col(row,'supplier code','supplier id','code','id'));
    add('suppliers',{id:code || generatedId('supplier',s),supplier_code:code,name,contact_name:clean(col(row,'contact person','contact')),
      email:clean(col(row,'email','email id')),phone:clean(col(row,'phone','mobile','contact number')),address:clean(col(row,'address')),
      source_fields:values},s,'purchase');
  });
  for (const kind of ['tables','salesProjects']) records(kind,'manufacturing',(v,s)=>{
    if (workshop(v.kind) || v.recordType === 'station') {
      add('workstations',{id:id(v),name:text(v.name) || id(v),kind:clean(v.kind),capacity:integer(v.capacity)},s,'manufacturing');
    } else {
      add('projects',{id:id(v),name:text(v.name) || id(v),kind:clean(v.kind),address:clean(v.address),
        external_project_id:clean(v.enlightenProjectId),created_at:occurred(v.createdAt)},s,'manufacturing');
      for (const [bucket,purpose] of [['lines','production'],['directLines','direct_dispatch']]) {
        nested(v,bucket,(line,j)=>add('staged_project_lines',{id:recordId('staged-project-line',line,key(v.id,bucket,j)),
          project_id:v.id,item_id:lookupItem(ctx,line.code || line.sku),purpose,raw_sku:clean(line.code || line.sku),
          quantity:decimal(line.count ?? line.qty),circuit:clean(line.circuit),unit:clean(line.unit),recipe_snapshot:line.recipe || null},
        s,'manufacturing'));
      }
    }
  });
  records('engineers','manufacturing',(v,s)=>add('workshop_engineers',{
    id:id(v),employee_id:employee(ctx,v.email),name:text(v.name),role:clean(v.role),
  },s,'manufacturing'));
  records('engineerAttendance','manufacturing',(v,s)=>add('workshop_attendance',{
    id:recordId('engineer-attendance',v,key(v.engineerId,v.date)),engineer_id:v.engineerId,day:date(v.date),
    status:clean(v.status),check_in:clean(v.checkIn),check_out:clean(v.checkOut),
  },s,'manufacturing'));
  records('estimates','sales',(v,s)=>{
    const versions = list(v.versions);
    const name = clean(v.name || versions.at(-1)?.name);
    const ref = text(v.ref || v.number || v.id);
    const q = add('estimates',{id:id(v),number:ref,name,project_id:projectRef(v.projectId || versions.at(-1)?.source?.localProjectId,s),
      created_at:occurred(v.createdAt)},s,'sales');
    if (!q) return;
    const versionRows = versions.length ? versions : Array.isArray(v.items) ? [{...v,revision:v.revision ?? 0}] : [];
    versionRows.forEach((ver,i)=>{
      const revision = integer(ver.revision ?? i);
      const vid = id(ver) && id(ver) !== q ? id(ver) : key(q,revision);
      estimateVersions.set(key(q,revision),add('estimate_versions',{id:vid,estimate_id:q,revision,
        issued_at:occurred(ver.issuedAt),gst_mode:clean(ver.gstMode),source_reference:ver.source || null},s,'sales'));
      nested(ver,'items',(line,j)=>{
        add('estimate_lines',{id:id(line) || generatedId('estimate-line',vid,j),version_id:vid,item_id:lookupItem(ctx,line.sku),
          sku:text(line.sku),name:clean(line.name),quantity:decimal(line.count),unit_price_minor:integer(line.cents),
          unit:clean(line.unit),hsn:clean(line.hsn),length_mm:integer(line.lengthMm || null),circuit:clean(line.circuit),
          floor:clean(line.floor),zone:clean(line.zone),kind:clean(line.kind),configuration_snapshot:line.configuration || null},s,'sales');
      });
    });
    if (v.salesOrder) {
      const order = v.salesOrder;
      const orderId = id(order) || text(order.ref);
      orderIds.set(text(order.ref),orderId);
      const issued = versionRows.find(ver=>text(ver.revision)===text(order.estimateRevision ?? v.payment?.revision));
      add('sales_orders',{id:orderId,number:text(order.ref || orderId),estimate_id:q,
        estimate_version_id:estimateVersions.get(key(q,order.estimateRevision ?? v.payment?.revision)) || null,
        project_id:projectRef(order.projectId || issued?.source?.localProjectId,s),priority:clean(order.priority),
        priority_reason:clean(order.priorityReason),route:clean(order.route),released_at:occurred(order.releasedAt)},s,'sales');
      if (v.payment) add('advances',{id:id(v.payment) || generatedId('advance',q,v.payment.reference),sales_order_id:orderId,
        reference:text(v.payment.reference),currency:currency(ctx,v.payment.currency),amount_minor:integer(v.payment.cents),
        received_at:occurred(v.payment.receivedAt)},s,'accounts');
    }
  });
  records('productionSheets','manufacturing',(v,s)=>{
    const production = add('production_orders',{id:id(v),number:text(v.ref || v.id),project_id:projectRef(v.projectId,s),
      sales_order_id:orderIds.get(text(v.salesOrderRef)) || null,
      estimate_version_id:estimateVersions.get(key(v.estimateId,v.estimateRevision)) || null,status:clean(v.status),
      engineer_id:relation(ctx,'workshop_engineers',v.engineerId,s,'manufacturing'),
      kind:clean(v.kind),created_at:occurred(v.createdAt),material_challan:clean(v.materialChallan),built_at:occurred(v.builtAt)},s,'manufacturing');
    if (!production) return;
    for (const bucket of ['lines','pending']) nested(v,bucket,(line,i)=>{
      const bom = key(line.dish,line.bomRevision);
      add('production_order_lines',{id:id(line) || generatedId('production-line',production,bucket,i),production_order_id:production,
        item_id:lookupItem(ctx,line.code || line.sku),bom_revision_id:ctx.has('bom_revisions',bom) ? bom : null,sku:text(line.code || line.sku),
        quantity:decimal(line.count),circuit:clean(line.circuit),floor:clean(line.floor),zone:clean(line.zone),
        length_mm:integer(line.lengthMm || null),status:bucket,source_snapshot:{ configuration:line.configuration,recipe:line.recipe,bom:line.sourceBOM }},
      s,'manufacturing');
    });
    const bench = text(v.benchId || v.bench);
    const existingBench = ctx.has('workstations',bench) ? bench : ctx.rows('workstations').find(row=>row.name === bench)?.id;
    if (bench && existingBench) add('workbench_assignments',{id:generatedId('bench-assignment',production,existingBench),
      production_order_id:production,workstation_id:existingBench,assigned_at:occurred(v.assignedAt),
      completed_at:occurred(v.builtAt),status:clean(v.status)},s,'manufacturing');
    else if (bench) ctx.issue('manufacturing','review','workbench-reference-unresolved',s,'Workbench label was not resolved to the workstation roster.');
  });
  records('kots','manufacturing',(v,s)=>add('job_cards',{id:recordId('job-card',v,s),
    production_order_id:relation(ctx,'production_orders',v.productionSheetId || v.sheetId,s),workstation_id:relation(ctx,'workstations',v.tableId,s),
    document_number:clean(v.ref || v.number),stage:clean(v.stage),status:clean(v.status),created_at:occurred(v.createdAt || v.sentAt),
    closed_at:occurred(v.closedAt)},s,'manufacturing'));
  records('warehouseIssues','manufacturing',(v,s)=>{
    const issue = add('material_issues',{id:recordId('warehouse-issue',v,s),reference:text(v.ref),
      production_order_id:relation(ctx,'production_orders',v.sheetId,s,'manufacturing'),
      workstation_id:relation(ctx,'workstations',v.benchId,s,'manufacturing'),issued_on:date(v.date)},s,'manufacturing');
    nested(v,'stock',(line,j)=>add('material_issue_lines',{id:recordId('material-issue-line',line,key(issue,j)),issue_id:issue,
      item_id:knownStock(ctx,line.sku),raw_sku:clean(line.sku),quantity:decimal(line.qty),unit:clean(line.unit),location_label:clean(line.location)},
    s,'manufacturing'));
  });
  records('stockOrders','inventory',(v,s)=>{
    const order = add('stock_orders',{id:recordId('stock-order',v,s),reference:clean(v.ref),project_id:projectRef(v.projectId,s),
      status:clean(v.status),created_at:occurred(v.createdAt)},s,'inventory');
    nested(v,'lines',(line,i)=>add('stock_order_lines',{id:recordId('stock-order-line',line,key(s,i)),stock_order_id:order,
      item_id:lookupItem(ctx,line.sku),raw_sku:clean(line.sku),quantity:decimal(line.qty ?? line.quantity ?? line.count),
      unit:clean(line.unit),route:clean(line.route),status:clean(line.status)},s,'inventory'));
  });
  for (const group of ['generalPurchaseRequests','productionPurchaseRequests']) records(group,'purchase',(v,s)=>{
    const req = recordId('purchase-request',v,s);
    requestIds.set(text(v.ref || req),req);
    add('purchase_requests',{id:req,reference:clean(v.ref),production_order_id:relation(ctx,'production_orders',v.sheetId,s),
      item_id:lookupItem(ctx,v.sku),kind:group==='generalPurchaseRequests'?'General':'Production',description:clean(v.name || v.description),
      quantity:decimal(v.qty),unit:clean(v.unit),status:clean(v.status),requested_at:occurred(v.createdAt)},s,'purchase');
    nested(v,'lines',(line,j)=>add('purchase_request_lines',{id:recordId('purchase-request-line',line,key(req,j)),request_id:req,
      item_id:lookupItem(ctx,line.sku),raw_sku:clean(line.sku),quantity:decimal(line.qty ?? line.short ?? line.quantity),unit:clean(line.unit)},s,'purchase'));
  });
  records('purchaseOrders','purchase',(v,s)=>{
    const po = id(v);
    purchaseIds.set(text(v.ref),po);
    add('purchase_orders',{id:po,number:text(v.ref || po),source_namespace:'register',supplier_name:clean(v.supplier),currency:currency(ctx,v.currency),
      status:clean(v.status),created_at:occurred(v.createdAt),released_at:occurred(v.releasedAt)},s,'purchase');
    for (const ref of new Set([v.requestId,...list(v.prRefs)].filter(Boolean))) {
      const request = relation(ctx,'purchase_requests',requestIds.get(ref) || ref,s,'purchase');
      if (request) add('purchase_order_requests',{id:key(po,request),purchase_order_id:po,request_id:request},s,'purchase');
    }
    nested(v,'lines',(line,i)=>add('purchase_order_lines',{id:id(line) || generatedId('po-line',po,i),purchase_order_id:po,
      item_id:lookupItem(ctx,line.sku),raw_sku:clean(line.sku),description:clean(line.name),unit:clean(line.unit),hsn:clean(line.hsn),
      quantity:decimal(line.qty),unit_price_minor:integer(line.cents),supplier_sku:clean(line.supplierSku)},s,'purchase'));
  });
  ctx.tryRows(tabular(ctx,'primary','Purchases'),'purchase',(row,s)=>{
    const ref = text(col(row,'purchase ref'));
    if (!ref || legacyPoIds.has(ref)) throw Error('Missing or duplicate legacy PO');
    const po = generatedId('legacy-purchase',ref);
    legacyPoIds.set(ref,po);
    add('purchase_orders',{id:po,number:ref,source_namespace:'legacy',supplier_name:clean(col(row,'supplier')),
      order_date:date(rawCol(row,'date')),status:clean(col(row,'status'))},s,'purchase');
  });
  ctx.tryRows(tabular(ctx,'primary','Purchase_Items'),'purchase',(row,s)=>{
    const po = legacyPoIds.get(text(col(row,'purchase ref')));
    if (!po) throw Error('Unknown legacy purchase reference');
    const sku = col(row,'sku');
    add('purchase_order_lines',{id:generatedId('legacy-po-line',s),purchase_order_id:po,item_id:lookupItem(ctx,sku),raw_sku:clean(sku),
      quantity:decimal(rawCol(row,'quantity ordered')),legacy_received_qty:decimal(rawCol(row,'quantity received')),unit:clean(col(row,'unit'))},s,'purchase');
  });
  records('generalPurchaseRequests','purchase',(v,s)=>{
    if (!v.bill) return;
    const b = v.bill;
    add('supplier_bills',{id:id(b) || generatedId('general-bill',v.id),request_id:recordId('purchase-request',v,s),
      purchase_order_id:relation(ctx,'purchase_orders',v.orderId,s,'purchase'),invoice_number:clean(b.invoice),
      invoice_date:date(b.date || b.invoiceDate),currency:currency(ctx,b.currency),
      total_minor:minor(b.total ?? b.amount),status:clean(b.paymentStatus || v.status),attachment_id:ctx.attachment(b.attachment,s)},s,'purchase');
  });
  const receipt = (v,s,status) => {
    const b = v.purchaseReceipt || v;
    const ref = clean(b.po || v.purchaseOrderId);
    const po = purchaseIds.get(ref) || (ctx.has('purchase_orders',ref) ? ref : null);
    const receiptId = recordId('receipt',v,s);
    const item = lookupItem(ctx,v.ingredient || b.sku);
    add('inbound_receipts',{id:receiptId,purchase_order_id:po,reference:ref,invoice_number:clean(b.invoice),
      received_on:date(v.received || b.received),received_by:clean(b.checkedBy || b.receivedBy),status},s,'purchase');
    const line = generatedId('receipt-line',receiptId);
    const possible = po ? ctx.rows('purchase_order_lines').filter(row=>row.purchase_order_id===po && row.item_id===item) : [];
    add('inbound_receipt_lines',{id:line,receipt_id:receiptId,purchase_order_line_id:possible.length===1 ? possible[0].id : null,
      item_id:item,quantity:decimal(v.receivedQty ?? v.qty),unit:clean(b.unit),condition:clean(v.condition),
      unit_cost:decimal(v.unitCost ?? v.cost,4),rack:clean(v.room),bin:clean(v.shelf),attachment_id:ctx.attachment(b.attachment,s)},s,'purchase');
    if (ctx.has('stock_lots',id(v))) {
      const lot = ctx.entities.get('stock_lots').get(id(v));
      if (lot) ctx.lotReceiptLinks ||= new Map();
      ctx.lotReceiptLinks.set(id(v),line);
    }
  };
  records('pendingPurchaseReceipts','purchase',(v,s)=>receipt(v,s,'Pending'));
  records('batches','purchase',(v,s)=>{ if (v.purchaseReceipt) receipt(v,s,'Received'); });
  records('previousPurchases','purchase',(v,s)=>add('prior_purchase_lines',{
    id:recordId('prior-purchase',v,s),item_id:lookupItem(ctx,v.sku),supplier_name:clean(v.supplier),invoice_number:clean(v.invoice),
    invoice_date:date(v.invoiceDate || v.received),raw_sku:clean(v.sku),description:clean(v.description),quantity:decimal(v.qty),
    unit_cost:decimal(v.cost,4),unit:clean(v.unit),currency:currency(ctx,v.currency),kind:clean(v.kind),purchase_type:clean(v.purchaseType),
    attachment_id:ctx.attachment(v.attachment,s)},s,'purchase'));
  const history = ctx.snapshot.workbooks.find(b=>b.roles.includes('history'));
  if (history) {
    const source = history.sheets.find(tab=>tab.properties.title==='M_Purchase_Detail');
    if (!source) ctx.issue('purchase','blocked','history-tab-missing','M_Purchase_Detail','Historical workbook is configured but lacks the audited tab.');
    const values = list(source?.rows).filter(r=>r.number>=4).map(r=>({ ...r,sourceKey:key(history.id,'M_Purchase_Detail',r.number) }));
    ctx.tryRows(values,'purchase',(r,s)=>{
      const cell = i => r.cells[i+1]?.effectiveValue;
      const raw = i => cell(i)?.stringValue ?? cell(i)?.numberValue;
      const display = i => r.cells[i+1]?.formattedValue || raw(i);
      if (!raw(1) || !raw(9) || !present(raw(12))) return;
      add('prior_purchase_lines',{id:generatedId('historical-sheet-purchase',s),item_id:lookupItem(ctx,display(10)),raw_sku:clean(display(10)),
        invoice_date:date(raw(0)),invoice_number:clean(display(1)),purchase_type:clean(raw(2)),currency:clean(raw(6) || (raw(2)==='Local'?'INR':null)),
        supplier_name:clean(raw(8)),description:clean(raw(9)),unit_cost:decimal(raw(12),4),attachment_id:ctx.attachment(raw(15),s)},s,'purchase');
    });
  }
  for (const [name,state] of [['warehouseFgInbox','Pending'],['readyDispatches','Ready']]) records(name,'dispatch',(v,s)=>{
    add('finished_goods_handovers',{id:id(v),production_order_id:relation(ctx,'production_orders',v.productionSheetId,s),
      status:state,rack:clean(v.fgRack || v.dispatchDetails?.rack),crate:clean(v.fgCrate || v.dispatchDetails?.crate),
      packages:integer(v.fgPackages ?? v.dispatchDetails?.packages),checked_in_at:occurred(v.fgCheckedInAt),checked_in_by:clean(v.fgCheckedInBy)},s,'dispatch');
  });
  records('sales','dispatch',(v,s)=>{
    const dispatch = add('dispatches',{id:id(v),handover_id:ctx.has('finished_goods_handovers',v.readyId) ? v.readyId : null,
      project_id:projectRef(v.projectId,s),reference:text(v.ref || v.id),kind:clean(v.jobType || v.method),status:'Dispatched',
      dispatched_on:date(v.date || v.dispatchedAt),dispatched_at:occurred(v.dispatchedAt),recipient:clean(v.recipient),transport:clean(v.transport)},s,'dispatch');
    if (dispatch) nested(v,'lines',(line,i)=>add('dispatch_lines',{id:recordId('dispatch-line',line,key(s,i)),dispatch_id:dispatch,
      item_id:lookupItem(ctx,line.code || line.sku),raw_sku:clean(line.code || line.sku),quantity:decimal(line.count ?? line.qty),
      unit:clean(line.unit),circuit:clean(line.circuit)},s,'dispatch'));
  });
  records('invoices','accounts',(v,s)=>{
    const evidence = interpretInvoice(ctx,v,s);
    const invoice = add('invoices',{
      id:id(v),number:text(v.number || v.invoiceNumber || v.id),party_id:ctx.has('parties',v.partyId) ? v.partyId : null,
      estimate_id:relation(ctx,'estimates',v.estimateId,s,'accounts'),project_id:projectRef(v.projectId,s),
      sales_order_id:orderIds.get(text(v.salesOrderRef)) || null,
      handover_id:ctx.has('finished_goods_handovers',v.readyId) ? v.readyId : null,
      dispatch_id:relation(ctx,'dispatches',v.dispatchId,s,'accounts'),currency:currency(ctx,v.currency),
      issued_on:taxDate(v),issued_at:occurred(v.issuedAt),due_on:date(v.dueDate),status:text(v.status || 'Legacy'),
      gst_mode:clean(v.gstMode || v.gstType),customer_label:clean(v.customerName || v.customer || v.client),
      subtotal_minor:evidence.subtotal,total_minor:evidence.total,historical_advance_minor:evidence.advance,
    },s,'accounts');
    if (!invoice) return;
    ctx.invoiceEvidence.set(invoice,evidence);
    for (const payment of evidence.payments) add('historical_invoice_payments',{...payment,invoice_id:invoice},s,'accounts');
    nested(v,'lines',(line,i)=>add('invoice_lines',{id:id(line) || generatedId('invoice-line',invoice,i),
      invoice_id:invoice,item_id:lookupItem(ctx,line.sku || line.code),sku:clean(line.sku || line.code),description:clean(line.name),
      quantity:decimal(line.count ?? line.quantity),hsn:clean(line.hsn),unit_price_minor:present(line.cents) ? integer(line.cents) : minor(line.price),
      unit:clean(line.unit)},s,'accounts'));
    nested(v,'followUps',(f,i)=>add('invoice_followups',{ id:recordId('invoice-followup',f,key(s,i)),invoice_id:invoice,
      followed_at:occurred(f.at || f.createdAt),actor:clean(f.by),channel:clean(f.channel),note:clean(f.note),next_on:date(f.nextDate)},s,'accounts'));
  });
  records('pickups','dispatch',(v,s)=>add('pickups',{ id:id(v),invoice_id:relation(ctx,'invoices',v.invoiceId,s),
    handover_id:ctx.has('finished_goods_handovers',v.readyDispatchId) ? v.readyDispatchId : null,
    dispatch_id:relation(ctx,'dispatches',v.dispatchId,s),reference:clean(v.ref),status:clean(v.status),
    requested_at:occurred(v.createdAt || v.requestedAt),picked_up_at:occurred(v.pickedUpAt),carrier:clean(v.transporter),
    tracking_reference:clean(v.trackingRef),proof_attachment_id:ctx.attachment(v.podUrl,s)},s,'dispatch'));
}

function interpretInvoice(ctx,v,s) {
  const canonical = present(v.totalCents) || present(v.subtotalCents);
  const inferredSubtotal = minor(v.subtotal ?? v.total);
  const subtotal = canonical ? integer(v.subtotalCents) : inferredSubtotal;
  const legacyTotal = present(v.grandTotal) || present(v.amount) ? minor(v.grandTotal ?? v.amount)
    : inferredSubtotal != null && present(v.gstTotal ?? v.tax) ? (BigInt(inferredSubtotal) + BigInt(minor(v.gstTotal ?? v.tax))).toString() : null;
  const total = canonical ? integer(v.totalCents) : legacyTotal;
  const advance = canonical ? (integer(v.advanceCents) || '0') : '0';
  const refs = new Set();
  const payments = [];
  if (canonical && legacyTotal !== null && total !== null && total !== legacyTotal) {
    ctx.issue('accounts','blocked','invoice-shape-total-disagreement',s,'Canonical and legacy invoice totals disagree.');
  }
  if (total === null && !/^draft$/i.test(text(v.status))) {
    ctx.issue('accounts','blocked','invoice-total-unresolved',s,'An invoice without an explicit total requires finance review.');
  }
  if (!canonical && (!present(v.paidAmount) || list(v.payments).length)) {
    ctx.issue('accounts','blocked','legacy-payment-semantics-unresolved',s,'Legacy paid amount requires review or overlaps a detailed payment list.');
  }
  for (const [index,p] of list(v.payments).entries()) {
    const ref = clean(p.reference);
    const amount = integer(p.cents);
    if (!ref || refs.has(ref) || amount === null || BigInt(amount) <= 0n) {
      ctx.issue('accounts','blocked','invoice-payment-invalid-or-duplicate',s,'A historical payment has an invalid amount or missing/repeated reference.');
      continue;
    }
    refs.add(ref);
    payments.push({id:id(p) || generatedId('historical-invoice-payment',v.id,ref,index),reference:ref,
      amount_minor:amount,received_at:occurred(p.receivedAt),method:clean(p.method),source_kind:'invoice-payment'});
  }
  if (!canonical && present(v.paidAmount) && !payments.length && BigInt(minor(v.paidAmount)) > 0n) {
    payments.push({ id:generatedId('legacy-paid-summary',v.id),reference:null,
      amount_minor:minor(v.paidAmount),source_kind:'legacy-paid-summary' });
  }
  const received = payments.reduce((sum,p)=>sum+BigInt(p.amount_minor),0n)+BigInt(advance);
  if (canonical && present(v.paidAmount) && BigInt(minor(v.paidAmount)) !== received) {
    ctx.issue('accounts','blocked','invoice-paid-disagreement',s,'Historical paid amount differs from advance plus detailed payments.');
  }
  if (total !== null && received > BigInt(total)) {
    ctx.issue('accounts','blocked','invoice-overpaid-in-source',s,'Source advance and payments exceed the invoice total. Values preserved for review.');
  }
  return { subtotal,total,advance,payments,received:received.toString(),outstanding:total===null?null:(BigInt(total)-received).toString() };
}
