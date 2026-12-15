import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { createStagingReadyHandler } from '../api/retina-staging-ready.js';
import { validatePreview } from '../scripts/retina-migration/preview-validate.mjs';
import { scanRuntime } from '../scripts/retina-migration/scan-runtime.mjs';
import { verifyProductionSnapshot } from '../server/retina/production-validation.js';

function response() {
  return {
    code:200,body:null,setHeader(){},status(code){this.code=code;return this;},json(body){this.body=body;return this;},
  };
}

test('staging readiness never connects from a production deployment',async()=>{
  let checks=0;
  const normal=async()=>{checks++;return {databaseConnected:true,baselineReady:false};};
  const prod=response();
  await createStagingReadyHandler({environment:()=>'production',check:normal})({method:'GET'},prod);
  assert.equal(prod.code,404);
  assert.equal(checks,0);
  const preview=response();
  await createStagingReadyHandler({environment:()=>'preview',check:normal})({method:'GET'},preview);
  assert.equal(preview.code,503);
  assert.deepEqual(preview.body,{environment:'retina-staging-preview',databaseConnected:true,baselineReady:false});
  assert.equal(checks,1);
  const ready=response();
  await createStagingReadyHandler({environment:()=>'preview',
    check:async()=>({databaseConnected:true,baselineReady:true})})({method:'GET'},ready);
  assert.equal(ready.code,200);
});

test('Preview runner stops before any application requests when the target cannot be attested',async()=>{
  const origin='https://retina-preview-fixture.vercel.app';
  let called=0;
  const fake=async()=>{
    called++;
    return Response.json({error:'Not found'},{status:404});
  };
  await assert.rejects(validatePreview({origin:'https://www.originlightworks.com'},{fetcher:fake}),/protected Vercel Preview origin/);
  assert.equal(called,0);
  await assert.rejects(validatePreview({origin},{fetcher:fake}),/attestation failed/);
  assert.equal(called,1);
  const ready=async()=>Response.json({environment:'retina-staging-preview',databaseConnected:true,baselineReady:true});
  await assert.rejects(validatePreview({origin,cases:[{action:'move',status:200}]},{fetcher:ready}),/synthetic-only fixture run/);
});

test('active server and browser entry points have no legacy runtime calls',async()=>{
  const root=fileURLToPath(new URL('../',import.meta.url));
  const result=await scanRuntime(root);
  assert.deepEqual(result.findings,[]);
  assert.deepEqual(result.missing,[]);
  assert.ok(result.files>=30);
});

test('warehouse issue matches the current workbench recipe and earliest eligible lot',()=>{
  const before={
    tables:[{id:'bench',productionSheetId:'order',lines:[{count:2,recipe:{SKU:2}}]}],
    menu:[],sales:[],activity:[],warehouseIssues:[],batches:[
      {id:'early',ingredient:'SKU',left:6,expiry:'2026-12-31',received:'2026-12-01',condition:'New'},
      {id:'late',ingredient:'SKU',left:9,expiry:'2027-01-31',received:'2026-12-05',condition:'New'},
      {id:'damaged',ingredient:'SKU',left:12,expiry:'2026-12-28',received:'2026-12-01',condition:'Damaged'},
    ],
  };
  const good=structuredClone(before);
  good.batches[0].left=2;
  good.warehouseIssues.push({id:'issue-1',ref:'MAT-1',benchId:'bench',sheetId:'order',stock:[{sku:'SKU',qty:4}]});
  good.activity.push({sku:'SKU',qty:-4});
  assert.doesNotThrow(()=>verifyProductionSnapshot(before,good));
  const wrongLot=structuredClone(good);
  wrongLot.batches[0].left=6;
  wrongLot.batches[1].left=5;
  assert.throws(()=>verifyProductionSnapshot(before,wrongLot),/FEFO allocation/);
  const wrongRecipe=structuredClone(good);
  wrongRecipe.warehouseIssues[0].stock[0].qty=3;
  assert.throws(()=>verifyProductionSnapshot(before,wrongRecipe),/match the workbench recipe/);
});
