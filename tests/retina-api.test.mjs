import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { createInventoryHandler } from '../api/inventory.js';
import { createPickupJobHandler } from '../api/retina-pickup-jobs.js';
import { transaction,writeRegister } from '../server/retina/database.js';
import { bridgeRetinaProductionData } from '../src/accounts/lib/accounting.js';
import { bomDemand,verifyConfiguration } from '../server/retina/production-validation.js';
import { bootstrapRuntime } from '../scripts/retina-migration/bootstrap-runtime.mjs';

const originalActions = [
  'me','logout','catalog','saveProduct','move','productionLoad','productionSave','salesProjectCreate',
  'estimateSave','estimateEdit','estimateIssue','estimateDelete','estimatePayment','invoiceGenerate','invoiceEdit','invoiceIssue',
  'invoicePayment','invoiceFollowUp','fgCheckIn','saveDispatchDetails','readyDispatch','pickupUpdate','generalPurchaseRequest',
  'generalPurchaseBill','purchaseOrderSave','purchaseOrderRelease','purchasePrepare','purchaseReceive','purchaseHistoryImport',
  'purchaseHistoryLinkSku','purchaseHistoryDelete','supplierMasterUnlock','accountsLoad','accountsSave',
  'crmLoad','crmSave','crmLocation','serviceLoad','serviceSave','productReliability','intakeUpload','servicePhotoUpload',
  'rdStatus','rdBootstrap','rdLogin','rdLogout','rdLoad','adminRdLoad','rdSaveProject','rdDeleteProject','rdSaveTeam','rdSaveMember','rdSaveIntake',
  'familyCatalogueAi','enlightenProjects','enlightenTechnicalOutput','enlightenApplicationCatalog',
];
const testSecret='fixture-session-secret-at-least-32-characters';
const actor=name=>name+'@gmail.com';
const origin='https://retina-staging.example.test';
const fixtureStock='D.1';
const date='2026-12-15';
const secret='synthetic-rd-password';
const png=Buffer.from('89504e470d0a1a0a','hex').toString('base64');

function adapter(pg) {
  const query=async(sql,params)=>{
    const result=await pg.query(sql,params);
    return {...result,rowCount:result.affectedRows || result.rows.length};
  };
  return {query,connect:async()=>({query,release(){}})};
}

async function fixture(pg,db) {
  await pg.exec('CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;');
  for (const path of ['20261215000100_retina_schema','20261215000200_retina_integrity','20261215000300_retina_runtime']) {
    await pg.exec(await readFile(new URL('../supabase/migrations/'+path+'.sql',import.meta.url),'utf8'));
  }
  const accounts=[
    ['Accounts Receivable','Asset','receivable'],['Cash','Asset','cash'],['Kotak','Asset','bank'],
    ['Luminaire Sales','Revenue',null],['Customer Advances','Liability',null],['Output IGST','Liability',null],
    ['Output CGST','Liability',null],['Output SGST','Liability',null],
  ];
  const users=[['admin','admin',null,false],['sales','employee','sales',false],['accounts','employee','accounts',false],
    ['purchase','purchase','purchase',false],['warehouse','store','manufacturing',true],
    ['marketing','employee','marketing',false],['legal','employee','legal',false],['hr','employee','hr',false]];
  for (const [name,role,department,isWarehouse] of users) {
    await db.query("INSERT INTO retina_inventory.employees(id,email,status,name,warehouse) VALUES($1,$1,'Active',$2,$3)",
      [actor(name),name,isWarehouse]);
    await db.query('INSERT INTO retina_inventory.employee_roles(id,employee_id,role,department_id) VALUES($1,$1,$2,$3)',
      [actor(name),role,department]);
  }
  for (const [name,type,usage] of accounts) {
    await db.query('INSERT INTO retina_inventory.account_heads(id,name,kind,system_usage) VALUES($1,$1,$2,$3)',[name,type,usage]);
  }
  await pg.exec(`
    INSERT INTO retina_inventory.catalog_items(id,sku,name,category,unit,status) VALUES('D.1','D.1','Fixture Housing','Housing','Nos','Active');
    INSERT INTO retina_inventory.inventory_items(id,catalog_item_id,sku,name,unit) VALUES('D.1','D.1','D.1','Fixture Housing','Nos');
    INSERT INTO retina_inventory.api_catalog_source VALUES('Products','D.1','{"SKU":"D.1","Product Name":"Fixture Housing"}'::jsonb);
    INSERT INTO retina_inventory.workstations (id,name,kind) VALUES('bench-1','Bench 1','Industrial workbench');
    INSERT INTO retina_inventory.finished_goods_handovers (id,status) VALUES('MOCK-1','Ready');
  `);
  const production={name:'Fixture Retina',currency:'INR',tables:[{id:'bench-1',name:'Bench 1',kind:'Industrial workbench',lines:[]}],
    ingredients:[{id:fixtureStock,name:'Fixture Housing',unit:'Nos',life:365}],batches:[],activity:[],kots:[],sales:[],
    menu:[{id:'menu-1',code:'FG-1',name:'Fixture Luminaire',recipe:{[fixtureStock]:1},bomRevision:2,
      sourceBOM:[['','Assembly',1,null,[[fixtureStock,'Housing',1,'Nos',[]]]]]}],
    estimates:[],invoices:[],warehouseFgInbox:[],readyDispatches:[{id:'MOCK-1',jobType:'Mock-up',table:'Fixture',lines:[]}],
    picks:[],pickups:[],previousPurchases:[],pendingPurchaseReceipts:[],purchaseOrders:[],generalPurchaseRequests:[]};
  for (const [domain,data] of [
    ['production',production],['accounts',{heads:accounts.map(row=>row.slice(0,2)),records:[]}],
    ['rd',{members:[],teams:[],projects:[]}],['crm',{leads:[],accounts:[],tariffs:[]}],
    ['service',{projects:[],requests:[],visits:[],contracts:[]}],
    ['supplier',{headers:['Name','Code','Contact','Phone','Email','Street','City','Notes'],rows:[['Fixture Supplier','S1']]}],
  ]) await transaction(db,tx=>writeRegister(tx,domain,data,null,{initialRevision:0}));
  await pg.exec('CREATE ROLE retina_runtime');
  await pg.exec(await readFile(new URL('../supabase/retina-runtime-grants.sql',import.meta.url),'utf8'));
}

function request(handler) {
  const cookies=new Map();
  function response() {
    return {code:200,headers:{},body:null,status(code){this.code=code;return this;},
      setHeader(k,v){this.headers[k]=v;},json(value){this.body=value;return this;}};
  }
  return async (action,name,body={},options={})=>{
    const res=response();
    const jar=cookies.get(name) || new Map();
    const headers={origin,'content-type':'application/json',...options.headers};
    if (name && !jar.has('retina_session')) headers.authorization='Bearer '+actor(name);
    if (name && jar.size) headers.cookie=[...jar].map(([k,v])=>k+'='+v).join('; ');
    await handler({method:options.method || 'POST',headers,body:{action,...body}},res);
    if (name) {
      for (const cookie of [res.headers['Set-Cookie']].flat().filter(Boolean)) {
        const match=/^([^=]+)=([^;]*)/.exec(cookie);
        if (match?.[2]) jar.set(match[1],match[2]);
        else if (match) jar.delete(match[1]);
      }
      cookies.set(name,jar);
    }
    return res;
  };
}

test('Retina Vercel action contract on synthetic PostgreSQL',async t=>{
  const ctx=await fixtureContext();
  const {pg,db,call}=ctx;
  const completed=new Set();
  const ok=async(action,role,body,options)=>{
    const res=await call(action,role,body,options);
    assert.equal(res.code,200,action+': '+JSON.stringify(res.body));
    assert.ok(res.body);
    completed.add(action);
    return res.body;
  };
  try {
    for (const action of originalActions) {
      const res=await call(action,null);
      assert.equal(res.code,action==='logout'?200:401,action);
    }
    for (const [user,department] of [['legal','legal'],['hr','hr'],['marketing','marketing'],['warehouse','manufacturing']]) {
      assert.deepEqual((await ok('me',user)).departments,[department]);
    }
    assert.equal((await call('me','legal',{}, {headers:{origin:'https://wrong.example.test'}})).code,403);
    assert.equal((await call('productionLoad','legal')).code,403);
    assert.equal((await call('accountsLoad','sales')).code,403);
    assert.equal((await ok('supplierMasterUnlock','purchase',{password:'fixture-supplier-gate'})).headers.length,8);
    assert.equal((await call('supplierMasterUnlock','purchase',{password:'wrong'})).code,403);
    const move={type:'IN',id:'fixture-move-1',reference:'MV1',items:[{sku:fixtureStock,quantity:20,location:'A'}]};
    await ok('move','warehouse',move);
    assert.equal((await ok('move','warehouse',move)).duplicate,true);
    assert.equal((await call('move','warehouse',{...move,items:[{sku:fixtureStock,quantity:21}]})).code,409);
    await ok('saveProduct','admin',{category:'Driver',number:2,fields:{code:'Driver Two'},status:'Active'});
    assert.equal((await ok('catalog','warehouse')).stock[0].Quantity,'20.000000');
    assert.deepEqual((await ok('catalog','sales')).stock,[]);
    const firstPage=await ok('catalog','sales',{limit:1});
    assert.ok(firstPage.nextCursor);
    assert.equal((await ok('catalog','sales',{limit:1,cursor:firstPage.nextCursor})).products.length,1);
    const salesProject=randomUUID();
    await ok('salesProjectCreate','sales',{estimate:{id:salesProject,name:'Project One'}});
    const estimate={id:randomUUID(),name:'Project One',gstMode:'interstate',items:[{sku:'FG-1',name:'Fixture',count:1,cents:10000,hsn:'001'}],
      source:{localProjectId:salesProject}};
    const draft={...estimate,id:randomUUID()};
    await ok('estimateSave','sales',{estimate:draft});
    await ok('estimateEdit','sales',{estimate:{...draft,name:'Updated draft'}});
    await ok('estimateDelete','sales',{estimate:{id:draft.id}});
    await ok('estimateIssue','sales',{estimate:{...estimate,revision:0}});
    await ok('estimatePayment','sales',{estimate:{id:estimate.id,revision:0,cents:2000,reference:'ADV-1'}});
    let current=await ok('productionLoad','warehouse');
    const sheet=current.state.productionSheets[0];
    const clone=structuredClone(current.state);
    clone.tables.find(row=>row.id==='bench-1').productionSheetId=sheet.id;
    clone.productionSheets[0].bench='Bench 1';
    clone.menu.push({id:'fixture-bom',name:'Second fixture',code:'FG-2',bomRevision:1,recipe:{[fixtureStock]:2},
      sourceBOM:[['','Assembly',1,null,[['','Subassembly',2,null,[[fixtureStock,'Housing',1,'Nos',[]]]]]]]});
    clone.warehouseFgInbox.push({id:'FG-1',productionSheetId:sheet.id,estimateId:estimate.id,jobType:'Sale',table:'Project One',
      lines:[{code:'FG-1',name:'Fixture',hsn:'001',price:100,count:1}]});
    await ok('productionSave','warehouse',{state:clone,revision:current.revision});
    assert.equal((await db.query("SELECT count(*) AS n FROM retina_inventory.bom_nodes WHERE revision_id=$1",[JSON.stringify(['fixture-bom','1'])])).rows[0].n,3);
    assert.equal((await call('productionSave','warehouse',{state:clone,revision:current.revision})).code,409);
    await ok('fgCheckIn','warehouse',{estimate:{id:'FG-1',rack:'R1',crate:'C1',packages:1}});
    const invoice=(await ok('invoiceGenerate','accounts',{estimate:{readyId:'FG-1',customerName:'Fixture Customer'}})).estimate;
    assert.equal(invoice.totalCents,11800);
    await ok('invoiceEdit','accounts',{estimate:{id:invoice.id,note:'Fixture note'}});
    await ok('invoiceIssue','accounts',{estimate:{id:invoice.id}});
    await ok('invoiceFollowUp','sales',{estimate:{id:invoice.id,note:'Fixture reminder'}});
    await ok('invoicePayment','accounts',{estimate:{id:invoice.id,reference:'RECEIPT-1',cents:9800,method:'Cash'}});
    await ok('invoicePayment','accounts',{estimate:{id:invoice.id,reference:'RECEIPT-1',cents:9800,method:'Cash'}});
    const paymentResult=await db.query('SELECT outstanding_minor FROM retina_inventory.invoice_balances WHERE id=$1',[invoice.id]);
    assert.equal(String(paymentResult.rows[0].outstanding_minor),'0');
    const accountResult=await ok('accountsLoad','accounts');
    assert.equal(accountResult.data.records.filter(row=>row.reference==='RECEIPT-1').length,1);
    const nextAccount=await ok('accountsSave','accounts',{revision:accountResult.revision,change:{type:'saveTransaction',
      row:{date,amount:10,reference:'CONTRA-1',entryType:'Contra',fromAccount:'Cash',toAccount:'Kotak'}}});
    assert.ok(nextAccount.data.records.some(row=>row.reference==='CONTRA-1'));
    assert.equal((await db.query("SELECT count(*) AS n FROM retina_inventory.party_ledger WHERE kind='invoice_payment'")).rows[0].n,1);
    assert.equal((await db.query("SELECT count(*) AS n FROM retina_inventory.cash_book WHERE kind='contra'")).rows[0].n,1);
    assert.equal((await db.query("SELECT count(*) AS n FROM retina_inventory.bank_book WHERE kind='contra'")).rows[0].n,1);
    current=await ok('productionLoad','warehouse');
    const report=bridgeRetinaProductionData(current.state,nextAccount.data);
    assert.equal(report.invoices.find(row=>row.id===invoice.id).outstandingPaise,0);
    await ok('pickupUpdate','warehouse',{estimate:{id:current.state.pickups[0].id,status:'Picked Up',transporter:'Test carrier',recipient:'Recipient'}});
    await ok('saveDispatchDetails','warehouse',{estimate:{id:'MOCK-1',rack:'R1',crate:'C1',packages:1,recipient:'Recipient',transport:'Test carrier',challan:'CH-TEST'}});
    await ok('readyDispatch','warehouse',{estimate:{id:'MOCK-1'}});
    const componentPO={id:'fixture-po-1',supplier:'Fixture Supplier',currency:'INR',lines:[{sku:fixtureStock,qty:5,cents:400}]};
    const po=(await ok('purchaseOrderSave','purchase',{estimate:componentPO})).estimate;
    await ok('purchaseOrderRelease','purchase',{estimate:{id:po.id}});
    const receipt={id:'fixture-receipt-1',sku:fixtureStock,supplier:'Fixture Supplier',description:'Fasteners',verified:true,po:po.ref,
      invoice:'BILL-1',invoiceDate:date,received:date,qty:2,condition:'New',cost:'4.00'};
    await ok('purchasePrepare','purchase',{estimate:{rows:[receipt]}});
    await ok('purchaseReceive','warehouse',{estimate:{id:receipt.id,room:'A',shelf:'B'}});
    assert.equal((await ok('purchaseReceive','warehouse',{estimate:{id:receipt.id,room:'A',shelf:'B'}})).estimate.received,0);
    const general={id:'fixture-general-1',name:'Paper',category:'Office supplies',qty:3,unit:'pcs'};
    await ok('generalPurchaseRequest','accounts',{estimate:general});
    const genOrder={id:'fixture-gen-po-1',supplier:'Fixture Supplier',currency:'INR',requestId:general.id,lines:[{sku:'',qty:3,cents:500}]};
    await ok('purchaseOrderSave','purchase',{estimate:genOrder});
    await ok('purchaseOrderRelease','purchase',{estimate:{id:genOrder.id}});
    await ok('generalPurchaseBill','accounts',{estimate:{id:general.id,invoice:'BILL-2',date,cents:500}});
    const prior={id:'fixture-prior-1',description:'Fixture Housing',invoice:'OLD-1',supplier:'Fixture Supplier',invoiceDate:date,qty:1,cost:2};
    await ok('purchaseHistoryImport','purchase',{estimate:{rows:[prior]}});
    await ok('purchaseHistoryLinkSku','purchase',{estimate:{ids:[prior.id],sku:fixtureStock}});
    await ok('purchaseHistoryDelete','purchase',{estimate:{ids:[prior.id]}});
    assert.equal((await ok('catalog','warehouse')).stock[0].Quantity,'22.000000');
    assert.equal((await db.query("SELECT status FROM retina_inventory.inbound_receipts WHERE id=$1",[receipt.id])).rows[0].status,'Received');
    assert.equal((await db.query("SELECT count(*) AS n FROM retina_inventory.dispatches")).rows[0].n,2);
    const staged=await ok('productionLoad','warehouse');
    const direct={id:'DIRECT-LINE-1',name:'Fixture Housing',code:fixtureStock,count:1,circuit:'C1',recipe:{[fixtureStock]:1}};
    staged.state.tables.find(row=>row.id===salesProject).directLines=[direct];
    await ok('productionSave','warehouse',{revision:staged.revision,state:staged.state});
    const transit=await ok('productionLoad','warehouse');
    const next=structuredClone(transit.state);
    next.tables.find(row=>row.id===salesProject).directLines=[];
    next.sales.push({id:'DIRECT-1',ref:'CH-DIRECT',projectId:salesProject,jobType:'Direct stock dispatch',method:'Delivery Challan',total:0,lines:[direct]});
    assert.equal((await call('productionSave','warehouse',{revision:transit.revision,state:next})).code,409);
    const chosen=next.batches.find(row=>row.id===receipt.id);
    chosen.left--;
    next.activity.push({name:'Fixture Housing ('+fixtureStock+')',date,qty:-1,unit:'Nos',reason:'Direct stock dispatch · CH-DIRECT'});
    await ok('productionSave','warehouse',{revision:transit.revision,state:next});
    assert.equal((await ok('catalog','warehouse')).stock[0].Quantity,'21.000000');
    await ok('crmLocation','sales',{latitude:12,longitude:77});
    await ok('crmLoad','sales');
    await ok('crmSave','sales',{revision:0,change:{type:'lead',name:'Fixture lead'}});
    const service=await ok('serviceLoad','sales');
    await ok('serviceSave','sales',{revision:service.revision,change:{type:'project',name:'Service project'}});
    await ok('productReliability','warehouse');
    const upload=await ok('servicePhotoUpload','sales',{name:'service.png',encoded:png});
    assert.equal((await ok('servicePhotoUpload','sales',{name:'service.png',encoded:png})).url,upload.url);
    await ok('intakeUpload','warehouse',{name:'intake.png',encoded:png});
    assert.equal((await call('servicePhotoUpload','sales',{name:'bad.png',encoded:'aGVsbG8='})).code,400);
    assert.equal((await db.query('SELECT count(*) AS n FROM retina_inventory.attachments')).rows[0].n,2);
    assert.equal((await ok('rdStatus','admin')).bootstrapAllowed,true);
    await ok('rdBootstrap','admin',{memberId:'fixture-lead',name:'Fixture Lead',password:secret});
    await ok('rdLogin','admin',{memberId:'fixture-lead',password:secret});
    const rd=await ok('rdLoad','admin');
    assert.equal(rd.isLead,true);
    const member=(await ok('rdSaveMember','admin',{member:{memberId:'fixture-team-user',name:'Fixture Member',role:'member',password:secret}})).member;
    const team=(await ok('rdSaveTeam','admin',{team:{name:'Prototype Team',memberIds:[member.id]}})).team;
    const confidential=(await ok('rdSaveProject','admin',{project:{name:'Fixture Prototype',code:'RP-1',teamIds:[team.id]}})).project;
    const admin=await ok('adminRdLoad','admin');
    assert.equal(admin.members.every(v=>!Object.hasOwn(v,'hash')&&!Object.hasOwn(v,'salt')),true);
    await ok('rdSaveIntake','admin',{intake:{id:'INT-1',name:'Published Fixture',projectId:confidential.id,stage:'Published',
      documents:[{customerVisible:false,url:upload.url}]}});
    assert.deepEqual((await ok('productionLoad','marketing')).state.productIntakes[0].documents,[]);
    await ok('rdDeleteProject','admin',{id:confidential.id});
    await ok('rdLogout','admin');
    await ok('familyCatalogueAi','warehouse',{text:'Fixture'});
    await ok('enlightenProjects','sales');
    await ok('enlightenTechnicalOutput','sales',{projectId:'fake-project'});
    await ok('enlightenApplicationCatalog','sales');
    await ok('logout','admin');
    const sent=[];
    const cron=request(createPickupJobHandler({database:()=>db,send:async job=>sent.push(job.id),secret:()=>secret}));
    assert.equal((await cron('',null,{}, {method:'GET'})).code,401);
    assert.equal((await cron('',null,{}, {method:'GET',headers:{authorization:'Bearer '+secret}})).body.sent,1);
    assert.equal((await cron('',null,{}, {method:'GET',headers:{authorization:'Bearer '+secret}})).body.sent,0);
    assert.equal(sent.length,1);
    assert.deepEqual([...completed].sort(),[...originalActions].sort());
    t.diagnostic(completed.size+' original actions exercised through successful isolated requests');
  } finally {
    ctx.restore();
    await pg.close();
  }
});

test('configured electrical ranges and nested BOM quantities are verified on the server',()=>{
  const h={housings:{'1':{finished:false,variants:{a:['10']},options:[['F1','a','1','2']]}},
    led:{'1':[['LED','','5W','','12V']]},drivers:{'2':[['DRV','CV','12V','','8W']]}};
  const selection={housing:'Housing-1',variant:'a',led:'1',driver:'2',code:'F1',finished:false};
  const limits=new Map([['1','10W']]);
  assert.equal(verifyConfiguration(selection,h,limits),true);
  assert.equal(verifyConfiguration({...selection,variant:'missing'},h,limits),false);
  assert.equal(verifyConfiguration(selection,h,new Map([['1','8W']])),false);
  assert.deepEqual([...bomDemand([{count:2,recipe:{'A':1},sourceBOM:[['','Group',3,'',[['B','Part',2,'',[]]]]]}],{nested:true})],
    [['A',2000000],['B',12000000]]);
});

test('runtime initialization requires an applied Phase 2 baseline and retains the source revision',async()=>{
  const pg=new PGlite();
  const db=adapter(pg);
  try {
    await fixture(pg,db);
    await pg.exec('DELETE FROM retina_inventory.api_registers; DELETE FROM retina_inventory.api_catalog_source;');
    const rows=words=>words.map((value,i)=>({number:i+3,cells:value.map(v=>({effectiveValue:{stringValue:v}}))}));
    const production={name:'Staging fixture',currency:'INR',tables:[],ingredients:[],batches:[],menu:[],kots:[],sales:[],activity:[],
      accountsRegister:{records:[{id:'do-not-leak'}]}};
    const dedicated={heads:[['Cash','Asset']],records:[]};
    const plan={snapshotSha:'a'.repeat(64),production,accounts:dedicated,rd:{},service:{},crm:{},postedJournals:new Set(),
      registrations:{'Retina Production Register':{revision:7},'Retina Accounts Register':{revision:5,data:dedicated}},snapshot:{workbooks:[
        {roles:['primary','script'],sheets:[]},{roles:['supplier'],sheets:[{properties:{title:'Supplier Master'},
          rows:rows([['Name','Code','Contact','Phone','Email','Street','City','Notes'],['Fixture Supplier','01']])}]},
      ]}};
    await assert.rejects(bootstrapRuntime(db,plan),/exact Phase 2 import baseline/);
    await db.query("INSERT INTO retina_inventory.import_runs(snapshot_sha,source_manifest,policy_sha,applied_at) VALUES($1,'[]','fixture',now())",[plan.snapshotSha]);
    await bootstrapRuntime(db,plan);
    await bootstrapRuntime(db,plan);
    const result=await db.query("SELECT revision,properties FROM retina_inventory.api_registers WHERE domain='production'");
    assert.equal(Number(result.rows[0].revision),7);
    assert.equal(Object.hasOwn(result.rows[0].properties,'accountsRegister'),false);
  } finally { await pg.close(); }
});

async function fixtureContext() {
  const vars={RETINA_STAGING_ORIGIN:origin,RETINA_STAGING_SESSION_SECRET:testSecret,GOOGLE_CLIENT_ID:'fixture-client',
    RETINA_SUPPLIER_MASTER_PASSWORD:'fixture-supplier-gate',RETINA_GEOCODING_KEY:'fixture-map',
    RETINA_ADVANCE_CLEARING_HEAD:'Kotak',ENLIGHTEN_API_URL:'https://enlighten.example.test/mock',
    ENLIGHTEN_CONNECTOR_SECRET:'fixture-connector'};
  const backup=Object.fromEntries(Object.keys(vars).map(key=>[key,process.env[key]]));
  Object.assign(process.env,vars);
  const pg=new PGlite();
  const db=adapter(pg);
  await fixture(pg,db);
  let lock=Promise.resolve();
  const enter=async()=>{
    const slot=lock;
    let unlock;
    lock=new Promise(resolve=>{unlock=resolve;});
    await slot;
    await pg.exec('SET ROLE retina_runtime');
    return async()=>{try {await pg.exec('RESET ROLE');} finally {unlock();}};
  };
  const runtime={
    query:async(sql,params)=>{
      const release=await enter();
      try {return await db.query(sql,params);}
      finally {await release();}
    },
    connect:async()=>({query:db.query,release:await enter()}),
  };
  const files=new Map();
  const call=request(createInventoryHandler({
    database:()=>runtime,
    verifier:{verifyIdToken:async({idToken})=>({getPayload:()=>({sub:'fixture-'+idToken.split('@')[0],email:idToken,email_verified:true})})},
    externalFetch:async url=>String(url).includes('maps.googleapis.com')?
      ({ok:true,json:async()=>({status:'OK',results:[{address_components:[{types:['locality'],long_name:'Fixture City'}]}]})}):
      ({ok:true,json:async()=>({ok:true,projects:[],output:{items:[]}})}),
    drive:{folder:'fake-folder',drive:{files:{
      generateIds:async()=>({data:{ids:[randomUUID()]}}),
      create:async({requestBody})=>{const data={...requestBody,webViewLink:'https://drive.google.com/file/d/'+requestBody.id+'/view'};files.set(data.id,data);return {data};},
      get:async({fileId})=>({data:files.get(fileId)}),
    }}},
    enrich:async()=>({product:{name:'Fixture product'}}),enlightenDatabase:()=>({query:async()=>({rows:[]})}),
  }));
  return {pg,db,call,restore(){for(const [key,value] of Object.entries(backup)) if(value===undefined) delete process.env[key];else process.env[key]=value;}};
}
