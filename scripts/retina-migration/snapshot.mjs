import { clean, date, generatedId, hash, key, list, present, stop, text } from './common.mjs';

const registerSpecs = {
  'Retina Production Register': 'RETINA_PRODUCTION_V1',
  'Retina Previous Purchases': 'RETINA_PRODUCTION_V1',
  'Retina Sales & Billing': 'RETINA_PRODUCTION_V1',
  'Retina Production & Purchase': 'RETINA_PRODUCTION_V1',
  'Retina Product Catalogue': 'RETINA_PRODUCTION_V1',
  'Retina Accounts Register': 'RETINA_ACCOUNTS_V1',
  'Retina R&D Vault': 'RETINA_RND_V1',
  'Retina Sales CRM': null,
  'Retina After Sales': null,
};
const sideKeys = {
  'Retina Previous Purchases':['previousPurchases'],
  'Retina Sales & Billing':['estimates','invoices','readyDispatches','pickups','sales'],
  'Retina Production & Purchase':['productionSheets','productionPurchaseRequests','purchaseOrders','pendingPurchaseReceipts','warehouseFgInbox'],
  'Retina Product Catalogue':['productFamilies','fittingLinks'],
};

export function cellValue(cell) {
  const v = cell?.effectiveValue || cell?.userEnteredValue || {};
  return v.stringValue ?? v.numberValue ?? v.boolValue ?? null;
}

export function col(row, ...names) {
  for (const name of names) {
    const field = row.fields[name.toLowerCase().trim()];
    const value = field?.formattedValue ?? cellValue(field);
    if (present(value)) return value;
  }
  return null;
}

export function rawCol(row, ...names) {
  for (const name of names) {
    const field = row.fields[name.toLowerCase().trim()];
    const value = cellValue(field);
    if (present(value)) return value;
  }
  return null;
}

function decodeRegister(sheet, expected) {
  const row = sheet.rows.find(r => r.number === 1);
  if (!row) return null;
  const values = row.cells.map(cellValue);
  if (expected && values[0] !== expected) throw Error('Register schema differs from the deployed source');
  const revision = values[expected ? 1 : 0];
  if (!Number.isSafeInteger(revision) || revision < 1) throw Error('Invalid register revision');
  const chunks = values.slice(expected ? 3 : 1);
  while (chunks.at(-1) === null) chunks.pop();
  if (!chunks.length || chunks.some(v => typeof v !== 'string' || !/^j:[A-Za-z0-9+/]+={0,2}$/.test(v))) {
    throw Error('Missing or invalid Base64 fragment');
  }
  const encoded = chunks.map(v => v.slice(2)).join('');
  const buffer = Buffer.from(encoded,'base64');
  if (buffer.toString('base64') !== encoded) throw Error('Noncanonical or truncated register fragments');
  const data = JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(buffer));
  if (!data || Array.isArray(data) || typeof data !== 'object') throw Error('Invalid decoded register object');
  return { revision,data };
}

export function prepare(snapshot, policy, drive) {
  if (snapshot.format !== 'retina-sheets-v1' || !Array.isArray(snapshot.workbooks) || policy.format !== 'retina-import-policy-v1') {
    stop('Expected a Retina Sheets export and a versioned import policy.');
  }
  if (!policy.openingAsOf || date(policy.openingAsOf) !== policy.openingAsOf) stop('Provide the approved openingAsOf business date.');
  if (drive && (drive.format !== 'retina-drive-evidence-v1' || !Array.isArray(drive.files))) stop('Expected a Drive evidence export.');
  const workbooks = snapshot.workbooks;
  for (const name of ['primary','script','supplier']) {
    if (workbooks.filter(book => book.roles.includes(name)).length !== 1) stop('Snapshot needs exactly one workbook for ' + name + '.');
  }
  const ctx = {
    policy, snapshot, snapshotSha:hash({workbooks,drive:drive || null}), policySha:hash(policy),
    records:[], entities:new Map(), issues:new Map(), failedItems:new Set(),
    drive:new Map(list(drive?.files).map(file => [file.id,file])),
    skus:new Map(), housings:new Map(), variants:new Map(), leds:new Map(), drivers:new Map(),
    invoiceEvidence:new Map(), stockEvidence:[], accountsRecords:[], statementRecords:new Map(),
    issue(area, severity, code, sourceKey, detail) {
      const issueKey = hash([area,severity,code,sourceKey,detail]);
      this.issues.set(issueKey,{ issue_key:issueKey,area,severity,code,source_key:sourceKey,detail });
    },
    entity(table, row, sourceKey, area = 'data') {
      if (!row.id) {
        this.issue(area,'blocked','missing-id',sourceKey,'The normalized record has no stable identifier.');
        return null;
      }
      const fingerprint = hash(row);
      let bucket = this.entities.get(table);
      if (!bucket) this.entities.set(table,bucket=new Map());
      const prior = bucket.get(row.id);
      if (prior && prior.fingerprint !== fingerprint) {
        this.issue(area,'blocked','conflicting-identifier',sourceKey,'Two source records map to one key in ' + table + '.');
        return null;
      }
      if (!prior) bucket.set(row.id,{ row,sourceKey,fingerprint,area });
      return row.id;
    },
    has(table,id) { return this.entities.get(table)?.has(id) || false; },
    rows(table) { return [...(this.entities.get(table)?.values() || [])].map(item => item.row); },
    tryRows(rows,area,mapper) {
      for (const row of rows) {
        const sourceKey = row.sourceKey;
        try { mapper(row,sourceKey); }
        catch (err) {
          this.issue(area,'blocked','unmapped-source-record',sourceKey,err instanceof RangeError ? 'Numeric or date value is out of range.' : (err.safeMessage || 'A source field has an invalid or ambiguous shape. Review raw evidence.'));
        }
      }
    },
    attachment(value,sourceKey) {
      const url = text(typeof value === 'object' && value !== null ? value.url || value.webViewLink || value.link : value);
      const explicitId = typeof value === 'object' ? value?.fileId || value?.driveFileId : null;
      if (!url && !explicitId) return null;
      let driveId = text(explicitId);
      if (url) {
        try {
          const u = new URL(url);
          if (['drive.google.com','docs.google.com'].includes(u.hostname)) {
            driveId ||= u.pathname.match(/\/(?:d|folders)\/([\w-]+)/)?.[1] || u.searchParams.get('id') || '';
          }
        } catch {
          this.issue('attachments','review','unparsed-reference',sourceKey,'Original attachment is a non-URL reference.');
        }
      }
      if (driveId && !/^[\w-]+$/.test(driveId)) {
        this.issue('attachments','blocked','invalid-drive-id',sourceKey,'The supplied Drive ID has an unexpected format.');
        driveId = '';
      }
      if (!driveId && !url) return null;
      const id = generatedId('attachment',driveId || url);
      if (this.has('attachments',id)) return id;
      const metadata = this.drive.get(driveId);
      if (driveId && !metadata) this.issue('attachments','review','missing-drive-metadata',id,'An existing Drive reference lacks verified metadata/ACLs.');
      return this.entity('attachments',{
        id,drive_file_id:driveId || null,original_url:metadata?.webViewLink || (driveId ? null : url),
        name:clean(metadata?.name),mime_type:clean(metadata?.mimeType),byte_size:metadata?.size || null,
        checksum:clean(metadata?.md5Checksum),owner_label:clean(metadata?.owners?.[0]?.displayName),
        uploaded_at:metadata?.createdTime || null,
      },sourceKey,'attachments');
    },
  };
  const registrations = {};
  if (snapshot.verification?.allMatched===false) {
    ctx.issue('data','blocked','snapshot-read-mismatch','export','The Sheets verification passes disagreed. Obtain a consistent source snapshot.');
  }
  for (const book of workbooks) {
    for (const sheet of book.sheets) {
      const title = sheet.properties.title;
      const tabKey = key(book.id,title);
      ctx.records.push({ kind:'tab',key:tabKey,payload:{ sheet:sheet.properties,merges:sheet.merges,protectedRanges:sheet.protectedRanges } });
      for (const row of sheet.rows) {
        if (row.cells.some(cell => cell?.effectiveValue?.errorValue)) {
          ctx.issue('data','blocked','sheet-cell-error',key(book.id,title,row.number),'The source contains a Sheets calculation or value error.');
        }
        ctx.records.push({ kind:'row',key:key(book.id,title,row.number),payload:row.cells });
      }
      if (book.roles.includes('script') && Object.hasOwn(registerSpecs,title)) {
        try {
          const register = decodeRegister(sheet,registerSpecs[title]);
          if (register) {
            registrations[title] = register;
            ctx.records.push({ kind:'register',key:tabKey,payload:register });
          }
        } catch {
          ctx.issue('data','blocked','invalid-register',tabKey,'Register could not be decoded at the audited schema and revision.');
        }
      }
    }
  }
  for (const file of ctx.drive.values()) ctx.records.push({ kind:'drive',key:key(file.id),payload:file });
  ctx.registrations = registrations;
  const prod = registrations['Retina Production Register'];
  ctx.production = { ...prod?.data };
  if (!prod) ctx.issue('data','blocked','missing-production-register','script','No decodable production register was exported.');
  for (const [title,names] of Object.entries(sideKeys)) {
    const side = registrations[title];
    if (!side) continue;
    const mismatched = prod?.revision !== side.revision;
    const approval = text(policy.sideRevisions?.[title]);
    if (mismatched) {
      ctx.issue('data',approval ? 'review' : 'blocked','side-revision-mismatch',title,
        'Main and side revisions differ. Legacy reader prefers the side bucket; compare evidence before approval.');
    }
    if (!mismatched || approval) for (const name of names) {
      if (Object.hasOwn(side.data,name)) ctx.production[name] = side.data[name];
    }
  }
  const dedicated = registrations['Retina Accounts Register']?.data;
  const fallback = prod?.data.accountsRegister;
  const compareDedicated = dedicated && { ...dedicated };
  const compareFallback = fallback && { ...fallback };
  if (compareDedicated) delete compareDedicated.__rev;
  if (compareFallback) delete compareFallback.__rev;
  if (dedicated && fallback && hash(compareDedicated) !== hash(compareFallback)) {
    const chosen = ['dedicated','fallback'].includes(policy.accountsSource) && text(policy.accountsDecision);
    ctx.issue('accounts',chosen ? 'review' : 'blocked','accounts-source-conflict','Accounts',
      'Dedicated Accounts and production fallback differ. The unselected source remains in the snapshot.');
    ctx.accounts = chosen ? (policy.accountsSource === 'fallback' ? fallback : dedicated) : null;
  } else ctx.accounts = dedicated || fallback || null;
  if (!ctx.accounts) ctx.issue('accounts','blocked','no-approved-accounts-source','Accounts','Accounts data is absent or requires an explicit source decision.');
  for (const [name,title] of Object.entries({ rd:'Retina R&D Vault',crm:'Retina Sales CRM',service:'Retina After Sales' })) {
    ctx[name] = registrations[title]?.data || {};
  }
  ctx.manifest = workbooks.map(book => ({ id:book.id,roles:book.roles,tabs:book.sheets.map(s => s.properties.title) }));
  return ctx;
}

export function tabular(ctx,role,title,head = 1) {
  const workbook = ctx.snapshot.workbooks.find(book => book.roles.includes(role));
  const sheet = workbook?.sheets.find(sheet => sheet.properties.title === title);
  if (!sheet) return [];
  const headers = sheet.rows.find(row => row.number === head)?.cells.map(cell => text(cellValue(cell)).toLowerCase());
  if (!headers || new Set(headers.filter(Boolean)).size !== headers.filter(Boolean).length) {
    ctx.issue('data','blocked','invalid-tab-header',key(role,title),'The configured header row is missing or contains duplicate nonblank columns.');
    return [];
  }
  return sheet.rows.filter(row => row.number > head).map(row => ({
    ...row,fields:Object.fromEntries(headers.map((name,i) => [name,row.cells[i]]).filter(([name]) => name)),
    sourceKey:key(workbook.id,title,row.number),
  }));
}

export function fromRegister(data,name,source) {
  return list(data?.[name]).map((value,index) => ({ value, index, sourceKey:key(source,name,value?.id || index,index) }));
}
