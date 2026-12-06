import ledBracketSource from "../server/led-bracket-source.js";
import housingBomMaster from "../server/housing-bom-master.js";
import housingSupplierAliases from "../server/housing-supplier-aliases.js";
import housingDatabase from "../server/housing-database.js";
import housingData from "../server/housing-config-data.js";
import crypto from 'node:crypto';
import { Readable } from 'node:stream';
import pg from 'pg';
import { OAuth2Client, JWT } from 'google-auth-library';
import { google } from 'googleapis';

const { Pool } = pg;
let enlightenPool = null;
function getEnlightenPool() {
  if (enlightenPool) return enlightenPool;
  const rawUrl = process.env.ENLIGHTEN_SUPABASE_DATABASE_URL;
  if (!rawUrl) return null;
  const url = new URL(rawUrl);
  for (const k of ['sslmode','sslcert','sslkey','sslrootcert','ssl']) url.searchParams.delete(k);
  const ca = String(process.env.ENLIGHTEN_DB_CA || process.env.SUPABASE_DB_CA || '').replace(/\\n/g,'\n').trim();
  const ssl = ca.includes('-----BEGIN CERTIFICATE-----') ? { ca, rejectUnauthorized: true } : { rejectUnauthorized: true };
  enlightenPool = new Pool({ connectionString: url.toString(), ssl, max: 2, connectionTimeoutMillis: 6000, idleTimeoutMillis: 10000 });
  return enlightenPool;
}

function buildRetinaOutputFromDocumentation(projectId, projectName, meta, doc, zones = []) {
  const clean = v => String(v ?? '').trim();
  const norm = v => clean(v).toUpperCase().replace(/\s+/g,'');
  const headers = doc?.headers || [];
  const rows = doc?.rows || [];
  const readCol = (row, names) => {
    for (const n of names) {
      const idx = headers.findIndex(h => norm(h) === norm(n));
      if (idx >= 0 && clean(row[idx]) && !/^<>$/.test(clean(row[idx]))) return clean(row[idx]);
    }
    return '';
  };
  const zoneLookup = new Map((zones || []).filter(z => !['false','0'].includes(String(z.active).toLowerCase()))
    .map(z => [norm(z.zoneCode) + '|' + norm(z.floor), clean(z.area)]));
  const grouped = new Map();
  for (const row of rows) {
    const sku = readCol(row, ['HOUSINGNUMBER','FITTINGTYPE','PRODUCTCODE']);
    if (!sku) continue;
    const circuit = norm(readCol(row, ['CN','CIRCUITNUMBER']));
    const floor = readCol(row, ['FLOOR','FLOORNAME']);
    const zonePrefix = circuit.match(/^[A-Z]+/)?.[0] || '';
    const zone = readCol(row, ['ZONE','AREA']) || zoneLookup.get(zonePrefix + '|' + norm(floor)) || '';
    const typeName = readCol(row, ['TYPE','NAME']);
    const metresRaw = readCol(row, ['LENGTHINMETRE','LENGTHINMETRES','LENGTHINMETERS']);
    const rawLen = metresRaw || readCol(row, ['LENGTH']);
    const isLinear = /^(L\d|ALP)/i.test(sku) || /linear|strip|profile|tape/i.test(typeName) || /^\d+(?:\.\d+)?\s*(?:mm|m)?$/i.test(rawLen);
    let lengthMm = null;
    if (isLinear && rawLen) {
      const num = Number(rawLen.replace(/\s*(mm|m)\s*$/i,''));
      if (Number.isFinite(num) && num > 0) {
        const inMetres = Boolean(metresRaw) || (/m$/i.test(rawLen) && !/mm$/i.test(rawLen));
        lengthMm = Math.max(1, Math.round(num * (inMetres ? 1000 : 1)));
      }
    }
    if (isLinear && !lengthMm) continue;
    const kind = isLinear ? 'Linear' : 'Basic';
    const key = [sku.toUpperCase(), kind, lengthMm || '', circuit, floor, zone].join('|');
    const entry = grouped.get(key) || { sku: sku.slice(0,100), kind, count: 0, lengthMm, circuit: circuit.slice(0,100), floor: floor.slice(0,100), zone: zone.slice(0,100) };
    entry.count++;
    grouped.set(key, entry);
  }
  const items = [...grouped.values()].slice(0, 300);
  if (!items.length) throw Error('Enlighten technical table for this project has no valid luminaire lines yet.');
  return {
    schema: 'enlighten-retina-v1',
    projectId: String(projectId).slice(0,100),
    projectName: String(projectName || projectId).slice(0,120),
    technicalVersion: String(meta?.version || doc?.version || '').slice(0,100),
    items
  };
}

const oauth = new OAuth2Client();
const sessionKey = () => process.env.RETINA_SESSION_SECRET || process.env.RETINA_SHARED_SECRET;
const cookieName = 'retina_session';
function signSession(email) {
  const data = Buffer.from(JSON.stringify({email, exp:Date.now()+14*86400000})).toString('base64url');
  const sig = crypto.createHmac('sha256',sessionKey()).update(data).digest('base64url');
  return `${data}.${sig}`;
}
function verifySession(req) {
  if (!sessionKey()) return null;
  const raw = (req.headers.cookie||'').split(';').map(x=>x.trim()).find(x=>x.startsWith(cookieName+'='))?.slice(cookieName.length+1);
  if (!raw) return null;
  const [data,sig] = raw.split('.');
  if (!data || !sig) return null;
  const expected=crypto.createHmac('sha256',sessionKey()).update(data).digest('base64url');
  if (sig.length!==expected.length || !crypto.timingSafeEqual(Buffer.from(sig),Buffer.from(expected))) return null;
  try {const payload=JSON.parse(Buffer.from(data,'base64url').toString());return payload.exp>Date.now() ? payload.email : null;} catch{return null;}
}
function setCookie(res,value,maxAge) {
  res.setHeader('Set-Cookie',`${cookieName}=${value}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAge}`);
}
const housingAdapterBrackets = Object.fromEntries(housingDatabase.rows.map(row => [row[0],row[18]]));
const housingHeatSinks = Object.fromEntries(housingDatabase.rows.map(row => [row[0],row[14]]));
const housingConfiguration = {...housingData,adapterBrackets:housingAdapterBrackets,heatSinks:housingHeatSinks,ledBracketSource};
const housingPurchaseFields = new Map(housingDatabase.rows.map(row => [String(row[0]).trim(), [row[4], row[16], row[22]]]));
const purchaseHousingAliases = {
  headers: [housingDatabase.headers[4], housingDatabase.headers[16], housingDatabase.headers[22], ...housingSupplierAliases.headers],
  rows: housingSupplierAliases.rows.map(([serial,...aliases]) =>
    [serial, ...(housingPurchaseFields.get(String(serial).trim()) || ["","",""]), ...aliases])
};
const CATALOG_TABS = ['Housing','LED','Driver'];
const DEPARTMENT_NAMES = {
  manufacturing: 'Manufacturing Operations',
  sales: 'Sales & Distribution',
  purchase: 'Purchase & Supply Chain',
  accounts: 'Accounts',
  marketing: 'Marketing',
  legal: 'Patent & Legal Team',
  hr: 'HR & Team Building'
};
function normalizeDepartment(value) {
  return String(value || '').toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, ' ').trim();
}
function accessFor(employee) {
  const role = String(employee.Role || employee.role || 'Employee').trim().toLowerCase();
  const assigned = normalizeDepartment(employee.Department || employee.department);
  const department = Object.entries(DEPARTMENT_NAMES).find(([id, name]) =>
    assigned && [id, normalizeDepartment(name), normalizeDepartment(name + ' Department')].includes(assigned))?.[0];
  const warehouse = ['warehouse','warehouse team','warehouse department','stockroom'].includes(assigned);
  return {role, admin:role==='admin', warehouse, departments:role==='admin' ? Object.keys(DEPARTMENT_NAMES) :
    warehouse ? ['manufacturing'] : department ? [department] : []};
}
function rows(values=[]) {
  const [header=[], ...data] = values;
  return data.filter(r=>r.some(v=>String(v??'').trim())).map(r=>Object.fromEntries(header.map((h,i)=>[String(h).trim(),r[i]??''])));
}
async function readTab(sheets, spreadsheetId, name) {
  const result = await sheets.spreadsheets.values.get({spreadsheetId, range:`'${name}'!A1:AZ10000`});
  return rows(result.data.values);
}
export default async function handler(req,res) {
  res.setHeader('Cache-Control','no-store');
  if(req.method!=='POST') return res.status(405).json({error:'POST required'});
  try {
    const action=req.body?.action;
    if(action==='logout') {setCookie(res,'',0);return res.json({ok:true});}
    let email=verifySession(req);
    let profile=null;
    let freshlyAuthenticated=false;
    if(!email) {
      const token=req.headers.authorization?.replace(/^Bearer\s+/i,'').trim();
      if(!token || !process.env.GOOGLE_CLIENT_ID) return res.status(401).json({error:'Sign in required'});
      const ticket=await oauth.verifyIdToken({idToken:token,audience:process.env.GOOGLE_CLIENT_ID});
      profile=ticket.getPayload();
      if(!profile?.email_verified || !profile.email?.toLowerCase().endsWith('@gmail.com'))
        return res.status(403).json({error:'Verified Gmail account required'});
      email=profile.email.toLowerCase();
      freshlyAuthenticated=true;
    }
    const auth=new JWT({email:process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL,key:process.env.GOOGLE_PRIVATE_KEY?.replace(/\\n/g,'\n'),scopes:['https://www.googleapis.com/auth/spreadsheets.readonly']});
    const sheets=google.sheets({version:'v4',auth});
    const spreadsheetId=process.env.GOOGLE_SHEET_ID;
    if(!spreadsheetId) throw new Error('GOOGLE_SHEET_ID is not configured');
    const users=await readTab(sheets,spreadsheetId,'Users');
    const employee=users.find(u=>String(u['Employee Email']||u.Email||u.email||'').toLowerCase()===email && String(u.Status||u.status||'').toLowerCase()==='active');
    if(!employee) return res.status(403).json({error:'This Gmail account is not approved in Users sheet'});
    if(freshlyAuthenticated && sessionKey()) setCookie(res,signSession(email),14*86400);
    const access=accessFor(employee);
    const canSee=id=>access.departments.includes(id);
    if(action==='me') return res.json({email,role:employee.Role||employee.role||'Employee',name:profile?.name||email,departments:access.departments});
    if (action === 'intakeUpload' || action === 'servicePhotoUpload') {
      const canUpload = access.admin || access.warehouse ||
        (canSee('manufacturing') && ['store','warehouse'].includes(access.role));
      if (!(action === 'servicePhotoUpload' ? canSee('sales') : canUpload)) return res.status(403).json({error:'Product onboarding edit access is required.'});
      const folder = process.env.RETINA_PRODUCT_DOCUMENTS_FOLDER_ID;
      if (!folder) return res.status(503).json({error:'Product document storage is not configured. Use an existing document link.'});
      const name = String(req.body?.name || '').replace(/[\/\\]/g,'_').slice(0,180);
      const types = {pdf:'application/pdf',png:'image/png',jpg:'image/jpeg',jpeg:'image/jpeg',webp:'image/webp',ies:'text/plain',ldt:'text/plain'};
      const extension = name.split('.').at(-1)?.toLowerCase();
      const mimeType = Object.hasOwn(types,extension) && types[extension];
      if (action === 'servicePhotoUpload' && !['jpg','jpeg','png','webp'].includes(extension)) return res.status(400).json({error:'Choose a JPG, PNG or WebP photo.'});
      const encoded = req.body?.encoded;
      if (!mimeType || typeof encoded !== 'string' || encoded.length > 4000000 || !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded))
        return res.status(400).json({error:'Select a supported product document up to 3 MB.'});
      const buffer = Buffer.from(encoded,'base64');
      if (!buffer.length || buffer.length > 3000000) return res.status(400).json({error:'Product document exceeds 3 MB.'});
      const driveAuth = new JWT({email:process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL,key:process.env.GOOGLE_PRIVATE_KEY?.replace(/\\n/g,'\n'),
        scopes:['https://www.googleapis.com/auth/drive.file']});
      const drive = google.drive({version:'v3',auth:driveAuth});
      const result = await drive.files.create({supportsAllDrives:true,requestBody:{name,parents:[folder]},
        media:{mimeType,body:Readable.from([buffer])},fields:'id,webViewLink'});
      return res.json({ok:true,url:result.data.webViewLink || 'https://drive.google.com/file/d/' + result.data.id + '/view'});
    }
    if (action === 'supplierMasterUnlock') {
      if (!canSee('purchase')) return res.status(403).json({error:'Purchase access is required.'});
      const expected = process.env.RETINA_SUPPLIER_MASTER_PASSWORD;
      if (!expected) return res.status(503).json({error:'Supplier Master password is not configured.'});
      const password = req.body.password;
      const digest = value => crypto.createHash('sha256').update(value).digest();
      if (typeof password !== 'string' || password.length > 1024 ||
          !crypto.timingSafeEqual(digest(password),digest(expected)))
        return res.status(403).json({error:'Incorrect Supplier Master password.'});
      const sourceId = process.env.RETINA_SUPPLIER_MASTER_SHEET_ID || '1LADPQxBDBNOh112uyvJWly-9rOL4a1dAqyfhqg_NH4M';
      const result = await sheets.spreadsheets.values.get({
        spreadsheetId:sourceId,range:"'Supplier Master'!A3:H999",valueRenderOption:'FORMATTED_VALUE'
      });
      const [headers = [], ...data] = result.data.values || [];
      if (headers.length !== 8) return res.status(502).json({error:'Supplier Master headers could not be read.'});
      return res.json({ok:true,headers,rows:data.filter(row => row.some(value => String(value ?? '').trim()))});
    }
    if (action === 'crmLocation') {
      if (!canSee('sales')) return res.status(403).json({error:'Sales access is required.'});
      const {latitude,longitude}=req.body;
      if (!Number.isFinite(latitude) || Math.abs(latitude)>90 || !Number.isFinite(longitude) || Math.abs(longitude)>180)
        return res.status(400).json({error:'Invalid site coordinates.'});
      const key=process.env.RETINA_GEOCODING_KEY;
      if (!key) return res.status(503).json({error:'Automatic area lookup is unavailable.'});
      const params=new URLSearchParams({latlng:[latitude,longitude].join(','),key,language:'en'});
      const response=await fetch('https://maps.googleapis.com/maps/api/geocode/json?'+params,{signal:AbortSignal.timeout(5000)}).catch(()=>null);
      const result=response?.ok ? await response.json().catch(()=>null) : null;
      if (result?.status==='ZERO_RESULTS') return res.json({ok:true,area:''});
      if (result?.status!=='OK') return res.status(502).json({error:'Automatic area lookup is unavailable.'});
      const components=result.results.flatMap(item=>item.address_components || []);
      const area=['sublocality_level_1','neighborhood','sublocality','locality','administrative_area_level_3']
        .map(type=>components.find(component=>component.types.includes(type))?.long_name).find(Boolean);
      return res.json({ok:true,area:area || ''});
    }
    if (['crmLoad','crmSave','serviceLoad','serviceSave','productReliability'].includes(action)) {
      const reliability = action === 'productReliability';
      if (!(reliability ? canSee('manufacturing') : canSee('sales'))) return res.status(403).json({error:'Sales access is required.'});
      const {RETINA_SCRIPT_URL:url, RETINA_SHARED_SECRET:secret}=process.env;
      if (!url || !secret) return res.status(503).json({error:'Apps Script is not configured.'});
      const {revision,change}=req.body;
      if (['crmSave','serviceSave'].includes(action) && (!Number.isSafeInteger(revision) || revision < 0 || !change ||
          typeof change !== 'object' || Array.isArray(change) || JSON.stringify(change).length > 10000))
        return res.status(400).json({error:'Invalid CRM update.'});
      const upstream=await fetch(url,{method:'POST',headers:{'Content-Type':'text/plain;charset=utf-8'},
        body:JSON.stringify({action:reliability?'serviceLoad':action,secret,email,revision,change}),signal:AbortSignal.timeout(18000)});
      const result=await upstream.json();
      if (reliability && result.ok) return res.json({ok:true,rows:(result.data?.requests || []).map(ticket=>({
        ref:ticket.ref,product:ticket.product || '',productName:ticket.productName || '',status:ticket.status,
        failureMode:ticket.failureMode || '',component:ticket.diagnosis?.faults || ticket.component || '',
        warranty:ticket.warranty,date:ticket.createdAt,feedback:ticket.rdFeedback?.summary || ''
      }))});
      return res.status(result.ok ? 200 : result.conflict ? 409 : 400).json(result);
    }
    if (action === 'enlightenProjects' || action === 'enlightenTechnicalOutput') {
      if (!access.admin && !canSee('manufacturing') && !canSee('sales')) {
        return res.status(403).json({error:'Manufacturing or Sales access is required.'});
      }
      const httpUrl = process.env.ENLIGHTEN_API_URL;
      const httpSecret = process.env.ENLIGHTEN_CONNECTOR_SECRET;
      if (httpUrl && httpSecret) {
        const upstream = await fetch(httpUrl, {
          method:'POST', headers:{'Content-Type':'application/json','X-Retina-Secret':httpSecret},
          body:JSON.stringify({action: action === 'enlightenProjects' ? 'retinaProjects' : 'retinaTechnicalOutput', projectId: req.body?.projectId || ''}),
          signal:AbortSignal.timeout(15000)
        });
        const data = await upstream.json();
        return res.status(upstream.ok ? 200 : 502).json(data);
      }
      const pool = getEnlightenPool();
      if (!pool) {
        return res.status(503).json({error:'Enlighten live connector is not configured (set ENLIGHTEN_SUPABASE_DATABASE_URL or ENLIGHTEN_API_URL). You can still upload an exported JSON file.'});
      }
      if (action === 'enlightenProjects') {
        const { rows } = await pool.query("SELECT cells FROM enlighten_operational.projects ORDER BY record_id DESC LIMIT 500");
        const projects = rows.map(r => r.cells).filter(c => c?.projectId).map(c => ({
          projectId: c.projectId,
          projectNo: c.projectNo || '',
          name: [c.projectNo, c.projectName || c.name].filter(Boolean).join(' · ') || c.projectId,
          rawName: c.projectName || c.name || c.projectId,
          status: c.projectStatus || ''
        }));
        return res.json({ ok: true, projects });
      }
      const projectId = String(req.body?.projectId || '').trim();
      if (!projectId) return res.status(400).json({error:'Select an Enlighten project first.'});
      const projRes = await pool.query("SELECT cells FROM enlighten_operational.projects WHERE cells->>'projectId'=$1 LIMIT 1", [projectId]);
      const projectName = projRes.rows[0]?.cells?.projectName || projRes.rows[0]?.cells?.name || projectId;
      const metaRes = await pool.query("SELECT cells FROM enlighten_operational.technical_documentation WHERE cells->>'projectId'=$1 LIMIT 1", [projectId]);
      const meta = metaRes.rows[0]?.cells;
      if (!meta?.version) return res.status(404).json({error:'No saved technical documentation found in Enlighten for this project.'});
      const chunkRes = await pool.query("SELECT cells FROM enlighten_operational.technical_documentation_chunks WHERE cells->>'projectId'=$1 AND cells->>'version'=$2", [projectId, String(meta.version)]);
      const chunks = chunkRes.rows.map(r => r.cells).sort((a,b) => Number(a.chunkIndex) - Number(b.chunkIndex));
      if (!chunks.length || chunks.length !== Number(meta.chunkCount)) {
        return res.status(409).json({error:'Enlighten technical table is incomplete or updating. Retry shortly.'});
      }
      const doc = JSON.parse(Buffer.from(chunks.map(c => c.base64).join(''), 'base64').toString('utf8'));
      const zoneRes = await pool.query("SELECT cells FROM enlighten_operational.floor_zones WHERE cells->>'projectId'=$1", [projectId]);
      const output = buildRetinaOutputFromDocumentation(projectId, projectName, meta, doc, zoneRes.rows.map(r => r.cells));
      return res.json({ ok: true, output });
    }
    if (action === 'enlightenApplicationCatalog') {
      if (!access.admin && !canSee('manufacturing') && !canSee('sales')) {
        return res.status(403).json({error:'Manufacturing or Sales access is required.'});
      }
      const pool = getEnlightenPool();
      if (!pool) return res.json({ ok: true, connected: false, fittings: [], applicationImages: [], layout: null, links: [], captions: [] });
      try {
        const [fittingsRes, appImgRes, layoutRes, linksRes, captionsRes] = await Promise.all([
          pool.query("SELECT cells FROM enlighten_operational.technical_fittings ORDER BY source_row_number NULLS LAST, record_id"),
          pool.query("SELECT cells FROM enlighten_operational.application_images ORDER BY source_row_number NULLS LAST, record_id"),
          pool.query("SELECT layout, version FROM enlighten_operational.linear_application_layout WHERE singleton").catch(() => ({ rows: [] })),
          pool.query("SELECT application_id AS \"applicationId\", fitting_id AS \"fittingId\", product_id AS \"productId\", reference_key AS \"referenceKey\" FROM enlighten_operational.linear_product_links").catch(() => ({ rows: [] })),
          pool.query("SELECT application_id AS \"applicationId\", caption, code FROM enlighten_operational.linear_application_captions").catch(() => ({ rows: [] }))
        ]);
        const fittings = fittingsRes.rows.map(r => {
          const c = r.cells || {};
          if (c.dataJson) {
            try { return JSON.parse(c.dataJson); } catch {}
          }
          return c;
        }).filter(f => f && !f.deleted && (f.id || f.fittingType));
        const applicationImages = appImgRes.rows.map(r => r.cells).filter(Boolean);
        return res.json({
          ok: true,
          connected: true,
          fittings,
          applicationImages,
          layout: layoutRes.rows[0]?.layout || null,
          links: linksRes.rows || [],
          captions: captionsRes.rows || []
        });
      } catch (err) {
        return res.json({ ok: true, connected: false, warning: err.message, fittings: [], applicationImages: [], layout: null, links: [], captions: [] });
      }
    }
    const estimateWrite = ['estimateSave','estimateIssue','estimatePayment','estimateEdit', 'estimateDelete','invoiceGenerate','invoiceEdit', 'invoiceIssue', 'invoiceFollowUp', 'fgCheckIn', 'readyDispatch', 'saveDispatchDetails', 'pickupUpdate', 'generalPurchaseRequest', 'generalPurchaseBill', 'purchaseOrderSave', 'purchaseOrderRelease', 'purchasePrepare', 'purchaseReceive', 'purchaseHistoryImport', 'purchaseHistoryLinkSku', 'purchaseHistoryDelete','invoicePayment','salesProjectCreate'].includes(action);
    if(action==='productionLoad' || action==='productionSave' || estimateWrite) {
      const manufacturing=canSee('manufacturing');
      const purchasing=canSee('purchase');
      const sales=canSee('sales');
      const accounts=canSee('accounts');
      const billing=sales || accounts;
      const canSales=access.admin || sales;
      const canAccounts=access.admin || accounts;
      const canRequest=canAccounts;
      const catalogueOnly=action==='productionLoad' && canSee('marketing');
      const canWarehouse=access.admin || access.warehouse || (manufacturing && ['store','warehouse'].includes(access.role));
      const canAssemble=access.admin || (manufacturing && !access.warehouse && ['store','assembly','production','technician'].includes(access.role));
      const canWrite=canWarehouse || canAssemble;
      const canDispatch=canWarehouse;
      const canPurchase=access.admin || (purchasing && ['purchase','store'].includes(access.role));
      const canReceive=canWarehouse || (purchasing && ['purchase','store'].includes(access.role));
      if(!manufacturing && !purchasing && !billing && !catalogueOnly) return res.status(403).json({error:'This department has no production register access.'});
      if(['fgCheckIn','readyDispatch','pickupUpdate'].includes(action) && !canWarehouse) return res.status(403).json({error:'Warehouse access is required.'});
      if(action==='saveDispatchDetails' && !billing && !canWarehouse) return res.status(403).json({error:'Sales, Accounts or Warehouse access is required.'});
      if(['invoiceGenerate','invoiceEdit','invoiceIssue','invoicePayment'].includes(action) && !canAccounts) return res.status(403).json({error:'Accounts access is required for tax invoicing and payment confirmation.'});
      if(action==='invoiceFollowUp' && !canSales && !canAccounts) return res.status(403).json({error:'Sales or Accounts access is required.'});
      if(['generalPurchaseRequest','generalPurchaseBill'].includes(action) && !canRequest) return res.status(403).json({error:'Accounts access is required.'});
      if(['purchaseOrderSave','purchaseOrderRelease'].includes(action) && !canPurchase) return res.status(403).json({error:'Purchase department access is required.'});
      if(action==='purchasePrepare' && !canReceive) return res.status(403).json({error:'Purchase or Warehouse receiving access is required.'});
      if(action==='purchaseReceive' && !canWarehouse) return res.status(403).json({error:'Warehouse access is required for stock check-in.'});
      if(action==='purchaseHistoryLinkSku' && !canReceive) return res.status(403).json({error:'Purchase or Warehouse access is required to link SKUs.'});
      if(['purchaseHistoryImport','purchaseHistoryDelete'].includes(action) && !canReceive && !canRequest) return res.status(403).json({error:'Purchase, Warehouse, or Accounts access is required.'});
      if(['estimateSave','estimateIssue','estimateEdit','estimateDelete','estimatePayment','salesProjectCreate'].includes(action) && !canSales)
        return res.status(403).json({error:'Sales access is required.'});
      if(action==='productionSave' && !canWrite) return res.status(403).json({error:'Manufacturing or Warehouse write access is required to update production.'});
      const {RETINA_SCRIPT_URL:url, RETINA_SHARED_SECRET:secret}=process.env;
      if(!url || !secret) return res.status(503).json({error:'Apps Script is not configured.'});
      const payload={action,secret,email};
      if(estimateWrite) {
        let est = req.body.estimate;
        if (!canReceive && canRequest) {
          if (action === 'purchaseHistoryImport' && est && typeof est === 'object') {
            est = {...est, kind:'General', rows:Array.isArray(est.rows) ? est.rows.map(row => row && typeof row === 'object' ? {...row, sku:'', kind:'General'} : row) : []};
          } else if (action === 'purchaseHistoryDelete' && est && typeof est === 'object') {
            est = {...est, generalOnly:true};
          }
        }
        payload.estimate = est;
      }
      if(action==='productionSave') {
        const {state,revision}=req.body;
        if(!state || typeof state!=='object' || !Number.isSafeInteger(revision) || revision<0)
          return res.status(400).json({error:'Invalid production save.'});
        if(Buffer.byteLength(JSON.stringify(state),'utf8')>2500000)
          return res.status(413).json({error:'Production register exceeds the cloud storage limit.'});
        Object.assign(payload,{state,revision});
      }
      const upstream=await fetch(url,{method:'POST',headers:{'Content-Type':'text/plain;charset=utf-8'},body:JSON.stringify(payload),signal:AbortSignal.timeout(18000)});
      let result;
      try { result=await upstream.json(); } catch { throw Error('Apps Script did not return JSON.'); }
      if(!result.ok) {
        const code=result.conflict?409:400;
        return res.status(code).json({error:result.error||'Production register request failed.'});
      }
      const canReadPurchaseHistory = canRequest || purchasing;
      let purchaseHistory = [];
      let purchaseHistoryNote = "";
      if (action === "productionLoad" && result.state && canReadPurchaseHistory) {
        const d = result.state;
        const components = new Map((d.ingredients || []).map(item => [item.id,item]));
        purchaseHistory = (d.batches || []).filter(batch => batch.purchaseReceipt?.invoice && Number.isFinite(batch.unitCost))
          .map(batch => ({name:batch.purchaseReceipt.description || components.get(batch.ingredient)?.name || batch.ingredient,
            sku:batch.ingredient,invoice:batch.purchaseReceipt.invoice,date:batch.purchaseReceipt.invoiceDate || batch.received,
            supplier:batch.supplier,price:batch.unitCost,qty:batch.receivedQty,currency:d.currency,unit:components.get(batch.ingredient)?.unit || "",
            attachment:batch.purchaseReceipt.attachment || ""}));
        purchaseHistory.push(...(d.generalPurchaseRequests || []).filter(row=>row.bill).map(row=>({...row.bill,qty:row.qty})));
        purchaseHistory.push(...(d.previousPurchases || []).filter(row => Number.isFinite(row.cost)).map(row => ({
          name:row.description,sku:row.sku || "",invoice:row.invoice,date:row.invoiceDate || row.received || "",
          supplier:row.supplier,price:row.cost,qty:row.qty,currency:d.currency,unit:row.unit || "",
          attachment:row.attachment || "",kind:row.kind || "Component",purchaseType:row.purchaseType || "Local",previousPurchaseId:row.id
        })));
        const source = process.env.RETINA_PURCHASE_HISTORY_SHEET_ID;
        if (source) {
          try {
            const sheet = await sheets.spreadsheets.values.get({spreadsheetId:source,
              range:"'M_Purchase_Detail'!B4:Q2500",valueRenderOption:"UNFORMATTED_VALUE",dateTimeRenderOption:"SERIAL_NUMBER"});
            for (const row of sheet.data.values || []) {
              if (!row[1] || !row[9] || row[12] == null || row[12] === "" || !Number.isFinite(Number(row[12]))) continue;
              const date = typeof row[0] === "number" ? new Date(Date.UTC(1899,11,30) + row[0]*86400000).toISOString().slice(0,10) : String(row[0] || "");
              const currency = row[6] || (row[2] === "Local" ? "INR" : "");
              purchaseHistory.push({date,invoice:String(row[1]),supplier:String(row[8] || ""),name:String(row[9]),sku:String(row[10] || ""),
                price:Number(row[12]),currency,unit:"",attachment:String(row[15] || "")});
            }
          } catch { purchaseHistoryNote = "Historical purchase sheet is unavailable. Showing invoices recorded in Retina."; }
        } else purchaseHistoryNote = "Showing invoices recorded in Retina. Historical Google Sheet lookup is not configured.";
      }
      if(result.state && !manufacturing) {
        const d=result.state;
        const stockView=purchasing ? {purchaseOrders:d.purchaseOrders || [],pendingPurchaseReceipts:d.pendingPurchaseReceipts || [],previousPurchases:d.previousPurchases || [],ingredients:d.ingredients,batches:d.batches,activity:d.activity,productionPurchaseRequests:d.productionPurchaseRequests || [],stockOrders:(d.stockOrders || []).map(order=>({...order,lines:order.lines.filter(line=>line.route==="Purchase")})).filter(order=>order.lines.length)} : {};
        const salesView=billing ? {salesProjects:(d.tables||[]).filter(row=>row.recordType==='project'||['Commercial','Residential','Hospitality','Other project'].includes(row.kind)).map(({id,name,address})=>({id,name,address})),billingProducts:(d.menu||[]).map(({id,code,name,price,configuration,variant,unit,specs,group,hsn,image})=>({id,code,name,price,configuration,variant,unit,specs,group,hsn,image})),sales:d.sales,warehouseFgInbox:d.warehouseFgInbox || [],readyDispatches:d.readyDispatches || [],pickups:d.pickups || [],estimates:d.estimates||[],invoices:d.invoices||[]} : {};
        const publicProducts=(d.productIntakes || []).filter(p=>p.stage==='Published').map(p=>({
          id:p.id,name:p.name,code:p.code,stage:p.stage,applicationCode:p.applicationCode,application:p.application,category:p.category,family:p.family,
          description:p.description,specifications:p.specifications,image:p.image,variants:p.variants,accessories:p.accessories,
          documents:p.documents.filter(doc=>doc.customerVisible)
        }));
        result.state={name:d.name,currency:d.currency,tables:[],ingredients:[],batches:[],activity:[],menu:[],kots:[],sales:[],
          ...stockView,...salesView,productIntakes:publicProducts,
          ...(canReadPurchaseHistory ? {generalPurchaseRequests:d.generalPurchaseRequests || [],
            ...(!purchasing ? {previousPurchases:(d.previousPurchases || []).filter(row => row.kind === 'General')} : {})} : {})};
      }
      return res.json({...result,canWrite,canWarehouse,canAssemble,canReceive,canRequest,canPurchase,canDispatch,canBill:billing,canAccounts,canSales,enlightenConnected:Boolean(process.env.ENLIGHTEN_SUPABASE_DATABASE_URL || (process.env.ENLIGHTEN_API_URL && process.env.ENLIGHTEN_CONNECTOR_SECRET)),purchaseHistory,purchaseHistoryNote,canSeed:access.admin,email,
        ...(action === "productionLoad" && (manufacturing || sales) ? {housingData:housingConfiguration,housingBomMaster} : {}),
        ...(action === "productionLoad" && manufacturing ? {housingDatabase} : {}),
        ...(action === "productionLoad" && purchasing ? {housingSupplierAliases:purchaseHousingAliases} : {})});
    }
    if(action==='catalog') {
      const canReadStock=canSee('manufacturing') || canSee('purchase');
      if(!canReadStock && !canSee('sales')) return res.status(403).json({error:'Catalogue access denied.'});
      const [products,stock,...catalogs]=await Promise.all([
        readTab(sheets,spreadsheetId,'Products'),canReadStock ? readTab(sheets,spreadsheetId,'Stock') : [],
        ...CATALOG_TABS.map(async name => { try { return await readTab(sheets,spreadsheetId,name); } catch(e) { if(e?.code===400 || e?.response?.status===400) return []; throw e; } })
      ]);
      const fields=['SKU','Product Name','Selling Price','Unit Price','Price','Number','S#','S #','S.No','S No','Status','Lumen Output','Lumens','Luminous Flux','Cutoff Angle','Cut-off Angle'];
      const publicProduct=row=>Object.fromEntries(fields.filter(field=>Object.hasOwn(row,field)).map(field=>[field,row[field]]));
      return res.json({products:canReadStock ? products : products.map(publicProduct),stock,catalogs:Object.fromEntries(CATALOG_TABS.map((name,i)=>[name,canReadStock ? catalogs[i] : catalogs[i].map(publicProduct)]))});
    }
    if(action==='saveProduct') {
      const role=String(employee.Role||employee.role||'').trim().toLowerCase();
      if(role!=='admin') return res.status(403).json({error:'Admin access required'});
      const category=String(req.body.category||'');
      if(!CATALOG_TABS.includes(category)) return res.status(400).json({error:'Invalid category'});
      const number=Number(req.body.number);
      if(!Number.isSafeInteger(number)||number<1||number>999999) return res.status(400).json({error:'Invalid product number'});
      const fields=req.body.fields;
      if(!fields||typeof fields!=='object'||Array.isArray(fields)) return res.status(400).json({error:'Invalid fields'});
      const allowed={Housing:['name','fam','beam','mount','ip','heat','dim','aim','ri','img'],LED:['name','kind','w','volt','cct','make','img'],Driver:['code','mode','volt','cur','load','typo','ip','make','img']}[category];
      const clean={};
      for(const key of allowed) if(Object.hasOwn(fields,key)) {
        if(typeof fields[key]!=='string'||fields[key].length>3000) return res.status(400).json({error:'Invalid field '+key});
        clean[key]=fields[key].trim();
      }
      const status=String(req.body.status||'Active');
      if(!['Active','Archived'].includes(status)) return res.status(400).json({error:'Invalid status'});
      if(status==='Active' && !String(clean[category==='Driver'?'code':'name']||'').trim()) return res.status(400).json({error:'Product name required'});
      if(clean.img && !/^https:\/\//i.test(clean.img)) return res.status(400).json({error:'Image URL must begin with https://'});
      const url=process.env.RETINA_SCRIPT_URL,secret=process.env.RETINA_SHARED_SECRET;
      if(!url||!secret) return res.status(503).json({error:'Apps Script not configured'});
      const upstream=await fetch(url,{method:'POST',headers:{'Content-Type':'text/plain;charset=utf-8'},body:JSON.stringify({secret,action:'saveProduct',email,category,number,fields:clean,status}),redirect:'follow'});
      const body=await upstream.text();
      let result;try{result=JSON.parse(body)}catch{throw Error('Apps Script returned non-JSON response')}
      if(!result.ok) return res.status(400).json({error:result.error||'Product update failed'});
      return res.json(result);
    }
    if(action==='move') {
      const type=String(req.body.type||'').toUpperCase();
      const role=String(employee.Role||employee.role||'Employee').toLowerCase();
      if(type==='IN'&&(!canSee('manufacturing')&&!canSee('purchase') || !['admin','purchase','store'].includes(role))) return res.status(403).json({error:'You cannot check in'});
      if(type==='OUT'&&(!canSee('manufacturing') || !['admin','store'].includes(role))) return res.status(403).json({error:'You cannot check out'});
      if(!['IN','OUT'].includes(type)) return res.status(400).json({error:'Invalid movement type'});
      const items=req.body.items;
      if(!Array.isArray(items)||!items.length||items.length>100) return res.status(400).json({error:'Invalid cart'});
      const url=process.env.RETINA_SCRIPT_URL,secret=process.env.RETINA_SHARED_SECRET;
      if(!url||!secret) return res.status(503).json({error:'Stock writer not configured. Ask administrator to configure Apps Script.'});
      const payload={secret,action:'move',type,email,reference:req.body.reference,id:req.body.id,items};
      const upstream=await fetch(url,{method:'POST',headers:{'Content-Type':'text/plain;charset=utf-8'},body:JSON.stringify(payload),redirect:'follow'});
      const body=await upstream.text();
      let result;try{result=JSON.parse(body)}catch{throw Error('Apps Script returned non-JSON response. Check web app deployment permissions.')}
      if(!result.ok) return res.status(400).json({error:result.error||'Stock update failed'});
      return res.json(result);
    }
    return res.status(400).json({error:'Unsupported operation'});
  } catch(err) {
    console.error('Inventory API error',err);
    return res.status(500).json({error:'Authentication or Google Sheets connection failed. Check server logs and configuration.'});
  }
}
