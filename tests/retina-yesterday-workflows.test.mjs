import test from 'node:test';
import assert from 'node:assert/strict';
import {mutateProduction} from '../server/retina/production-domain.js';
import {mutateAccounts} from '../server/retina/accounts-domain.js';

const email='fixture@example.test';
const requestId='11111111-2222-4333-8444-555555555555';
function fixture(){
  return {currency:'INR',tables:[{id:'project',recordType:'project',name:'Synthetic Project'}],
    menu:[{id:'product',code:'FG-TEST',name:'Test Luminaire',recipe:{PART:2},bomRevision:1,sourceBOM:[['PART','Part',2,'pcs',[]]]}],
    previousPurchases:[{id:'general',kind:'General',invoice:'ORIGINAL',qty:3,cost:55,attachment:'fixture'}],
    batches:[],sales:[],estimates:[],productionSheets:[],readyDispatches:[],invoices:[]};
}
const request={id:requestId,projectId:'project',requirement:'Test requirement',paymentCents:10000,lines:[{productId:'product',sku:'FG-TEST',count:2}]};
const run=(state,action,estimate)=>mutateProduction(state,{action,estimate,email});
test('voucher edit preserves quantity, cost, attachment and prior reference, and rejects stale or unauthorized changes',()=>{
  const s=fixture();
  assert.deepEqual(run(s,'purchaseHistoryEditVoucher',{id:'general',previousInvoice:'ORIGINAL',invoice:'UPDATED',generalOnly:true}),{id:'general',invoice:'UPDATED'});
  assert.deepEqual([s.previousPurchases[0].qty,s.previousPurchases[0].cost,s.previousPurchases[0].attachment,s.previousPurchases[0].voucherHistory[0].previous],[3,55,'fixture','ORIGINAL']);
  assert.throws(()=>run(s,'purchaseHistoryEditVoucher',{id:'general',previousInvoice:'ORIGINAL',invoice:'NEW'}),/newer voucher/);
  s.previousPurchases[0].kind='Component';
  assert.throws(()=>run(s,'purchaseHistoryEditVoucher',{id:'general',previousInvoice:'UPDATED',invoice:'NEW',generalOnly:true}),/general purchase/);
});
test('mock-up uses the saved catalogue BOM, preserves stock and is idempotent',()=>{
  const s=fixture(), before=structuredClone(s.batches);
  const sheet=run(s,'mockupCreate',request);
  assert.equal(sheet.jobType,'Mock-up');
  assert.equal(sheet.status,'Draft');
  assert.equal(sheet.mockupPaymentCents,10000);
  assert.deepEqual(sheet.lines[0].recipe,{PART:2});
  assert.deepEqual(s.batches,before);
  assert.equal(run(s,'mockupCreate',request).id,sheet.id);
  assert.equal(s.productionSheets.length,1);
  assert.throws(()=>run(s,'mockupCreate',{...request,paymentCents:10}),/identifier/);
  assert.throws(()=>run(s,'mockupCreate',{...request,lines:[{productId:'not-real',sku:'FG-TEST',count:1}]}),/approved BOM/);
});
test('mock-up dispatch needs full payment and confirmation cannot be duplicated',()=>{
  const s=fixture();
  const sheet=run(s,'mockupCreate',request);
  s.readyDispatches.push({id:'ready',jobType:'Mock-up',productionSheetId:sheet.id,mockupPaymentCents:10000,
    dispatchDetails:{recipient:'Test',transport:'Test',challan:'CH-TEST'},lines:sheet.lines});
  assert.throws(()=>run(s,'readyDispatch',{id:'ready'}),/full mock-up payment/);
  assert.throws(()=>run(s,'mockupPayment',{id:'ready',reference:''}),/payment reference/);
  const result=run(s,'mockupPayment',{id:'ready',reference:'PAY-TEST'});
  assert.equal(result.mockupPayment.cents,10000);
  assert.deepEqual(run(s,'mockupPayment',{id:'ready',reference:'PAY-TEST'}),result);
  assert.throws(()=>run(s,'mockupPayment',{id:'ready',reference:'OTHER'}),/already has/);
  assert.equal(run(s,'readyDispatch',{id:'ready'}).method,'Delivery Challan');
  assert.equal(s.sales.length,1);
  assert.equal(sheet.status,'Dispatched');
});
test('undo reconciliation removes only the reconciliation record from the register',()=>{
  const rows=[{id:'statement',kind:'statement',amount:100},{id:'tx',kind:'transaction',amount:100},{id:'rec',kind:'reconciliation',statementId:'statement',matchIds:['tx'],postings:[]}];
  const {data,result}=mutateAccounts({heads:[],records:rows},{email,change:{type:'undoReconciliation',id:'rec'}});
  assert.deepEqual(result,{undone:true});
  assert.deepEqual(data.records.map(row=>row.id),['statement','tx']);
  assert.equal(rows.length,3);
  assert.throws(()=>mutateAccounts({heads:[],records:rows},{email,change:{type:'undoReconciliation',id:'statement'}}),/not found/);
});
