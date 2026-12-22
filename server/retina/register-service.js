import { normalizeAccountsData } from '../accounts-store.js';
import { mutateAccounts } from './accounts-domain.js';
import { mutateProduction } from './production-domain.js';
import { mutateCrm } from './crm-domain.js';
import { mutateService } from './service-domain.js';
import { HttpError,once,readRegister,same,schema,transaction,writeRegister } from './database.js';
import { hydrateStock,persistBatchChanges } from './inventory-store.js';
import { applyAccountsJournals,displayPayments,postPayment,recordAdvance,updateInvoice } from './finance-store.js';
import { businessDate } from './business-date.js';
import { projectOperations } from './operations-projection.js';
import { verifyProductionSnapshot } from './production-validation.js';
import { projectMenuChanges } from './bom-store.js';
import { projectDocument } from './document-projection.js';

export const productionActions = Object.freeze([
  'estimateSave','estimateIssue','estimatePayment','estimateEdit','estimateDelete','invoiceGenerate','invoiceEdit','invoiceIssue',
  'invoiceFollowUp','fgCheckIn','readyDispatch','saveDispatchDetails','pickupUpdate','generalPurchaseRequest','generalPurchaseBill',
  'purchaseOrderSave','purchaseOrderRelease','purchasePrepare','purchaseReceive','purchaseHistoryImport','purchaseHistoryLinkSku',
  'purchaseHistoryDelete','purchaseHistoryEditVoucher','invoicePayment','salesProjectCreate','mockupCreate','mockupPayment',
]);

const validObject=v=>v && typeof v==='object' && !Array.isArray(v);
const has=v=>Array.isArray(v) && v.length>0;
const checkRevision=(actual,expected)=>{
  if (actual!==expected) throw new HttpError(409,'A newer revision is saved. Reload and retry.');
};
function domainCall(run) {
  try { return run(); }
  catch (error) {
    if (error.name!=='Error' || !(error instanceof Error)) throw error;
    throw new HttpError(400,error.message);
  }
}

export async function employeeFor(db,email) {
  const r=await db.query(`SELECT e.id,e.email,e.name,e.status,e.legacy_department AS department,e.warehouse,
      COALESCE(r.role,'employee') AS role,r.department_id
    FROM ${schema}.employees e LEFT JOIN ${schema}.employee_roles r ON r.employee_id=e.id
    WHERE e.email=$1 AND lower(e.status)='active'`,[email]);
  return r.rows[0] || null;
}

export async function bindGoogleSubject(db,employee,subject) {
  if (typeof subject!=='string' || !/^[\w-]{1,128}$/.test(subject)) throw new HttpError(403,'Google account identity is invalid.');
  const {rows}=await db.query(`INSERT INTO ${schema}.employee_identities AS current (provider,subject,employee_id)
    VALUES('google',$1,$2) ON CONFLICT(provider,employee_id) DO UPDATE SET subject=current.subject
    WHERE current.subject=excluded.subject RETURNING subject`,[subject,employee.id]).catch(error=>{
      if (error.code==='23505') throw new HttpError(403,'Google account identity is not approved.');
      throw error;
    });
  if (!rows.length) throw new HttpError(403,'Google account identity is not approved.');
}

export async function roster(db) {
  const {rows}=await db.query(`SELECT e.id,e.name,e.email,COALESCE(e.legacy_department,'Retina') AS department,COALESCE(r.role,'employee') AS role
    FROM ${schema}.employees e LEFT JOIN ${schema}.employee_roles r ON r.employee_id=e.id
    WHERE lower(e.status)='active' ORDER BY e.email`);
  return rows.map(employee=>({...employee,name:employee.name || employee.email}));
}

export async function loadDomain(db,domain,{collections=null,publishedOnly=false,includeStock=true}={}) {
  const {state,revision}=await readRegister(db,domain,{collections,publishedOnly});
  if (domain==='production') return {ok:true,revision,state:includeStock?await hydrateStock(db,state):state};
  if (domain==='accounts') {
    const data=normalizeAccountsData(state);
    const payments=await displayPayments(db);
    return {ok:true,revision,data:{...data,records:[...data.records,...payments]}};
  }
  return {ok:true,revision,data:state};
}

export async function loadProductionView(db,{manufacturing,purchasing,billing,canReadPurchaseHistory}) {
  if (manufacturing) {
    const result=await loadDomain(db,'production');
    const state=result.state;
    return {...result,state:{...state,
      tables:(state.tables || []).map(table=>({...table,lines:table.lines ?? []})),
      productIntakes:(state.productIntakes || []).map(product=>({...product,variants:product.variants ?? [],
        accessories:product.accessories ?? [],documents:product.documents ?? []})),
    }};
  }
  const collections=new Set(['productIntakes']);
  if (purchasing) for (const key of ['purchaseOrders','pendingPurchaseReceipts','ingredients','batches','activity',
    'productionPurchaseRequests','stockOrders','previousPurchases']) collections.add(key);
  if (billing) for (const key of ['tables','menu','sales','warehouseFgInbox','readyDispatches','pickups','estimates','invoices','productionSheets']) collections.add(key);
  if (canReadPurchaseHistory) for (const key of ['ingredients','batches','generalPurchaseRequests','previousPurchases']) collections.add(key);
  const result=await loadDomain(db,'production',{collections:[...collections],publishedOnly:true,includeStock:purchasing});
  if (billing) {
    result.state.mockupRequests=(result.state.productionSheets || []).filter(row=>row.jobType==='Mock-up').map(({id,projectId,ref,status,warehouseReviewedAt,jobType})=>({id,projectId,ref,status,warehouseReviewedAt,jobType}));
    delete result.state.productionSheets;
  }
  return result;
}

function validateSnapshot(previous,next,access) {
  if (!validObject(next) || typeof next.name!=='string' || next.currency!==previous.currency ||
      !['tables','ingredients','batches','menu','kots','sales','activity'].every(k=>
        Array.isArray(next[k]) && next[k].every(validObject))) throw new HttpError(400,'Invalid production register.');
  for (const key of ['currency','accountsRegister','estimates','invoices','pickups','purchaseOrders','pendingPurchaseReceipts',
    'previousPurchases','generalPurchaseRequests','invoiceSequence','purchaseOrderSequence','estimateSequence','pickupSequence']) {
    if (!same(previous[key],next[key])) throw new HttpError(403,'Use the dedicated purchasing, sales or billing action for that change.');
  }
  const preserved = (previous.sales || []).every(old=>same(old,next.sales.find(r=>r.id===old.id)));
  const ids=new Set((previous.sales || []).map(row=>row.id));
  const added=(next.sales || []).filter(row=>!ids.has(row.id));
  if (!preserved || added.some(row=>row.jobType!=='Direct stock dispatch' || row.method!=='Delivery Challan' || row.total!==0)) {
    throw new HttpError(403,'Use the dedicated dispatch action for a billing or dispatch change.');
  }
  if (added.length && !access.canWrite) throw new HttpError(403,'Warehouse or Manufacturing write access is required.');
  const priorMockup=new Map((previous.productionSheets || []).filter(sheet=>sheet.jobType==='Mock-up').map(sheet=>[sheet.id,sheet]));
  for (const sheet of next.productionSheets || []) {
    const old=priorMockup.get(sheet.id);
    if (!old) continue;
    if (old.warehouseReviewedAt && old.warehouseReviewedAt!==sheet.warehouseReviewedAt)
      throw new HttpError(409,'A completed mock-up stock review cannot be changed.');
    if (!old.warehouseReviewedAt && sheet.warehouseReviewedAt && !access.canWarehouse)
      throw new HttpError(403,'Warehouse access is required to review mock-up stock.');
  }
  verifyProductionSnapshot(previous,next);
}

async function enqueuePickups(tx,previous,next) {
  const existing=new Set((previous.pickups || []).map(row=>row.id));
  for (const pickup of next.pickups || []) if (!existing.has(pickup.id)) {
    const {ref,invoiceId,project,rack,crate,packages}=pickup;
    await tx.query(`INSERT INTO ${schema}.api_notification_outbox(id,kind,payload)
      VALUES($1,'pickup-request',$2::jsonb) ON CONFLICT(id) DO NOTHING`,
      [pickup.id,JSON.stringify({ref,invoiceId,project,rack,crate,packages})]);
  }
}

async function mutateProductionTransaction(tx,input,access={}) {
  const original=await readRegister(tx,'production',{lock:true});
  const before=await hydrateStock(tx,original.state);
  let state=structuredClone(before);
  let result;
  if (input.action==='productionSave') {
    checkRevision(original.revision,input.revision);
    validateSnapshot(before,input.state,access);
    state=input.state;
  } else {
    if (!productionActions.includes(input.action)) throw new HttpError(400,'Unsupported production action.');
    result=domainCall(()=>mutateProduction(state,input));
  }
  if (input.action==='invoicePayment') {
    const payment=input.estimate || {};
    const old=(before.invoices || []).find(row=>row.id===payment.id)?.payments || [];
    const already=old.find(row=>row.reference===String(payment.reference || '').trim());
    if (already?.method && already.method!==(payment.method==='Cash'?'Cash':'Bank')) {
      throw new HttpError(409,'The payment reference was already used with another clearing method.');
    }
    if (!already) {
      await postPayment(tx,{invoice:payment.id,reference:payment.reference,amount:payment.cents,method:payment.method,
        actor:input.employeeId,date:payment.receivedOn || businessDate()});
    }
  }
  if (['invoiceGenerate','invoiceIssue'].includes(input.action)) await updateInvoice(tx,result,input.action,input.employeeId,state.currency);
  if (input.action==='estimatePayment' && !(before.estimates || []).find(row=>row.id===result?.id)?.payment) {
    await recordAdvance(tx,result,input.employeeId,state.currency);
  }
  const unchanged=same(before,state);
  if (!same(before.batches,state.batches)) await persistBatchChanges(tx,before,state,{action:input.action,revision:original.revision+1,
    reference:result?.ref || input.action,actor:input.employeeId});
  if (!unchanged) {
    if (!same(before.menu,state.menu)) await projectMenuChanges(tx,before.menu,state.menu);
    await projectOperations(tx,before,state,original.revision+1);
    const catalogueFields=['productFamilies','fittingLinks','productIntakes','teamTasks','tasks'];
    if (catalogueFields.some(field=>!same(before[field],state[field]))) {
      await projectDocument(tx,'production',before,state,original.revision+1);
    }
    await enqueuePickups(tx,before,state);
  }
  const revision=unchanged?original.revision:await writeRegister(tx,'production',state,original.revision,{previousState:original.state});
  return {ok:true,revision,...(result===undefined?{}:{estimate:result})};
}

export async function productionCommand(db,input,access,key) {
  return transaction(db,async tx=>{
    if (!key) return mutateProductionTransaction(tx,input,access);
    const {value}=await once(tx,'production:'+input.employeeId+':'+input.action,key,input,()=>mutateProductionTransaction(tx,input,access));
    return value;
  });
}

export async function saveDomain(db,domain,input,key) {
  return transaction(db,async tx=>{
    const run=async()=>{
      const current=await readRegister(tx,domain,{lock:true});
      checkRevision(current.revision,input.revision);
      let data=structuredClone(current.state), result;
      if (domain==='accounts') {
        const change=input.change;
        if (change?.type==='saveReceipt' && change.invoiceId) {
          // Use the same invoice mutation and journal path as Billing. Accounts reads display the posted receipt.
          const {estimate}=await mutateProductionTransaction(tx,{action:'invoicePayment',email:input.email,employeeId:input.employeeId,
            estimate:{id:change.invoiceId,reference:change.reference,cents:Math.round(Number(change.amount)*100),
              method:change.bank==='Cash'?'Cash':'Bank',receivedOn:change.date}});
          const payments=await displayPayments(tx);
          const receipt=payments.find(r=>r.invoiceId===estimate.id && r.reference===String(change.reference || '').trim());
          const revision=await writeRegister(tx,domain,data,current.revision,{previousState:current.state});
          return {ok:true,revision,data:{...data,records:[...data.records,...payments]},result:receipt || null};
        }
        ({data,result}=domainCall(()=>mutateAccounts(data,input)));
        await applyAccountsJournals(tx,current.state,data,current.revision+1,input.employeeId,'INR',change);
      } else if (domain==='crm') result=domainCall(()=>mutateCrm(data,input));
      else if (domain==='service') result=domainCall(()=>mutateService(data,input));
      else throw new HttpError(400,'Unsupported register.');
      if (domain==='crm' || domain==='service') await projectDocument(tx,domain,current.state,data,current.revision+1);
      const revision=await writeRegister(tx,domain,data,current.revision,{previousState:current.state});
      if (domain==='accounts') return {ok:true,revision,data:{...data,records:[...data.records,...await displayPayments(tx)]},result};
      return {ok:true,revision,data,id:result};
    };
    if (!key) return run();
    return (await once(tx,domain+':'+input.employeeId,key,input,run)).value;
  });
}

export async function saveVault(db,vault,revision) {
  return transaction(db,async tx=>{
    const current=await readRegister(tx,'rd',{lock:true});
    checkRevision(current.revision,revision);
    await projectDocument(tx,'rd',current.state,vault,revision+1);
    return {ok:true,revision:await writeRegister(tx,'rd',vault,revision,{previousState:current.state})};
  });
}

export async function saveIntake(db,{vault,vaultRevision,intake,publishedMenuItems}) {
  return transaction(db,async tx=>{
    const currentVault=await readRegister(tx,'rd',{lock:true});
    checkRevision(currentVault.revision,vaultRevision);
    const production=await readRegister(tx,'production',{lock:true});
    const state=structuredClone(production.state);
    const list=state.productIntakes ||= [];
    const index=list.findIndex(p=>p.id===intake.id);
    if (index>=0) list[index]=intake;
    else list.push(intake);
    const menu=state.menu ||= [];
    const originalMenu=menu.slice();
    for (const record of publishedMenuItems) if (record?.code && !menu.some(row=>String(row.code).toUpperCase()===String(record.code).toUpperCase())) {
      menu.push(record);
    }
    if (!same(originalMenu,menu)) await projectMenuChanges(tx,originalMenu,menu);
    await projectDocument(tx,'production',production.state,state,production.revision+1);
    const project=vault.projects.find(row=>row.id===intake.projectId);
    if (project) {
      project.linkedIntakeIds=[...new Set([...(project.linkedIntakeIds || []),intake.id])];
      project.updatedAt=new Date().toISOString();
      await writeRegister(tx,'rd',vault,vaultRevision,{previousState:currentVault.state});
    }
    await writeRegister(tx,'production',state,production.revision,{previousState:production.state});
    return {ok:true,productIntakes:list};
  });
}

export async function historicalPurchases(db) {
  const {rows}=await db.query(`SELECT to_char(p.invoice_date,'YYYY-MM-DD') AS date,p.invoice_number AS invoice,p.supplier_name AS supplier,
    p.description AS name,COALESCE(p.raw_sku,'') AS sku,p.unit_cost::text AS price,p.currency,COALESCE(p.unit,'') AS unit,
    COALESCE(a.original_url,'https://drive.google.com/file/d/'||a.drive_file_id||'/view','') AS attachment
    FROM ${schema}.prior_purchase_lines p LEFT JOIN ${schema}.attachments a ON a.id=p.attachment_id
    WHERE p.id LIKE 'historical-sheet-purchase:%' ORDER BY p.invoice_date,p.id`);
  return rows.map(row=>({...row,price:Number(row.price)}));
}
