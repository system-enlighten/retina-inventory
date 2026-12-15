import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { performance } from 'node:perf_hooks';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { createInventoryHandler } from '../api/inventory.js';
import { transaction,writeRegister } from '../server/retina/database.js';

const origin='https://retina-load-fixture.example.test';
const configured={RETINA_STAGING_ORIGIN:origin,RETINA_STAGING_SESSION_SECRET:'retina-load-fixture-session-secret',GOOGLE_CLIENT_ID:'load-fixture-client'};
const migrations=['20261215000100_retina_schema.sql','20261215000200_retina_integrity.sql','20261215000300_retina_runtime.sql'];
const batches=(prefix,count,fields)=>Array.from({length:count},(_,i)=>({id:prefix+i,...fields(i)}));
const percentile=(times,position)=>Number([...times].sort((a,b)=>a-b)[Math.ceil(times.length*position)-1].toFixed(2));

test('production read model with mixed-size operational fixtures',async t=>{
  const original=Object.fromEntries(Object.keys(configured).map(key=>[key,process.env[key]]));
  Object.assign(process.env,configured);
  const pg=new PGlite();
  let instrument=null;
  const query=async(sql,params)=>{
    const start=performance.now();
    const result=await pg.query(sql,params);
    if (instrument) {
      instrument.queries++;
      instrument.sqlMs+=performance.now()-start;
      if (sql.includes('jsonb_agg(jsonb_build_array')) {
        instrument.records=result.rows[0]?.records?.length || 0;
        instrument.registerBytes=Buffer.byteLength(JSON.stringify(result.rows[0] || {}));
      }
      if (sql.includes('INSERT INTO retina_inventory.api_register_records')) {
        instrument.registerWriteBytes=(instrument.registerWriteBytes || 0)+Buffer.byteLength(params[1] || '');
      }
    }
    return {...result,rowCount:result.affectedRows || result.rows.length};
  };
  const db={query,connect:async()=>({query,release(){}})};
  try {
    await pg.exec('CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;');
    for (const path of migrations) await pg.exec(await readFile(new URL('../supabase/migrations/'+path,import.meta.url),'utf8'));
    for (const role of ['marketing','sales','accounts','purchase','manufacturing']) {
      const email=role+'@gmail.com';
      await query("INSERT INTO retina_inventory.employees(id,email,status,name) VALUES($1,$1,'Active',$2)",[email,role]);
      await query("INSERT INTO retina_inventory.employee_roles(id,employee_id,role,department_id) VALUES($1,$1,'employee',$2)",[email,role]);
    }
    const note='Synthetic workshop movement. '.repeat(10);
    const state={
      name:'Synthetic Retina',currency:'INR',
      activity:batches('act-',4000,i=>({qty:i%7,note})),
      tables:batches('project-',400,i=>({recordType:'project',name:'Synthetic Project '+i,address:'Synthetic address'})),
      menu:batches('product-',300,i=>({code:'RF-'+i,name:'Synthetic Product '+i,price:10,recipe:{D1:1},specs:{finish:'Fixture'}})),
      ingredients:[{id:'D1',name:'Housing'}],batches:[],
      invoices:batches('invo-',400,i=>({number:'INV-'+i,subtotalCents:1000,totalCents:1180})),
      estimates:batches('estimate-',300,i=>({number:'EST-'+i,totalCents:1000})),
      productIntakes:[
        ...batches('draft-',300,()=>({stage:'Draft',name:'Confidential fixture',description:note})),
        ...batches('published-',40,()=>({stage:'Published',name:'Catalog fixture',documents:[{url:'https://example.test/private'}]})),
      ],
      kots:[],sales:[],warehouseFgInbox:[],readyDispatches:[],pickups:[],generalPurchaseRequests:[],previousPurchases:[],
      purchaseOrders:[],pendingPurchaseReceipts:[],productionPurchaseRequests:[],stockOrders:[],
    };
    await transaction(db,tx=>writeRegister(tx,'production',state,null,{initialRevision:1}));
    const handler=createInventoryHandler({database:()=>db,
      verifier:{verifyIdToken:async({idToken})=>({getPayload:()=>({sub:'fixture-'+idToken.split('@')[0],email:idToken,email_verified:true})})}});
    const request=async(action,headers,body={})=>{
      const res={code:200,headers:{},status(code){this.code=code;return this;},setHeader(key,value){this.headers[key]=value;},
        json(value){this.body=value;return this;}};
      await handler({method:'POST',headers:{origin,...headers},body:{action,...body}},res);
      assert.equal(res.code,200,action+': '+JSON.stringify(res.body));
      return res;
    };
    const metrics={};
    const cookies={};
    for (const role of ['marketing','sales','accounts','purchase','manufacturing']) {
      const loggedIn=await request('me',{authorization:'Bearer '+role+'@gmail.com'});
      const cookie=loggedIn.headers['Set-Cookie'].split(';')[0];
      cookies[role]=cookie;
      const warm=await request('productionLoad',{cookie});
      assert.equal(warm.body.state.productIntakes.length,role==='manufacturing'?340:40);
      if (role!=='manufacturing') {
        assert.deepEqual(warm.body.state.productIntakes[0].documents,[]);
        assert.equal(warm.body.state.tables.length,0);
      }
      if (['sales','accounts'].includes(role)) {
        assert.equal(warm.body.state.salesProjects.length,400);
        assert.equal(warm.body.state.estimates.length,300);
      }
      const timings=[];
      for (let i=0;i<18;i++) {
        const measurement={queries:0,sqlMs:0};
        instrument=measurement;
        const start=performance.now();
        const result=await request('productionLoad',{cookie});
        measurement.ms=performance.now()-start;
        measurement.responseBytes=Buffer.byteLength(JSON.stringify(result.body));
        timings.push(measurement);
        instrument=null;
      }
      const {queries,records,registerBytes,responseBytes}=timings[0];
      metrics[role]={queries,records,registerBytes,responseBytes,p50Ms:percentile(timings.map(result=>result.ms),0.5),
        p95Ms:percentile(timings.map(result=>result.ms),0.95),p50SqlMs:percentile(timings.map(result=>result.sqlMs),0.5)};
    }
    if (process.env.RETINA_ASSERT_SCOPED_READS==='1') {
      assert.equal(metrics.marketing.queries,2);
      assert.equal(metrics.marketing.records,40);
      assert.equal(metrics.sales.queries,2);
      assert.equal(metrics.sales.records,1440);
      assert.equal(metrics.accounts.queries,3);
      assert.equal(metrics.manufacturing.records,5741);
    }
    const writes=[],writeBytes=[];
    let current=await request('productionLoad',{cookie:cookies.manufacturing});
    // Use the normalized warehouse grant used by productionSave.
    await query("UPDATE retina_inventory.employee_roles SET role='store' WHERE employee_id='manufacturing@gmail.com'");
    for (let i=0;i<5;i++) {
      const state=structuredClone(current.body.state);
      state.tables[0].name='Synthetic edit '+i;
      const start=performance.now();
      instrument={queries:0,sqlMs:0};
      await request('productionSave',{cookie:cookies.manufacturing},{state,revision:current.body.revision});
      writes.push(performance.now()-start);
      writeBytes.push(instrument.registerWriteBytes || 0);
      instrument=null;
      current=await request('productionLoad',{cookie:cookies.manufacturing});
    }
    metrics.productionSave={p50Ms:percentile(writes,0.5),p95Ms:percentile(writes,0.95),
      p50RegisterWriteBytes:percentile(writeBytes,0.5)};
    t.diagnostic(JSON.stringify(metrics));
  } finally {
    await pg.close();
    for (const [key,value] of Object.entries(original)) if (value===undefined) delete process.env[key]; else process.env[key]=value;
  }
});
