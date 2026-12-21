import ledBracketSource from "../server/led-bracket-source.js";
import housingBomMaster from "../server/housing-bom-master.js";
import housingSupplierAliases from "../server/housing-supplier-aliases.js";
import housingDatabase from "../server/housing-database.js";
import housingData from "../server/housing-config-data.js";
import { applyAccountsMutation, normalizeAccountsData } from "../server/accounts-store.js";
import { draftProductFromSheet } from "../server/product-ai.js";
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
const rdCookieName = 'retina_rd_session';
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
function signRdSession(email, memberId, role) {
  const data = Buffer.from(JSON.stringify({email, memberId, role, exp:Date.now()+12*3600000})).toString('base64url');
  const sig = crypto.createHmac('sha256',sessionKey()).update('rd:' + data).digest('base64url');
  return `${data}.${sig}`;
}
function verifyRdCookie(req, email) {
  if (!sessionKey() || !email) return null;
  const raw = (req.headers.cookie||'').split(';').map(x=>x.trim()).find(x=>x.startsWith(rdCookieName+'='))?.slice(rdCookieName.length+1);
  if (!raw) return null;
  const [data,sig] = raw.split('.');
  if (!data || !sig) return null;
  const expected = crypto.createHmac('sha256',sessionKey()).update('rd:' + data).digest('base64url');
  if (sig.length!==expected.length || !crypto.timingSafeEqual(Buffer.from(sig),Buffer.from(expected))) return null;
  try {
    const payload = JSON.parse(Buffer.from(data,'base64url').toString());
    if (!payload.exp || payload.exp <= Date.now() || payload.email !== email || !payload.memberId) return null;
    return payload;
  } catch { return null; }
}
function setRdCookie(res, value, maxAge) {
  res.setHeader('Set-Cookie',`${rdCookieName}=${value}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAge}`);
}
function hashRdPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 32).toString('hex');
  return { salt, hash };
}
function verifyRdPassword(password, salt, hash) {
  if (!salt || !hash || typeof password !== 'string' || password.length > 1024) return false;
  try {
    const derived = crypto.scryptSync(password, salt, 32);
    const expected = Buffer.from(hash, 'hex');
    return derived.length === expected.length && crypto.timingSafeEqual(derived, expected);
  } catch { return false; }
}
function rdDigestEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || !b) return false;
  const hash = v => crypto.createHash('sha256').update(v).digest();
  return crypto.timingSafeEqual(hash(a), hash(b));
}
async function appsScriptPost(url, payload, timeoutMs = 18000) {
  const upstream = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(timeoutMs)
  });
  let result;
  try { result = await upstream.json(); } catch { throw Error('Apps Script did not return JSON.'); }
  return result;
}
function buildRdContext(rdCookiePayload, vaultData) {
  if (!rdCookiePayload) return null;
  const envId = String(process.env.RETINA_RD_ID || '').trim();
  const envPass = String(process.env.RETINA_RD_PASSWORD || '');
  if (rdCookiePayload.memberId === '__ENV_MASTER__' && envId && envPass) {
    return {
      isEnvMaster: true,
      member: { id: 'env-master', memberId: envId, name: 'R&D Lead (Master)', role: 'lead', teamIds: [], active: true }
    };
  }
  const member = (vaultData.members || []).find(m =>
    m && m.active !== false && String(m.memberId || '').toLowerCase() === String(rdCookiePayload.memberId || '').toLowerCase());
  if (!member) return null;
  return { isEnvMaster: false, member };
}
function rdMemberTeamSet(rdCtx, teams = []) {
  const set = new Set(Array.isArray(rdCtx?.member?.teamIds) ? rdCtx.member.teamIds : []);
  const id = rdCtx?.member?.id;
  if (id) {
    for (const t of teams) {
      if (Array.isArray(t?.memberIds) && t.memberIds.includes(id)) set.add(t.id);
    }
  }
  return set;
}
function isRdLead(rdCtx) {
  return Boolean(rdCtx?.isEnvMaster || rdCtx?.member?.role === 'lead');
}
function canAccessRdProject(rdCtx, teams, project) {
  if (!rdCtx || !project) return false;
  if (isRdLead(rdCtx)) return true;
  const myId = rdCtx.member?.id;
  if (myId && Array.isArray(project.memberIds) && project.memberIds.includes(myId)) return true;
  const myTeams = rdMemberTeamSet(rdCtx, teams);
  if (Array.isArray(project.teamIds) && project.teamIds.some(tid => myTeams.has(tid))) return true;
  return false;
}
function sanitizeRdMember(member, includeAdminFields = false) {
  if (!member) return null;
  const out = {
    id: member.id,
    memberId: member.memberId,
    name: member.name,
    role: member.role === 'lead' ? 'lead' : 'member',
    teamIds: Array.isArray(member.teamIds) ? member.teamIds : [],
    active: member.active !== false
  };
  if (includeAdminFields) out.createdAt = member.createdAt || '';
  return out;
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
    if(action==='logout') {
      res.setHeader('Set-Cookie', [
        `${cookieName}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`,
        `${rdCookieName}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`
      ]);
      return res.json({ok:true});
    }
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
    const rdCookiePayload = verifyRdCookie(req, email);
    if(action==='me') return res.json({email,role:employee.Role||employee.role||'Employee',name:profile?.name||email,departments:access.departments});
    if (['rdStatus','rdBootstrap','rdLogin','rdLogout','rdLoad','rdSaveProject','rdDeleteProject','rdSaveTeam','rdSaveMember','rdSaveIntake','adminRdLoad'].includes(action)) {
      if (action === 'rdLogout') {
        setRdCookie(res, '', 0);
        return res.json({ ok: true });
      }
      const { RETINA_SCRIPT_URL: url, RETINA_SHARED_SECRET: secret } = process.env;
      if (!url || !secret) return res.status(503).json({ error: 'Apps Script is not configured.' });
      const vaultRes = await appsScriptPost(url, { action: 'rdLoadVault', secret, email });
      if (!vaultRes.ok) return res.status(502).json({ error: vaultRes.error || 'Could not load R&D vault.' });
      const vault = vaultRes.data || { members: [], teams: [], projects: [] };
      const vaultRevision = Number(vaultRes.revision || 0);
      const envId = String(process.env.RETINA_RD_ID || '').trim();
      const envPass = String(process.env.RETINA_RD_PASSWORD || '');
      const hasEnvCreds = Boolean(envId && envPass);
      const hasLead = hasEnvCreds || (vault.members || []).some(m => m && m.active !== false && m.role === 'lead');

      if (action === 'rdStatus') {
        if (action === 'adminRdLoad') {
        if (!access.admin) return res.status(403).json({ error: 'Admin access required.' });
        return res.json({
          ok: true,
          isAdmin: true,
          members: (vault.members || []).map(m => sanitizeRdMember(m, true)),
          teams: vault.teams || []
        });
      }

      if (action === 'rdSaveMember') {
        if (!access.admin) return res.status(403).json({ error: 'Only Admin can create or manage R&D Member IDs.' });
        const inputMember = req.body?.member;
        if (!inputMember || typeof inputMember !== 'object') return res.status(400).json({ error: 'Invalid member payload.' });
        const existingIdx = inputMember.id ? (vault.members || []).findIndex(m => m.id === inputMember.id) : -1;
        const existing = existingIdx >= 0 ? vault.members[existingIdx] : null;
        const memberId = String(inputMember.memberId || existing?.memberId || '').trim().slice(0, 60);
        const name = String(inputMember.name || '').trim().slice(0, 120);
        const role = inputMember.role === 'lead' ? 'lead' : 'member';
        const active = inputMember.active !== false;
        if (!memberId || !/^[A-Za-z0-9._-]{2,60}$/.test(memberId)) {
          return res.status(400).json({ error: 'Member ID must be 2-60 characters (letters, numbers, ., _, -).' });
        }
        if (!name) return res.status(400).json({ error: 'Enter the team member name.' });
        if ((vault.members || []).some(m => m.id !== existing?.id && String(m.memberId || '').toLowerCase() === memberId.toLowerCase())) {
          return res.status(400).json({ error: 'That Member ID is already registered in R&D.' });
        }
        const password = String(inputMember.password || '');
        if (!existing && (password.length < 6 || password.length > 1024)) {
          return res.status(400).json({ error: 'Set an initial password of at least 6 characters.' });
        }
        if (existing && password && (password.length < 6 || password.length > 1024)) {
          return res.status(400).json({ error: 'New password must be at least 6 characters.' });
        }
        const activeLeadsAfter = (vault.members || []).filter(m =>
          m.id !== existing?.id && m.active !== false && m.role === 'lead').length + (active && role === 'lead' ? 1 : 0);
        if (!hasEnvCreds && activeLeadsAfter < 1) {
          return res.status(400).json({ error: 'Keep at least one active R&D Lead account.' });
        }
        const creds = password ? hashRdPassword(password) : { salt: existing.salt, hash: existing.hash };
        const teamIds = [...new Set((Array.isArray(inputMember.teamIds) ? inputMember.teamIds : []).map(String).filter(Boolean))];
        const saved = {
          id: existing ? existing.id : ('rdm_' + crypto.randomUUID()),
          memberId,
          name,
          role,
          teamIds,
          salt: creds.salt,
          hash: creds.hash,
          active,
          createdAt: existing?.createdAt || new Date().toISOString()
        };
        if (existingIdx >= 0) vault.members[existingIdx] = saved;
        else (vault.members ||= []).push(saved);
        for (const t of (vault.teams || [])) {
          const set = new Set(Array.isArray(t.memberIds) ? t.memberIds : []);
          if (teamIds.includes(t.id)) set.add(saved.id);
          else set.delete(saved.id);
          t.memberIds = [...set];
        }
        const saveRes = await appsScriptPost(url, { action: 'rdSaveVault', secret, email, revision: vaultRevision, data: vault });
        if (!saveRes.ok) return res.status(saveRes.conflict ? 409 : 400).json({ error: saveRes.error || 'Could not save R&D member.' });
        return res.json({ ok: true, revision: saveRes.revision, member: sanitizeRdMember(saved, true) });
      }

      const rdCtx = buildRdContext(rdCookiePayload, vault);
        return res.json({
          ok: true,
          authenticated: Boolean(rdCtx),
          bootstrapAllowed: Boolean(access.admin && !hasLead),
          envConfigured: hasEnvCreds,
          member: rdCtx ? sanitizeRdMember(rdCtx.member, isRdLead(rdCtx)) : null
        });
      }

      if (action === 'rdBootstrap') {
        if (!access.admin) return res.status(403).json({ error: 'Company Admin access is required to initialize R&D.' });
        if (hasLead) return res.status(409).json({ error: 'An R&D Lead account already exists. Sign in with R&D ID and Password.' });
        const memberId = String(req.body?.memberId || '').trim().slice(0, 60);
        const name = String(req.body?.name || profile?.name || 'R&D Lead').trim().slice(0, 120);
        const password = String(req.body?.password || '');
        if (!memberId || !/^[A-Za-z0-9._-]{2,60}$/.test(memberId)) {
          return res.status(400).json({ error: 'Enter a valid Member ID (2-60 letters, digits, ., _, -).' });
        }
        if (password.length < 6 || password.length > 1024) {
          return res.status(400).json({ error: 'Choose a password with at least 6 characters.' });
        }
        const { salt, hash } = hashRdPassword(password);
        const member = {
          id: 'rdm_' + crypto.randomUUID(),
          memberId,
          name,
          role: 'lead',
          teamIds: [],
          salt,
          hash,
          active: true,
          createdAt: new Date().toISOString()
        };
        vault.members = [member];
        const saveRes = await appsScriptPost(url, { action: 'rdSaveVault', secret, email, revision: vaultRevision, data: vault });
        if (!saveRes.ok) return res.status(saveRes.conflict ? 409 : 400).json({ error: saveRes.error || 'Could not initialize R&D Lead.' });
        if (sessionKey()) setRdCookie(res, signRdSession(email, member.memberId, 'lead'), 12 * 3600);
        return res.json({ ok: true, authenticated: true, member: sanitizeRdMember(member, true) });
      }

      if (action === 'rdLogin') {
        const memberId = String(req.body?.memberId || '').trim();
        const password = String(req.body?.password || '');
        if (!memberId || !password) return res.status(400).json({ error: 'Enter both R&D ID and Password.' });
        if (hasEnvCreds && memberId.toLowerCase() === envId.toLowerCase() && rdDigestEqual(password, envPass)) {
          if (sessionKey()) setRdCookie(res, signRdSession(email, '__ENV_MASTER__', 'lead'), 12 * 3600);
          return res.json({
            ok: true,
            authenticated: true,
            member: { id: 'env-master', memberId: envId, name: 'R&D Lead (Master)', role: 'lead', teamIds: [], active: true }
          });
        }
        const found = (vault.members || []).find(m =>
          m && String(m.memberId || '').toLowerCase() === memberId.toLowerCase());
        if (!found || found.active === false || !verifyRdPassword(password, found.salt, found.hash)) {
          return res.status(403).json({ error: 'Invalid R&D Member ID or Password.' });
        }
        if (sessionKey()) setRdCookie(res, signRdSession(email, found.memberId, found.role === 'lead' ? 'lead' : 'member'), 12 * 3600);
        return res.json({ ok: true, authenticated: true, member: sanitizeRdMember(found, found.role === 'lead') });
      }

      if (action === 'adminRdLoad') {
        if (!access.admin) return res.status(403).json({ error: 'Admin access required.' });
        return res.json({
          ok: true,
          isAdmin: true,
          members: (vault.members || []).map(m => sanitizeRdMember(m, true)),
          teams: vault.teams || []
        });
      }

      if (action === 'rdSaveMember') {
        if (!access.admin) return res.status(403).json({ error: 'Only Admin can create or manage R&D Member IDs.' });
        const inputMember = req.body?.member;
        if (!inputMember || typeof inputMember !== 'object') return res.status(400).json({ error: 'Invalid member payload.' });
        const existingIdx = inputMember.id ? (vault.members || []).findIndex(m => m.id === inputMember.id) : -1;
        const existing = existingIdx >= 0 ? vault.members[existingIdx] : null;
        const memberId = String(inputMember.memberId || existing?.memberId || '').trim().slice(0, 60);
        const name = String(inputMember.name || '').trim().slice(0, 120);
        const role = inputMember.role === 'lead' ? 'lead' : 'member';
        const active = inputMember.active !== false;
        if (!memberId || !/^[A-Za-z0-9._-]{2,60}$/.test(memberId)) {
          return res.status(400).json({ error: 'Member ID must be 2-60 characters (letters, numbers, ., _, -).' });
        }
        if (!name) return res.status(400).json({ error: 'Enter the team member name.' });
        if ((vault.members || []).some(m => m.id !== existing?.id && String(m.memberId || '').toLowerCase() === memberId.toLowerCase())) {
          return res.status(400).json({ error: 'That Member ID is already registered in R&D.' });
        }
        const password = String(inputMember.password || '');
        if (!existing && (password.length < 6 || password.length > 1024)) {
          return res.status(400).json({ error: 'Set an initial password of at least 6 characters.' });
        }
        if (existing && password && (password.length < 6 || password.length > 1024)) {
          return res.status(400).json({ error: 'New password must be at least 6 characters.' });
        }
        const activeLeadsAfter = (vault.members || []).filter(m =>
          m.id !== existing?.id && m.active !== false && m.role === 'lead').length + (active && role === 'lead' ? 1 : 0);
        if (!hasEnvCreds && activeLeadsAfter < 1) {
          return res.status(400).json({ error: 'Keep at least one active R&D Lead account.' });
        }
        const creds = password ? hashRdPassword(password) : { salt: existing.salt, hash: existing.hash };
        const teamIds = [...new Set((Array.isArray(inputMember.teamIds) ? inputMember.teamIds : []).map(String).filter(Boolean))];
        const saved = {
          id: existing ? existing.id : ('rdm_' + crypto.randomUUID()),
          memberId,
          name,
          role,
          teamIds,
          salt: creds.salt,
          hash: creds.hash,
          active,
          createdAt: existing?.createdAt || new Date().toISOString()
        };
        if (existingIdx >= 0) vault.members[existingIdx] = saved;
        else (vault.members ||= []).push(saved);
        for (const t of (vault.teams || [])) {
          const set = new Set(Array.isArray(t.memberIds) ? t.memberIds : []);
          if (teamIds.includes(t.id)) set.add(saved.id);
          else set.delete(saved.id);
          t.memberIds = [...set];
        }
        const saveRes = await appsScriptPost(url, { action: 'rdSaveVault', secret, email, revision: vaultRevision, data: vault });
        if (!saveRes.ok) return res.status(saveRes.conflict ? 409 : 400).json({ error: saveRes.error || 'Could not save R&D member.' });
        return res.json({ ok: true, revision: saveRes.revision, member: sanitizeRdMember(saved, true) });
      }

      const rdCtx = buildRdContext(rdCookiePayload, vault);
      if (!rdCtx) return res.status(401).json({ error: 'R&D sign-in required. Click WORKSPACE INDEX to authenticate.' });
      const lead = isRdLead(rdCtx);

      if (action === 'rdLoad') {
        const allTeams = vault.teams || [];
        const allProjects = vault.projects || [];
        const visibleProjects = allProjects.filter(p => canAccessRdProject(rdCtx, allTeams, p));
        const myTeams = rdMemberTeamSet(rdCtx, allTeams);
        const visibleTeamIds = new Set(myTeams);
        for (const p of visibleProjects) {
          for (const tid of (p.teamIds || [])) visibleTeamIds.add(tid);
        }
        const visibleTeams = lead ? allTeams : allTeams.filter(t => visibleTeamIds.has(t.id));
        const visibleMemberIds = new Set([rdCtx.member.id]);
        for (const t of visibleTeams) {
          for (const mid of (t.memberIds || [])) visibleMemberIds.add(mid);
        }
        for (const p of visibleProjects) {
          for (const mid of (p.memberIds || [])) visibleMemberIds.add(mid);
        }
        const visibleMembers = (vault.members || [])
          .filter(m => lead || visibleMemberIds.has(m.id))
          .map(m => sanitizeRdMember(m, lead));

        const hiddenProjectIds = new Set(allProjects.filter(p => !visibleProjects.some(vp => vp.id === p.id)).map(p => p.id));
        const hiddenIntakeIds = new Set(allProjects.filter(p => hiddenProjectIds.has(p.id)).flatMap(p => p.linkedIntakeIds || []));

        let regState = null;
        try {
          const prodRes = await appsScriptPost(url, { action: 'productionLoad', secret, email });
          if (prodRes.ok && prodRes.state) regState = prodRes.state;
        } catch {}

        const rawIntakes = regState?.productIntakes || [];
        const visibleIntakes = lead ? rawIntakes : rawIntakes.filter(item =>
          (!item.projectId || !hiddenProjectIds.has(item.projectId)) && !hiddenIntakeIds.has(item.id));
        const ingredients = (regState?.ingredients || []).map(item => ({
          id: item.id, name: item.name, group: item.group, unit: item.unit, spec: item.spec || ''
        }));

        return res.json({
          ok: true,
          revision: vaultRevision,
          me: sanitizeRdMember(rdCtx.member, lead),
          isLead: lead,
          isAdmin: Boolean(access.admin),
          projects: visibleProjects,
          teams: visibleTeams,
          members: visibleMembers,
          productIntakes: visibleIntakes,
          ingredients,
          housingData: housingConfiguration,
          housingDatabase,
          housingBomMaster
        });
      }

      if (action === 'rdSaveProject') {
        const inputProj = req.body?.project;
        if (!inputProj || typeof inputProj !== 'object') return res.status(400).json({ error: 'Invalid R&D project data.' });
        const existingIdx = inputProj.id ? (vault.projects || []).findIndex(p => p.id === inputProj.id) : -1;
        const existing = existingIdx >= 0 ? vault.projects[existingIdx] : null;
        if (existing && !canAccessRdProject(rdCtx, vault.teams, existing)) {
          return res.status(403).json({ error: 'You do not have access to this R&D project.' });
        }
        if (!existing && !lead) {
          return res.status(403).json({ error: 'Only R&D Leads can create new confidential R&D projects.' });
        }
        const name = String(inputProj.name || '').trim().slice(0, 140);
        const code = String(inputProj.code || '').trim().slice(0, 60);
        if (!name || !code) return res.status(400).json({ error: 'Project code and name are required.' });
        if ((vault.projects || []).some(p => p.id !== existing?.id && String(p.code || '').toUpperCase() === code.toUpperCase())) {
          return res.status(400).json({ error: 'An R&D project with that code already exists.' });
        }
        const stages = ['Concept', 'Prototyping', 'Testing & Validation', 'Documentation', 'Pre-Production', 'Completed'];
        const stage = stages.includes(inputProj.stage) ? inputProj.stage : (existing?.stage || 'Concept');
        const cleanList = (arr, limit = 200) => Array.isArray(arr) ? arr.slice(0, limit) : [];
        const saved = {
          id: existing ? existing.id : ('rdp_' + crypto.randomUUID()),
          code,
          name,
          stage,
          applicationCode: String(inputProj.applicationCode || '').trim().slice(0, 80),
          family: String(inputProj.family || '').trim().slice(0, 100),
          summary: String(inputProj.summary || '').trim().slice(0, 3000),
          specs: String(inputProj.specs || '').trim().slice(0, 4000),
          teamIds: lead ? [...new Set(cleanList(inputProj.teamIds).map(String).filter(Boolean))] : (existing?.teamIds || []),
          memberIds: lead ? [...new Set(cleanList(inputProj.memberIds).map(String).filter(Boolean))] : (existing?.memberIds || []),
          tasks: cleanList(inputProj.tasks, 200).map(t => ({
            id: String(t.id || crypto.randomUUID()),
            title: String(t.title || '').trim().slice(0, 200),
            status: ['Todo', 'In Progress', 'Review', 'Done'].includes(t.status) ? t.status : 'Todo',
            assigneeMemberId: String(t.assigneeMemberId || '').trim().slice(0, 80),
            dueDate: String(t.dueDate || '').trim().slice(0, 30)
          })).filter(t => t.title),
          bomItems: cleanList(inputProj.bomItems, 300).map(b => ({
            sku: String(b.sku || '').trim().slice(0, 100),
            description: String(b.description || '').trim().slice(0, 200),
            qty: Number.isFinite(Number(b.qty)) && Number(b.qty) > 0 ? Number(b.qty) : 1,
            unit: String(b.unit || 'piece').trim().slice(0, 30),
            stage: String(b.stage || 'Assembly').trim().slice(0, 60),
            notes: String(b.notes || '').trim().slice(0, 300)
          })).filter(b => b.sku || b.description),
          documents: cleanList(inputProj.documents, 100).map(d => ({
            id: String(d.id || crypto.randomUUID()),
            type: String(d.type || 'Design doc').trim().slice(0, 60),
            name: String(d.name || '').trim().slice(0, 160),
            url: String(d.url || '').trim().slice(0, 2048),
            addedBy: String(d.addedBy || rdCtx.member.name).slice(0, 120),
            createdAt: String(d.createdAt || new Date().toISOString())
          })).filter(d => d.name && /^https?:\/\//i.test(d.url)),
          notes: cleanList(inputProj.notes, 300).map(n => ({
            id: String(n.id || crypto.randomUUID()),
            authorId: String(n.authorId || rdCtx.member.memberId).slice(0, 60),
            authorName: String(n.authorName || rdCtx.member.name).slice(0, 120),
            text: String(n.text || '').trim().slice(0, 2000),
            createdAt: String(n.createdAt || new Date().toISOString())
          })).filter(n => n.text),
          linkedIntakeIds: [...new Set(cleanList(inputProj.linkedIntakeIds).map(String).filter(Boolean))],
          createdBy: existing?.createdBy || rdCtx.member.memberId,
          createdAt: existing?.createdAt || new Date().toISOString(),
          updatedAt: new Date().toISOString()
        };
        if (existingIdx >= 0) vault.projects[existingIdx] = saved;
        else (vault.projects ||= []).push(saved);
        const saveRes = await appsScriptPost(url, { action: 'rdSaveVault', secret, email, revision: vaultRevision, data: vault });
        if (!saveRes.ok) return res.status(saveRes.conflict ? 409 : 400).json({ error: saveRes.error || 'Could not save R&D project.' });
        return res.json({ ok: true, revision: saveRes.revision, project: saved });
      }

      if (action === 'rdDeleteProject') {
        if (!lead) return res.status(403).json({ error: 'Only R&D Leads can delete R&D projects.' });
        const id = String(req.body?.id || '').trim();
        if (!id) return res.status(400).json({ error: 'Project ID required.' });
        vault.projects = (vault.projects || []).filter(p => p.id !== id);
        const saveRes = await appsScriptPost(url, { action: 'rdSaveVault', secret, email, revision: vaultRevision, data: vault });
        if (!saveRes.ok) return res.status(saveRes.conflict ? 409 : 400).json({ error: saveRes.error || 'Could not delete R&D project.' });
        return res.json({ ok: true, revision: saveRes.revision });
      }

      if (action === 'rdSaveTeam') {
        if (!lead) return res.status(403).json({ error: 'Only R&D Leads can manage R&D teams.' });
        const inputTeam = req.body?.team;
        if (req.body?.remove && req.body?.id) {
          const rmId = String(req.body.id);
          vault.teams = (vault.teams || []).filter(t => t.id !== rmId);
          for (const m of (vault.members || [])) m.teamIds = (m.teamIds || []).filter(tid => tid !== rmId);
          for (const p of (vault.projects || [])) p.teamIds = (p.teamIds || []).filter(tid => tid !== rmId);
          const saveRes = await appsScriptPost(url, { action: 'rdSaveVault', secret, email, revision: vaultRevision, data: vault });
          if (!saveRes.ok) return res.status(saveRes.conflict ? 409 : 400).json({ error: saveRes.error || 'Could not remove team.' });
          return res.json({ ok: true, revision: saveRes.revision });
        }
        if (!inputTeam || typeof inputTeam !== 'object') return res.status(400).json({ error: 'Invalid team payload.' });
        const name = String(inputTeam.name || '').trim().slice(0, 100);
        if (!name) return res.status(400).json({ error: 'Enter a team name.' });
        const existingIdx = inputTeam.id ? (vault.teams || []).findIndex(t => t.id === inputTeam.id) : -1;
        const existing = existingIdx >= 0 ? vault.teams[existingIdx] : null;
        if ((vault.teams || []).some(t => t.id !== existing?.id && t.name.toLowerCase() === name.toLowerCase())) {
          return res.status(400).json({ error: 'An R&D team with that name already exists.' });
        }
        const memberIds = [...new Set((Array.isArray(inputTeam.memberIds) ? inputTeam.memberIds : []).map(String).filter(Boolean))];
        const team = {
          id: existing ? existing.id : ('rdt_' + crypto.randomUUID()),
          name,
          focus: String(inputTeam.focus || '').trim().slice(0, 140),
          description: String(inputTeam.description || '').trim().slice(0, 1000),
          memberIds,
          createdAt: existing?.createdAt || new Date().toISOString()
        };
        if (existingIdx >= 0) vault.teams[existingIdx] = team;
        else (vault.teams ||= []).push(team);
        for (const m of (vault.members || [])) {
          const set = new Set(Array.isArray(m.teamIds) ? m.teamIds : []);
          if (memberIds.includes(m.id)) set.add(team.id);
          else set.delete(team.id);
          m.teamIds = [...set];
        }
        const saveRes = await appsScriptPost(url, { action: 'rdSaveVault', secret, email, revision: vaultRevision, data: vault });
        if (!saveRes.ok) return res.status(saveRes.conflict ? 409 : 400).json({ error: saveRes.error || 'Could not save team.' });
        return res.json({ ok: true, revision: saveRes.revision, team });
      }

      if (action === 'rdSaveIntake') {
        const intake = req.body?.intake;
        const publishedMenuItems = Array.isArray(req.body?.publishedMenuItems) ? req.body.publishedMenuItems : [];
        if (!intake || typeof intake !== 'object' || !intake.id) {
          return res.status(400).json({ error: 'Invalid product onboarding record.' });
        }
        if (intake.projectId) {
          const proj = (vault.projects || []).find(p => p.id === intake.projectId);
          if (!proj || !canAccessRdProject(rdCtx, vault.teams, proj)) {
            return res.status(403).json({ error: 'You do not have access to the linked R&D project.' });
          }
        }
        if (publishedMenuItems.length && !lead && !access.admin) {
          return res.status(403).json({ error: 'Only R&D Leads or Admins can publish products to the company catalogue.' });
        }
        const syncRes = await appsScriptPost(url, { action: 'rdSyncProductIntake', secret, email, intake, publishedMenuItems });
        if (!syncRes.ok) return res.status(400).json({ error: syncRes.error || 'Could not save product onboarding.' });
        if (intake.projectId) {
          const proj = (vault.projects || []).find(p => p.id === intake.projectId);
          if (proj) {
            proj.linkedIntakeIds = [...new Set([...(proj.linkedIntakeIds || []), intake.id])];
            proj.updatedAt = new Date().toISOString();
            await appsScriptPost(url, { action: 'rdSaveVault', secret, email, revision: vaultRevision, data: vault }).catch(() => null);
          }
        }
        return res.json({ ok: true, productIntakes: syncRes.productIntakes });
      }
    }
    if (action === 'intakeUpload' || action === 'servicePhotoUpload') {
      const canUpload = access.admin || access.warehouse ||
        (canSee('manufacturing') && ['store','warehouse'].includes(access.role)) ||
        (action === 'intakeUpload' && Boolean(rdCookiePayload));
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
    if (['accountsLoad', 'accountsSave'].includes(action)) {
      if (!access.admin && !canSee('accounts')) return res.status(403).json({ error: 'Accounts department access is required.' });
      const { RETINA_SCRIPT_URL: url, RETINA_SHARED_SECRET: secret } = process.env;
      if (!url || !secret) return res.status(503).json({ error: 'Apps Script is not configured.' });
      const activeEmployees = users
        .filter(u => String(u.Status || u.status || '').toLowerCase() === 'active')
        .map((u, idx) => ({
          id: String(u['Employee Email'] || u.Email || u.email || `EMP-${idx + 1}`).toLowerCase(),
          name: String(u.Name || u['Employee Name'] || u['Full Name'] || u['Employee Email'] || u.Email || '').trim(),
          email: String(u['Employee Email'] || u.Email || u.email || '').toLowerCase(),
          department: String(u.Department || u.department || u.Departments || 'Retina').trim(),
          role: String(u.Role || u.role || 'Team member').trim()
        }));
      if (action === 'accountsSave') {
        const { revision, change } = req.body || {};
        if (!Number.isSafeInteger(revision) || revision < 0 || !change || typeof change !== 'object' || Array.isArray(change)) {
          return res.status(400).json({ error: 'Invalid Accounts update.' });
        }
        if (Buffer.byteLength(JSON.stringify(change), 'utf8') > 1500000) {
          return res.status(413).json({ error: 'Accounts payload exceeds upload limit.' });
        }
        const upstream = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'text/plain;charset=utf-8' },
          body: JSON.stringify({ action, secret, email, revision, change }),
          signal: AbortSignal.timeout(25000)
        });
        const result = await upstream.json();
        if (/Unsupported backend action: accountsSave/i.test(result?.error || '')) {
          const loadRes = await fetch(url, {
            method: 'POST',
            headers: { 'Content-Type': 'text/plain;charset=utf-8' },
            body: JSON.stringify({ action: 'productionLoad', secret, email }),
            signal: AbortSignal.timeout(18000)
          });
          const prod = await loadRes.json();
          if (!prod.ok || !prod.state) {
            return res.status(502).json({ error: prod.error || 'Unable to load register for Accounts save.' });
          }
          const baseAcc = prod.state.accountsRegister && typeof prod.state.accountsRegister === 'object' ? prod.state.accountsRegister : {};
          const accRev = Number(baseAcc.__rev) || 0;
          if (revision !== accRev) {
            return res.status(409).json({ ok: false, conflict: true, error: 'Accounts data changed elsewhere. Reload and try again.' });
          }
          const mutated = applyAccountsMutation(baseAcc, change, email);
          const nextRevision = accRev + 1;
          mutated.data.__rev = nextRevision;
          const nextState = { ...prod.state, accountsRegister: mutated.data };
          const saveRes = await fetch(url, {
            method: 'POST',
            headers: { 'Content-Type': 'text/plain;charset=utf-8' },
            body: JSON.stringify({ action: 'productionSave', secret, email, state: nextState, revision: prod.revision }),
            signal: AbortSignal.timeout(25000)
          });
          const saved = await saveRes.json();
          if (!saved.ok) {
            return res.status(saved.conflict ? 409 : 400).json({ error: saved.error || 'Accounts save failed.' });
          }
          return res.json({ ok: true, revision: nextRevision, data: mutated.data, result: mutated.result, employees: activeEmployees, email });
        }
        return res.status(result.ok ? 200 : result.conflict ? 409 : 400).json({ ...result, employees: activeEmployees, email });
      }
      const upstream = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify({ action: 'accountsLoad', secret, email }),
        signal: AbortSignal.timeout(18000)
      });
      const result = await upstream.json();
      if (/Unsupported backend action: accountsLoad/i.test(result?.error || '')) {
        const loadRes = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'text/plain;charset=utf-8' },
          body: JSON.stringify({ action: 'productionLoad', secret, email }),
          signal: AbortSignal.timeout(18000)
        });
        const prod = await loadRes.json();
        if (!prod.ok) {
          return res.status(502).json({ error: prod.error || 'Unable to read the Accounts register.' });
        }
        const rawAcc = prod?.state?.accountsRegister;
        const normalized = normalizeAccountsData(rawAcc);
        const accRev = Number(rawAcc?.__rev) || 0;
        return res.json({ ok: true, revision: accRev, data: normalized, employees: activeEmployees, email });
      }
      return res.status(result.ok ? 200 : 400).json({ ...result, employees: activeEmployees, email });
    }
    if (action === 'familyCatalogueAi') {
      if (!access.admin && !canSee('manufacturing')) return res.status(403).json({ error: 'Manufacturing access is required.' });
      try {
        const draft = await draftProductFromSheet(req.body || {}, process.env);
        return res.json({ ok: true, ...draft });
      } catch (err) {
        return res.status(400).json({ error: err.message || 'Unable to read catalogue.' });
      }
    }
    if (['crmLoad','crmSave','serviceLoad','serviceSave','productReliability'].includes(action)) {
      const reliability = action === 'productReliability';
      if (!(reliability ? (canSee('manufacturing') || Boolean(rdCookiePayload)) : canSee('sales'))) return res.status(403).json({error:'Sales access is required.'});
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
      if (!access.admin && !canSee('manufacturing') && !canSee('sales') && !rdCookiePayload) {
        return res.status(403).json({error:'Manufacturing, Sales or R&D access is required.'});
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
    const estimateWrite = ['estimateSave','estimateIssue','estimatePayment','estimateEdit', 'estimateDelete','invoiceGenerate','invoiceEdit', 'invoiceIssue', 'invoiceFollowUp', 'fgCheckIn', 'readyDispatch', 'saveDispatchDetails', 'pickupUpdate', 'generalPurchaseRequest', 'generalPurchaseBill', 'purchaseOrderSave', 'purchaseOrderRelease', 'purchasePrepare', 'purchaseReceive', 'purchaseHistoryImport', 'purchaseHistoryLinkSku', 'purchaseHistoryEditVoucher', 'purchaseHistoryDelete','invoicePayment','salesProjectCreate','mockupCreate','mockupPayment'].includes(action);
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
      if(action==='mockupPayment' && !canSales && !canAccounts) return res.status(403).json({error:'Sales or Accounts access is required.'});
      if(action==='invoiceFollowUp' && !canSales && !canAccounts) return res.status(403).json({error:'Sales or Accounts access is required.'});
      if(['generalPurchaseRequest','generalPurchaseBill'].includes(action) && !canRequest) return res.status(403).json({error:'Accounts access is required.'});
      if(['purchaseOrderSave','purchaseOrderRelease'].includes(action) && !canPurchase) return res.status(403).json({error:'Purchase department access is required.'});
      if(action==='purchasePrepare' && !canReceive) return res.status(403).json({error:'Purchase or Warehouse receiving access is required.'});
      if(action==='purchaseReceive' && !canWarehouse) return res.status(403).json({error:'Warehouse access is required for stock check-in.'});
      if(action==='purchaseHistoryLinkSku' && !canReceive) return res.status(403).json({error:'Purchase or Warehouse access is required to link SKUs.'});
      if(['purchaseHistoryImport','purchaseHistoryDelete','purchaseHistoryEditVoucher'].includes(action) && !canReceive && !canRequest) return res.status(403).json({error:'Purchase, Warehouse, or Accounts access is required.'});
      if(['estimateSave','estimateIssue','estimateEdit','estimateDelete','estimatePayment','salesProjectCreate','mockupCreate'].includes(action) && !canSales)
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
          } else if (['purchaseHistoryDelete','purchaseHistoryEditVoucher'].includes(action) && est && typeof est === 'object') {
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
        const salesView=billing ? {mockupRequests:(d.productionSheets||[]).filter(sheet=>sheet.jobType==="Mock-up").map(({id,ref,projectId,name,status,warehouseReviewedAt})=>({id,ref,projectId,name,status,warehouseReviewedAt})),salesProjects:(d.tables||[]).filter(row=>row.recordType==='project'||['Commercial','Residential','Hospitality','Other project'].includes(row.kind)).map(({id,name,address})=>({id,name,address})),billingProducts:(d.menu||[]).map(({id,code,name,price,configuration,variant,unit,specs,group,hsn,image,recipe})=>({id,code,name,price,configuration,variant,unit,specs,group,hsn,image,hasApprovedBom:Boolean(Object.keys(recipe || {}).length)})),sales:d.sales,warehouseFgInbox:d.warehouseFgInbox || [],readyDispatches:d.readyDispatches || [],pickups:d.pickups || [],estimates:d.estimates||[],invoices:d.invoices||[]} : {};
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
