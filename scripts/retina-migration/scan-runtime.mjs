import { stat,readFile,readdir } from 'node:fs/promises';
import { resolve,relative,dirname } from 'node:path';
import { pathToFileURL } from 'node:url';
import { main,stop } from './common.mjs';

const denied=[
  ['Sheets API endpoint',/\bsheets\.googleapis\.com\b/i],
  ['Google Sheets workbook endpoint',/docs\.google\.com\/spreadsheets\//i],
  ['Apps Script endpoint',/script\.(?:google|googleusercontent)\.com\b/i],
  ['Google SDK Sheets runtime',/\bgoogle\.(?:sheets|spreadsheet)\b|\bspreadsheets\.values\b|googleapis\/[^'"\s]*\/sheets\b/i],
  ['Apps Script runtime',/\b(?:SpreadsheetApp|LockService|MailApp|ContentService)\s*\./],
  ['Retired live configuration',/\b(?:GOOGLE_SHEET_ID|RETINA_SCRIPT_URL|RETINA_SHARED_SECRET|RETINA_PURCHASE_HISTORY_SHEET_ID)\b/],
];
const extensions=['','.js','.mjs','.jsx','.ts','.json','.html','.css'];
const textSource=/\.(html|js|mjs|jsx|ts|tsx|css|json)$/i;
const normalize=file=>file.replaceAll('\\','/');
const safeChild=(root,path)=>{
  const rel=normalize(relative(root,path));
  return rel && !rel.startsWith('../') && rel!=='..' && !rel.includes(':');
};

async function regular(path) { return (await stat(path).catch(()=>null))?.isFile() || false; }
async function resolveModule(root,parent,ref) {
  if (!(ref.startsWith('.')||ref.startsWith('/')) || ref.startsWith('//')) return null;
  const clean=ref.split(/[?#]/)[0];
  const base=clean.startsWith('/')?resolve(root,'.'+clean):resolve(dirname(parent),clean);
  if (!safeChild(root,base)) return null;
  for (const entry of [base,resolve(root,'public','.'+clean)].filter(p=>safeChild(root,p))) {
    for (const suffix of extensions) if (await regular(entry+suffix)) return entry+suffix;
  }
  return null;
}

export async function scanRuntime(root) {
  const api=await readdir(resolve(root,'api'),{recursive:true});
  const queue=['index.html','sign-in.html',...api.filter(path=>/\.(m?js|ts)$/i.test(path)).map(path=>'api/'+path)]
    .map(path=>resolve(root,path));
  const seen=new Set(),findings=[],missing=[];
  for (const file of queue) {
    if (seen.has(file)) continue;
    seen.add(file);
    if (!textSource.test(file)) continue;
    const path=normalize(relative(root,file));
    if (!await regular(file)) {missing.push({path,dependency:'entry'});continue;}
    const content=await readFile(file,'utf8');
    for (const [rule,regex] of denied) {
      const candidate=regex.exec(content);
      if (candidate) findings.push({path,line:content.slice(0,candidate.index).split('\n').length,rule});
    }
    const imports=[...content.matchAll(/\b(?:import|export)\s+(?:[^'";\n]*?\s+from\s*)?['"]([^'"\n]+)['"]|\bimport\s*\(\s*['"]([^'"\n]+)['"]/g)]
      .map(match=>match[1] || match[2]);
    const scripts=path.endsWith('.html')?[...content.matchAll(/<script\b[^>]*?\bsrc=['"]([^'"]+)['"]/gi)].map(match=>match[1]):[];
    for (const ref of new Set([...imports,...scripts])) {
      if (!ref.startsWith('.') && !ref.startsWith('/') || ref.startsWith('//')) continue;
      const resolved=await resolveModule(root,file,ref);
      if (resolved) {
        if (textSource.test(resolved) && !seen.has(resolved)) queue.push(resolved);
      } else missing.push({path,dependency:ref.split(/[?#]/)[0]});
    }
  }
  return {files:seen.size,findings,missing};
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) main(async ([checkout])=>{
  const result=await scanRuntime(resolve(checkout || '.'));
  console.log(JSON.stringify(result,null,2));
  if (result.findings.length || result.missing.length) process.exitCode=2;
});
