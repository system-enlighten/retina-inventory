import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir,mkdtemp,readFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { join,resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import pg from 'pg';
import { transaction,writeRegister } from '../server/retina/database.js';
import { loadDomain,productionCommand } from '../server/retina/register-service.js';

const migrationNames=['20261215000100_retina_schema.sql','20261215000200_retina_integrity.sql','20261215000300_retina_runtime.sql'];
const register={name:'Synthetic Retina',currency:'INR',tables:[],ingredients:[],batches:[],menu:[],kots:[],sales:[],activity:[]};
const access={canWarehouse:true,canWrite:true};
const fixtureDay='2026-12-15';

async function localPort() {
  const listener=createServer();
  return new Promise((resolvePort,reject)=>{
    listener.once('error',reject);
    listener.listen(0,'127.0.0.1',()=>{
      const {port}=listener.address();
      listener.close(error=>error?reject(error):resolvePort(port));
    });
  });
}

test('native PostgreSQL serializes simultaneous stock, payment, receipt and production writes',{
  skip:!process.env.RETINA_RUN_NATIVE_TESTS,timeout:90000,
},async t=>{
  const {default:EmbeddedPostgres}=await import('embedded-postgres');
  const root=resolve('work','retina-native-test');
  await mkdir(root,{recursive:true});
  const folder=await mkdtemp(join(root,'isolated-'));
  const port=await localPort();
  const user='retina_fixture_owner',password=randomUUID();
  const logs=[];
  const node=new EmbeddedPostgres({databaseDir:folder,user,password,port,persistent:true,autoRehydrateSymlinks:true,
    postgresFlags:['-c','listen_addresses=127.0.0.1'],onLog:log=>logs.push(String(log).trim().slice(0,300))});
  let started=false,pool;
  try {
    await node.initialise();
    await node.start();
    started=true;
    pool=new pg.Pool({host:'127.0.0.1',port,user,password,database:'postgres',max:6});
    await pool.query('CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role; CREATE ROLE retina_runtime;');
    for (const file of migrationNames) await pool.query(await readFile(new URL('../supabase/migrations/'+file,import.meta.url),'utf8'));
    await pool.query(`
      INSERT INTO retina_inventory.employees(id,email,name,status) VALUES('actor','fixture@gmail.com','Fixture','Active');
      INSERT INTO retina_inventory.employee_roles(id,employee_id,role,department_id) VALUES('actor','actor','admin','accounts');
      INSERT INTO retina_inventory.parties(id,name,kind) VALUES('party','Fixture Party','Customer');
      INSERT INTO retina_inventory.account_heads(id,name,kind,system_usage) VALUES
        ('cash','Cash','Asset','cash'),('ar','Accounts Receivable','Asset','receivable');
      INSERT INTO retina_inventory.invoices(id,number,party_id,currency,status,total_minor,historical_advance_minor,posting_enabled) VALUES
        ('invoice-race','INV-RACE','party','INR','Issued',100,0,true),
        ('invoice-replay','INV-REPLAY','party','INR','Issued',100,0,true);
      INSERT INTO retina_inventory.catalog_items(id,sku,name,category,unit,status) VALUES('ITEM-1','ITEM-1','Fixture','Housing','Nos','Active');
      INSERT INTO retina_inventory.inventory_items(id,catalog_item_id,sku,name,unit) VALUES('ITEM-1','ITEM-1','ITEM-1','Fixture','Nos');
      INSERT INTO retina_inventory.stock_locations(id,source_label) VALUES('loc','Fixture');
    `);
    await pool.query(`
      INSERT INTO retina_inventory.stock_lots(id,item_id,location_id,condition) VALUES('lot','ITEM-1','loc','New');
      SELECT retina_inventory.post_stock_movement('seed','lot','receipt',10,now(),'FIXTURE','actor');
    `);
    const measurements={};
    async function parallel(label,first,second,assertion) {
      const start=performance.now();
      const pair=await Promise.allSettled([first(),second()]);
      measurements[label]=Number((performance.now()-start).toFixed(2));
      assertion(pair);
    }
    const post=(id,invoice,reference,amount)=>()=>pool.query('SELECT * FROM retina_inventory.post_invoice_payment($1,$2,$3,$4,$5,$6,$7,$8)',
      [id,invoice,reference,amount,fixtureDay,'cash','ar','actor']);
    const one=(pair,code)=>{
      assert.equal(pair.filter(result=>result.status==='fulfilled').length,1);
      assert.equal(pair.find(result=>result.status==='rejected').reason.code,code);
    };
    await parallel('invoiceBalanceRaceMs',post('pay-a','invoice-race','REF-A',70),post('pay-b','invoice-race','REF-B',70),pair=>one(pair,'P0001'));
    await parallel('invoiceReplayMs',post('same','invoice-replay','REF-REPEAT',50),post('same','invoice-replay','REF-REPEAT',50),pair=>{
      assert.equal(pair.every(row=>row.status==='fulfilled'),true);
      assert.equal(pair[0].value.rows[0].journal_id,pair[1].value.rows[0].journal_id);
    });
    const issue=id=>()=>pool.query("SELECT retina_inventory.post_stock_movement($1,'lot','issue',-7,clock_timestamp(),'FIXTURE','actor')",[id]);
    await parallel('stockBalanceRaceMs',issue('issue-a'),issue('issue-b'),pair=>one(pair,'P0001'));
    assert.equal((await pool.query("SELECT quantity::text FROM retina_inventory.stock_on_hand WHERE lot_id='lot'")).rows[0].quantity,'3.000000');
    assert.equal((await pool.query("SELECT count(*)::int AS n FROM retina_inventory.invoice_payments")).rows[0].n,2);
    assert.equal((await pool.query("SELECT COUNT(*)::int AS n FROM retina_inventory.cash_book WHERE kind='invoice_payment'")).rows[0].n,2);
    assert.equal((await pool.query("SELECT COUNT(*)::int AS n FROM retina_inventory.party_ledger WHERE kind='invoice_payment'")).rows[0].n,2);
    const receipt={id:'fixture-receipt',sku:'ITEM-1',received:fixtureDay,invoiceDate:fixtureDay,invoice:'REF-INVOICE',
      condition:'New',qty:2,supplier:'Fixture Supplier',cost:'1.00',description:'Fixture supply'};
    const production={...register,ingredients:[{id:'ITEM-1',name:'Fixture',unit:'Nos',life:365}],pendingPurchaseReceipts:[receipt]};
    await transaction(pool,tx=>writeRegister(tx,'production',production,null,{initialRevision:1}));
    const received=()=>productionCommand(pool,{action:'purchaseReceive',email:'fixture@gmail.com',employeeId:'actor',
      estimate:{id:receipt.id,room:'A',shelf:'B'}},access);
    await parallel('purchaseReceiptRetryMs',received,received,pair=>{
      assert.ok(pair.every(row=>row.status==='fulfilled'),JSON.stringify(pair.map(row=>row.reason?.message || row.status)));
      assert.equal(pair.reduce((sum,row)=>sum+row.value.estimate.received,0),1);
    });
    const state=await loadDomain(pool,'production');
    const edit=name=>()=>productionCommand(pool,{action:'productionSave',email:'fixture@gmail.com',employeeId:'actor',
      revision:state.revision,state:{...state.state,name}},access);
    await parallel('productionRevisionRaceMs',edit('Edit one'),edit('Edit two'),pair=>{
      assert.equal(pair.filter(result=>result.status==='fulfilled').length,1);
      assert.equal(pair.find(result=>result.status==='rejected').reason.status,409);
    });
    t.diagnostic(JSON.stringify(measurements));
  } catch (error) {
    if (!started && logs.length) t.diagnostic(logs.slice(-5).join(' / '));
    throw error;
  } finally {
    if (pool) await pool.end();
    if (started) await node.stop();
  }
});
