import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { buildPlan } from './plan.mjs';
import { importPlan } from './import-postgres.mjs';
import { reconcile, reportText } from './reconcile.mjs';
import { bootstrapRuntime } from './bootstrap-runtime.mjs';
import { phase4Details,summarizePhase4 } from './phase4-reconcile.mjs';

const cell = v => ({ effectiveValue:typeof v==='number'?{numberValue:v}:{stringValue:v},formattedValue:String(v) });
const tab = (title,rows,head=1) => ({properties:{title},rows:rows.map((row,index)=>({number:head+index,cells:row.map(cell)}))});
const reg = (title,schema,data,rev=1) => tab(title,[[...(schema?[schema,rev,'2026-12-15T00:00:00Z']:[rev]),'j:'+Buffer.from(JSON.stringify(data)).toString('base64')]]);
const p = {
  name:'Synthetic Retina',currency:'INR',ingredients:[{id:'D.1',name:'Housing',unit:'Nos'}],sales:[],kots:[],
  batches:[{id:'B1',ingredient:'D.1',left:7,receivedQty:9,condition:'New',room:'A',received:'2026-01-01',expiry:'2027-01-01'}],
  activity:[{id:'move-1',sku:'D.1',name:'Housing',qty:9,date:'2026-01-01',reason:'receipt',location:'A'}],
  tables:[{id:'proj-1',name:'Acme',kind:'Residential'},{id:'bench-1',name:'Bench 1',kind:'Industrial workbench'}],
  menu:[{id:'finished-1',name:'Finished',code:'FG-1',bomRevision:2,recipe:{'D.1':1},configuration:{housing:'Housing-1',variant:'a',led:'1',driver:'1'},
    sourceBOM:[['','Assembly',1,null,[['','Child',1,null,[['D.1','Housing',2,'Nos',[]]]]]]]}],
  estimates:[{id:'E1',ref:'EST-1',versions:[{revision:0,name:'Acme',source:{localProjectId:'proj-1'},items:[{sku:'FG-1',count:1,cents:10000}]}],
    payment:{revision:0,reference:'ADV-1',cents:2000},salesOrder:{ref:'SO-1',estimateRevision:0}}],
  productionSheets:[{id:'P1',ref:'PS-1',projectId:'proj-1',salesOrderRef:'SO-1',estimateId:'E1',estimateRevision:0,kind:'Direct',status:'Draft',
    bench:'bench-1',lines:[{id:'L1',dish:'finished-1',bomRevision:2,code:'FG-1',count:1}]}],
  readyDispatches:[{id:'RD1',productionSheetId:'P1',fgPackages:1}],
  invoices:[{id:'I1',number:'INV-001',estimateId:'E1',salesOrderRef:'SO-1',projectId:'proj-1',customerName:'Acme',subtotalCents:10000,
    totalCents:11800,advanceCents:2000,status:'Issued',gstMode:'interstate',issuedAt:'2026-12-01T12:00:00+05:30',
    payments:[{reference:'PAY-0',cents:1000,method:'Bank',receivedAt:'2026-12-10T12:00:00+05:30'}],
    lines:[{code:'FG-1',count:1,cents:10000,hsn:'001'}]}],
  purchaseOrders:[{id:'PO1',ref:'PO-1',currency:'INR',status:'Released',lines:[{sku:'D.1',qty:9,cents:200}]}],
  productIntakes:[{id:'IN1',name:'Housing',code:'D.1',stage:'Published',documents:[{id:'D1',url:'https://drive.google.com/file/d/fixtureFile/view',customerVisible:true}]}],
};
const accountData = {
  heads:[['Cash','Asset'],['Kotak','Asset'],['Accounts Receivable','Asset'],['Revenue','Income'],['Opening Balance Equity','Equity']],
  records:[
    { id:'party-1',kind:'partyProfile',name:'Acme',partyType:'Customer' },
    { id:'open-1',date:'2026-11-30',kind:'opening',amount:9800,postings:[{head:'Accounts Receivable',debit:9800},{head:'Opening Balance Equity',credit:9800}],client:'Acme' },
    { id:'receipt-0',date:'2026-12-10',kind:'receipt',amount:1000,bank:'Kotak',invoiceId:'I1',reference:'PAY-0',client:'Acme',
      postings:[{head:'Kotak',debit:1000},{head:'Accounts Receivable',credit:1000}] },
    { id:'contra-1',date:'2026-12-10',kind:'transaction',entryType:'Contra',amount:500,
      postings:[{head:'Cash',debit:500},{head:'Kotak',credit:500}] },
    { id:'statement-1',date:'2026-12-10',kind:'statement',reference:'PAY-0',amount:1000,bank:'Kotak',direction:'Inflow' },
    { id:'recon-1',date:'2026-12-10',kind:'reconciliation',statementId:'statement-1',matchIds:['receipt-0'],mode:'match',amount:1000 },
  ],
};
const snapshot = {format:'retina-sheets-v1',workbooks:[
  {id:'fixture-main',roles:['primary','script'],sheets:[
    tab('Users',[['Email','Department','Status','Role'],['finance@example.test','Accounts','Active','Employee'],['warehouse@example.test','Warehouse','Active','Store']]),
    tab('Products',[['SKU','Product Name','Category','Unit'],['D.1','Housing','Housing','Nos']]),
    tab('Stock',[['SKU','Quantity','Unit','Location'],['D.1',8,'Nos','A']]),
    tab('Transactions',[['Transaction ID','Date','SKU','Type','Quantity','Balance After'],['TX-1','2026-01-01','D.1','IN',8,8]]),
    reg('Retina Production Register','RETINA_PRODUCTION_V1',p),
    reg('Retina Accounts Register','RETINA_ACCOUNTS_V1',accountData),
    reg('Retina Sales CRM',null,{leads:[{id:'LEAD-1',name:'Example',stage:'Mature Lead',selection:[]}]}),
    reg('Retina After Sales',null,{projects:[{id:'SP-1',sourceId:'proj-1',name:'Example',documents:[]}],
      requests:[{id:'SR-1',projectId:'SP-1',status:'Open',photos:[{url:'https://drive.google.com/open?id=fixtureFile'}]}]}),
    reg('Retina R&D Vault','RETINA_RND_V1',{members:[{id:'RM1',memberId:'MEMBER-1',role:'lead',active:true,teamIds:['RT1']}],
      teams:[{id:'RT1',name:'Lab',memberIds:['RM1']}],projects:[{id:'RP1',name:'Concept',teamIds:['RT1'],memberIds:['RM1']}]})
  ]},
  {id:'fixture-supplier',roles:['supplier'],sheets:[tab('Supplier Master',[
    ['Supplier Name','Code','Contact','Phone','Email','Address','City','Notes'],['Fixture Supplier'],
  ],3)]},
]};
const policy = {format:'retina-import-policy-v1',openingAsOf:'2026-12-15',stockBySku:{'D.1':{model:'register',reason:'Synthetic inventory fixture deliberately selects register'}}};
const drive = {format:'retina-drive-evidence-v1',files:[{id:'fixtureFile',name:'Reference.pdf',mimeType:'application/pdf',size:'1024',webViewLink:'https://drive.google.com/file/d/fixtureFile/view'}]};
const refs = {config:{
  housings:{'1':{name:'Housing',spec:['SKU-A'],variants:{a:['15','Flush','Chrome','','']}}},
  led:{'1':[['LED One']]},drivers:{'1':[['Driver One','CV']]},
}};
const db = new PGlite();
try {
  await db.exec('CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role; SET TIME ZONE \'UTC\';');
  for (const filename of ['20261215000100_retina_schema.sql','20261215000200_retina_integrity.sql','20261215000300_retina_runtime.sql']) {
    await db.exec(await readFile(new URL('../../supabase/migrations/'+filename,import.meta.url),'utf8'));
  }
  const base = buildPlan(snapshot,policy,drive,refs);
  assert.equal([...base.issues.values()].filter(v=>v.severity==='blocked').length,0,JSON.stringify([...base.issues.values()]));
  const invalid = buildPlan(snapshot,{...policy,stockBySku:{}},drive,refs);
  assert.equal(await importPlan(db,invalid,true),'evidence-only');
  assert.equal((await db.query('SELECT count(*) AS n FROM retina_inventory.stock_movements')).rows[0].n,0);
  assert.equal(await importPlan(db,base,false),'evidence-only');
  assert.equal(await importPlan(db,base,true),'applied',JSON.stringify([...base.issues.values()]));
  assert.equal(await importPlan(db,buildPlan(snapshot,policy,drive,refs),true),'already-applied');
  const changed = buildPlan(snapshot,{...policy,openingAsOf:'2026-12-16'},drive,refs);
  assert.equal(await importPlan(db,changed,true),'evidence-only');
  assert.ok([...changed.issues.values()].some(issue=>issue.code==='baseline-already-applied'));
  assert.equal((await db.query('SELECT quantity FROM retina_inventory.stock_on_hand')).rows[0].quantity,'7.000000');
  const controls = {format:'retina-controls-v1',asOf:'2026-12-15',invoiceOutstandingMinor:{'INV-001':'8800'},
    accountClosingMinor:{'["INR","Cash"]':'500','["INR","Kotak"]':'500'},
    partyLedgerClosingMinor:{'["INR","party-1"]':'8800'}};
  const query=async(sql,params)=>{
    const response=await db.query(sql,params);
    return {...response,rowCount:response.affectedRows || response.rows.length};
  };
  await bootstrapRuntime({connect:async()=>({query,release(){}})},base);
  const phase4Controls={...controls,stockClosing:[{itemId:'D.1',quantity:'7'}],
    partyControl:[{side:'receivable',currency:'INR',partyId:'party-1',amountMinor:'8800'}],
    postedAmounts:[{kind:'contra',currency:'INR',debitMinor:'500',creditMinor:'500'}]};
  const result=await reconcile(db,base,controls,{additional:(client,plan)=>phase4Details(client,plan,phase4Controls)});
  for (const group of ['counts','runtime','attachments','permissions','inventory','finance']) {
    assert.deepEqual(result.extensions[group].filter(row=>!row.match),[],group);
  }
  assert.match(summarizePhase4(result),/Applied staging baseline/);
  const mismatched=await reconcile(db,base,controls,{additional:(client,plan)=>phase4Details(client,plan,{
    ...phase4Controls,stockClosing:[{itemId:'D.1',quantity:'8'}],
    partyControl:[{side:'receivable',currency:'INR',partyId:'party-1',amountMinor:'8801'}],
  })});
  assert.equal(mismatched.extensions.inventory.filter(row=>!row.match).length,1);
  assert.equal(mismatched.extensions.finance.filter(row=>!row.match).length,1);
  assert.equal(result.typed.reduce((s,row)=>s+row.discrepancies.length,0),0,JSON.stringify(result.typed.filter(t=>t.discrepancies.length)));
  assert.equal(result.source.discrepancies.length,0);
  assert.equal(result.inventory.rows.filter(r=>r.discrepancy).length,0);
  assert.equal(result.accounts.invoiceRows[0].database_outstanding,'8800');
  assert.equal(result.accounts.invoiceRows[0].unexpected,false);
  assert.equal(result.accounts.controlRows.filter(r=>!r.match).length,0);
  assert.equal(result.accounts.ledgerRows.length,0);
  assert.equal(result.accounts.unbalanced.length,0);
  assert.match(reportText(result).accounts, /Unbalanced posted journals/);
  await db.exec("UPDATE retina_inventory.invoices SET posting_enabled=true WHERE id='I1'");
  const account = name => base.heads.get(name);
  const move = args=>db.query('SELECT (retina_inventory.post_invoice_payment($1,$2,$3,$4,$5,$6,$7,$8)).id',args);
  const payment = ['PAY-1','I1','REF-NEW',2800,'2026-12-15',account('cash'),account('accounts receivable'),'finance@example.test'];
  await assert.rejects(move([...payment.slice(0,7),'warehouse@example.test']),/Accounts access/);
  await move(payment);
  await move(payment);
  await assert.rejects(move([...payment.slice(0,3),2801,...payment.slice(4)]),/different command/);
  await assert.rejects(move(['PAY-2','I1','TOO-HIGH',6001,...payment.slice(4)]),/exceeds/);
  assert.equal((await db.query("SELECT outstanding_minor FROM retina_inventory.invoice_balances WHERE id='I1'")).rows[0].outstanding_minor,'6000');
  assert.equal((await db.query("SELECT count(*) AS n FROM retina_inventory.cash_book WHERE journal_id='invoice-payment:PAY-1'")).rows[0].n,1);
  assert.equal((await db.query("SELECT count(*) AS n FROM retina_inventory.party_ledger WHERE journal_id='invoice-payment:PAY-1'")).rows[0].n,1);
  await assert.rejects(db.exec("INSERT INTO retina_inventory.journal_entries (id,entry_date,currency,kind,posted) VALUES ('bad','2026-12-15','INR','test',true)"),/not balanced/);
  await assert.rejects(db.exec("UPDATE retina_inventory.journal_postings SET debit_minor=50 WHERE journal_id='open-1'"),/immutable/);
  const conflicting = structuredClone(snapshot);
  const accountTab = conflicting.workbooks[0].sheets.find(sheet=>sheet.properties.title==='Retina Accounts Register');
  const altered = structuredClone(accountData);
  altered.records.find(row=>row.id==='receipt-0').postings[1].credit = 990;
  accountTab.rows = reg('Retina Accounts Register','RETINA_ACCOUNTS_V1',altered).rows;
  const financeConflict = buildPlan(conflicting,policy,drive,refs);
  assert.ok([...financeConflict.issues.values()].some(issue=>issue.code==='historical-journal-conflict'));
  const stock = args=>db.query('SELECT (retina_inventory.post_stock_movement($1,$2,$3,$4,$5,$6,$7)).id',args);
  const evidenceOnlyLot = base.stockEvidence.find(row=>row.model==='legacy').observed_lot_id;
  await assert.rejects(stock(['s0',evidenceOnlyLot,'receipt',2,'2026-12-15T00:00:00Z','unused','test']),/evidence-only/);
  const removal = ['s1','B1','dispatch',-2,'2026-12-15T00:00:00Z','CH-01','test'];
  await stock(removal);
  await stock(removal);
  await assert.rejects(stock(['s2','B1','dispatch',-7,...removal.slice(4)]),/Insufficient stock/);
  assert.equal((await db.query("SELECT quantity FROM retina_inventory.stock_on_hand WHERE lot_id='B1'")).rows[0].quantity,'5.000000');
  await db.exec('SET ROLE anon');
  await assert.rejects(db.exec('SELECT * FROM retina_inventory.employees'),/permission denied/);
  await db.exec('RESET ROLE');
  console.log('PASS: ingestion, raw/typed validation, opening conflict, inventory, invoices, finance controls, posting and replay, Supabase-role access.');
} finally {
  await db.close();
}
