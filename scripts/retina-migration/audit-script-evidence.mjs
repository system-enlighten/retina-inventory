import { readFile,readdir } from 'node:fs/promises';
import { join,resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { main,readJson,saveJson,sha,stop } from './common.mjs';

const normalize=source=>source.replace(/\r\n/g,'\n').trimEnd();
const functions=source=>[...source.matchAll(/^\s*function\s+([\w$]+)\s*\(/gm)].map(match=>match[1]);
const ported={
  doGet:'Staging connectivity or runtime diagnostics',
  doPost:'Preserved Vercel action dispatcher',
  setupRetinaSheets:'PostgreSQL migrations and staging bootstrap',
  retinaMaybeCreatePickupRequest_:'Transactional pickup outbox and protected Vercel worker',
};

export async function auditScriptEvidence(evidence,inventory,root) {
  if (evidence.format!=='retina-script-evidence-v1' || !Array.isArray(evidence.versions) || !evidence.versions.length ||
      inventory.format!=='retina-trigger-inventory-v1' || !Array.isArray(inventory.owners) || !inventory.owners.length) {
    stop('Supply the versioned Apps Script export and an owner-reviewed trigger inventory.');
  }
  const path=join(root,'apps-script');
  const tracked=await readdir(path);
  const baseline=new Map(await Promise.all(tracked.filter(name=>/\.(gs|json|html)$/.test(name)).map(async name=>
    [name,normalize(await readFile(join(path,name),'utf8'))])));
  const versions=[];
  const deployedHandlers=new Set();
  for (const entry of evidence.versions) {
    if (!Number.isSafeInteger(entry.metadata?.versionNumber) || !Array.isArray(entry.files)) stop('Apps Script version evidence is incomplete.');
    const files=[];
    const seen=new Set();
    for (const file of entry.files) {
      const ext={SERVER_JS:'gs',HTML:'html',JSON:'json'}[file.type];
      if (!ext || typeof file.source!=='string' || typeof file.name!=='string') stop('Unexpected Apps Script file record.');
      const name=file.name.endsWith('.'+ext)?file.name:file.name+'.'+ext;
      const observed=normalize(file.source);
      const declared=functions(observed);
      for (const handler of declared) deployedHandlers.add(handler);
      seen.add(name);
      const expected=baseline.get(name);
      files.push({name,status:expected===undefined?'additional-deployed-file':observed===expected?'match':'different-source',
        trackedSha:expected!==undefined?sha(expected):null,deployedSha:sha(observed),handlers:declared});
    }
    for (const name of baseline.keys()) if (!seen.has(name)) files.push({name,status:'missing-deployed-file'});
    versions.push({version:entry.metadata.versionNumber,files});
  }
  const owners=inventory.owners.map((owner,index)=>{
    if (!Array.isArray(owner.triggers) || !Array.isArray(owner.externalCallers)) stop('Every owner entry needs explicit trigger and caller arrays.');
    const entries=[...owner.triggers,...owner.externalCallers].map(item=>({
      handler:item.handler,kind:item.kind,schedule:item.schedule || null,enabled:item.enabled ?? null,
      handlerLocated:deployedHandlers.has(item.handler),
      candidateReplacement:ported[item.handler] || null,
      state:item.enabled===false?'confirm-retired':'owner-verification-required',
    }));
    return {ownerIndex:index+1,attested:owner.attested===true,entries};
  });
  const blocking=versions.some(version=>version.files.some(file=>file.status!=='match')) ||
    owners.some(owner=>!owner.attested || owner.entries.some(item=>item.state==='owner-verification-required'));
  return {versions,owners,blocking};
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) main(async ([scriptPath,inventoryPath,output,checkout,...extra])=>{
  if (!scriptPath || !inventoryPath || !output || extra.length) {
    stop('Usage: node audit-script-evidence.mjs <versioned-script.json> <owner-triggers.json> <new-private-report.json> [checkout]');
  }
  const result=await auditScriptEvidence(await readJson(scriptPath),await readJson(inventoryPath),resolve(checkout || '.'));
  await saveJson(output,result);
  console.log('Private deployed source and trigger review written for %d version(s).',result.versions.length);
  if (result.blocking) process.exitCode=2;
});
