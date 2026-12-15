import { performance } from 'node:perf_hooks';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { main,readJson,saveJson,stop } from './common.mjs';

const actions=new Set([
  'me','logout','catalog','saveProduct','move','productionLoad','productionSave','salesProjectCreate',
  'estimateSave','estimateEdit','estimateIssue','estimateDelete','estimatePayment','invoiceGenerate','invoiceEdit','invoiceIssue',
  'invoicePayment','invoiceFollowUp','fgCheckIn','saveDispatchDetails','readyDispatch','pickupUpdate','generalPurchaseRequest',
  'generalPurchaseBill','purchaseOrderSave','purchaseOrderRelease','purchasePrepare','purchaseReceive','purchaseHistoryImport',
  'purchaseHistoryLinkSku','purchaseHistoryDelete','supplierMasterUnlock','accountsLoad','accountsSave',
  'crmLoad','crmSave','crmLocation','serviceLoad','serviceSave','productReliability','intakeUpload','servicePhotoUpload',
  'rdStatus','rdBootstrap','rdLogin','rdLogout','rdLoad','adminRdLoad','rdSaveProject','rdDeleteProject','rdSaveTeam','rdSaveMember',
  'rdSaveIntake','familyCatalogueAi','enlightenProjects','enlightenTechnicalOutput','enlightenApplicationCatalog',
]);
const departments={
  manufacturing:'manufacturing',marketing:'marketing',sales:'sales',purchase:'purchase',
  accounts:'accounts',legal:'legal',hr:'hr',warehouse:'manufacturing',
};
const reads=new Set(['me','catalog','productionLoad','supplierMasterUnlock','accountsLoad','crmLoad','serviceLoad',
  'productReliability','rdStatus','rdLoad','adminRdLoad']);
const expectedRoleCases={
  manufacturing:{productionLoad:200,catalog:200,accountsLoad:403},
  warehouse:{productionLoad:200,catalog:200,accountsLoad:403},
  marketing:{productionLoad:200,catalog:403,accountsLoad:403},
  sales:{productionLoad:200,catalog:200,crmLoad:200,serviceLoad:200,accountsLoad:403},
  purchase:{productionLoad:200,catalog:200,accountsLoad:403},
  accounts:{productionLoad:200,accountsLoad:200},
  legal:{productionLoad:403,accountsLoad:403},
  hr:{productionLoad:403,accountsLoad:403},
};

function safeOrigin(value) {
  let url;
  try { url=new URL(value); } catch { stop('Provide the approved staging Preview origin.'); }
  if (url.protocol!=='https:' || !/^[a-z0-9-]+\.vercel\.app$/.test(url.hostname) ||
      url.port || url.username || url.password || url.origin!==value) {
    stop('Use the exact protected Vercel Preview origin, without a path.');
  }
  return url.origin;
}

async function timed(fetcher,url,options) {
  const start=performance.now();
  const response=await fetcher(url,{...options,redirect:'manual',signal:AbortSignal.timeout(45000)});
  const text=await response.text();
  const ms=Number((performance.now()-start).toFixed(2));
  let json=null;
  try {json=JSON.parse(text);} catch {} // HTML and auth interstitials are checked by status/content type.
  return {status:response.status,ms,bytes:Buffer.byteLength(text),json,type:response.headers.get('content-type') || '',headers:response.headers};
}

function profile(rows) {
  const sorted=rows.map(row=>row.ms).sort((a,b)=>a-b);
  const p=ratio=>sorted[Math.max(0,Math.ceil(sorted.length*ratio)-1)];
  return {requests:rows.length,p50Ms:p(0.5),p95Ms:p(0.95),maxMs:sorted.at(-1),bytes:rows.at(-1)?.bytes || 0,
    failed:rows.filter(row=>!row.pass).length};
}

export async function validatePreview(input,{fetcher=fetch,synthetic=false}={}) {
  const origin=safeOrigin(input.origin);
  const override=input.vercelProtectionBypass;
  const base=override?{'x-vercel-protection-bypass':override}:{};
  const probe=await timed(fetcher,origin+'/api/retina-staging-ready',{method:'GET',headers:base});
  if (probe.json?.environment!=='retina-staging-preview') stop('Preview attestation failed. No application requests were sent.');
  const result={databaseConnected:probe.json.databaseConnected===true,baselineReady:probe.json.baselineReady===true,
    missingPersonas:[],pages:[],checks:[],performance:[],successfulActionCoverage:[]};
  if (probe.status!==200 || !result.databaseConnected || !result.baselineReady) return result;
  const cases=input.cases || [];
  if (!Array.isArray(cases) || cases.length>200 || cases.some(row=>!actions.has(row.action) ||
      !Number.isInteger(row.status) || row.status<200 || row.status>499)) stop('Invalid Preview action cases.');
  if (cases.some(row=>!reads.has(row.action)) && (!synthetic || input.dataset!=='synthetic-only')) {
    stop('Mutating or externally integrated actions require an explicitly isolated synthetic-only fixture run.');
  }
  const personas=input.personas || {};
  const samples=Math.min(30,Math.max(1,Number(input.samplesPerRead || 1)));
  const concurrency=Math.min(8,Math.max(1,Number(input.concurrentReadLimit || 3)));
  if (![samples,concurrency].every(Number.isInteger)) stop('Invalid profile sample or concurrency count.');

  const pageHeaders={...base};
  for (const path of ['/','/sign-in.html']) {
    const response=await timed(fetcher,origin+path,{method:'GET',headers:pageHeaders});
    result.pages.push({page:path,status:response.status,bytes:response.bytes,ms:response.ms,
      pass:response.status===200 && response.type.includes('text/html')});
  }
  const runAction=async(persona,action,body,expected,needs,operationKey)=>{
    const identity=personas[persona];
    if (!identity || typeof identity.cookie!=='string' || !identity.cookie.includes('retina_session=')) return null;
    const headers={...base,Cookie:identity.cookie,Origin:origin,'Content-Type':'application/json'};
    if (operationKey) headers['Idempotency-Key']=operationKey;
    const reply=await timed(fetcher,origin+'/api/inventory',{method:'POST',headers,body:JSON.stringify({...body,action})});
    const dto=reply.json;
    const fieldsMatch=(needs || []).every(field=>Object.hasOwn(dto || {},field));
    const grants=action==='me'?dto?.departments:null;
    const grantMatches=action!=='me' || !departments[persona] || Array.isArray(grants)&&grants.includes(departments[persona]);
    const expiredCookie=action==='me' && reply.status===401;
    return {persona,action,status:reply.status,expected,ms:reply.ms,bytes:reply.bytes,
      pass:reply.status===expected && fieldsMatch && grantMatches,expiredCookie};
  };
  for (const [persona,expectations] of Object.entries(expectedRoleCases)) {
    const login=await runAction(persona,'me',{},200,['email','departments','role']);
    if (!login) {result.missingPersonas.push(persona);continue;}
    result.checks.push(login);
    if (!login.pass) continue;
    for (const [action,status] of Object.entries(expectations)) {
      const runs=[];
      for (let i=0;i<samples;i+=concurrency) {
        const count=Math.min(concurrency,samples-i);
        runs.push(...await Promise.all(Array.from({length:count},()=>runAction(persona,action,{},status))));
      }
      result.checks.push(runs[0]);
      result.performance.push({persona,action,concurrency:Math.min(samples,concurrency),...profile(runs)});
    }
  }
  const usedWrites=new Set();
  for (const item of cases) {
    if (!reads.has(item.action)) {
      if (!/^[a-zA-Z0-9:._-]{1,120}$/.test(item.operationKey || '') || usedWrites.has(item.operationKey)) {
        stop('A synthetic write case requires its own stable idempotency key.');
      }
      usedWrites.add(item.operationKey);
    }
    const step=await runAction(item.persona,item.action,item.body || {},item.status,item.requiredFields,item.operationKey);
    result.checks.push(step || {persona:item.persona,action:item.action,expected:item.status,pass:false,reason:'missing-persona'});
  }
  result.successfulActionCoverage=[...new Set(result.checks.filter(row=>row.pass && row.status>=200 && row.status<300)
    .map(row=>row.action))].sort();
  result.pendingActions=[...actions].filter(action=>!result.successfulActionCoverage.includes(action));
  return result;
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) main(async ([config,out,flag,...extra])=>{
  if (!config || !out || extra.length || (flag && flag!=='--synthetic')) {
    stop('Usage: node preview-validate.mjs <private-preview-config.json> <new-private-results-dir> [--synthetic]');
  }
  const result=await validatePreview(await readJson(config),{synthetic:flag==='--synthetic'});
  await saveJson(join(out,'preview-validation.json'),result);
  console.log('Preview validation written. %d successful actions; %d untested personas.',result.successfulActionCoverage.length,result.missingPersonas.length);
  if (!result.databaseConnected || !result.baselineReady || result.missingPersonas.length || result.pages.some(row=>!row.pass)
    || result.checks.some(row=>!row.pass) || result.performance.some(row=>row.failed)) process.exitCode=2;
});
