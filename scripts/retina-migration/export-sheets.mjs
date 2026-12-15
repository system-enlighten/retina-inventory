import { GoogleAuth } from 'google-auth-library';
import { hash, main, saveJson, stop } from './common.mjs';

const scope = 'https://www.googleapis.com/auth/spreadsheets.readonly';
const base = 'https://sheets.googleapis.com/v4/spreadsheets/';
const fieldMask = 'properties(title,locale,timeZone),namedRanges,sheets(properties,merges,protectedRanges,basicFilter,filterViews)';
const cells = 'sheets(data(startRow,startColumn,rowData(values(userEnteredValue,effectiveValue,formattedValue,hyperlink,note,effectiveFormat(numberFormat)))))';

async function get(client, url, description) {
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      return (await client.request({ url, method: 'GET', timeout: 60000, retry: false })).data;
    } catch (error) {
      const status = error.response?.status;
      if (attempt < 4 && (status === 429 || status >= 500 || !status)) {
        await new Promise(resolve => setTimeout(resolve, 1000 * 2 ** attempt));
      } else {
        stop('Sheets read failed for ' + description + (status ? ' (HTTP ' + status + ').' : '.'));
      }
    }
  }
}

const sheetName = value => "'" + value.replaceAll("'", "''") + "'";

async function exportWorkbook(client, id, roles) {
  const url = base + encodeURIComponent(id);
  const metadataUrl = url + '?' + new URLSearchParams({ fields: fieldMask });
  const metadata = await get(client, metadataUrl, roles.join('/'));
  const sheets = [];
  for (const sheet of metadata.sheets || []) {
    const { title, sheetType, gridProperties } = sheet.properties;
    const rows = [];
    if (sheetType !== 'OBJECT' && gridProperties?.rowCount) {
      for (let start = 1; start <= gridProperties.rowCount; start += 500) {
        const end = Math.min(start + 499, gridProperties.rowCount);
        const query = new URLSearchParams({
          ranges: sheetName(title) + '!' + start + ':' + end, includeGridData: 'true', fields: cells,
        });
        const result = await get(client, url + '?' + query, roles.join('/') + ' tab ' + (sheets.length + 1));
        for (const block of result.sheets?.[0]?.data || []) {
          const columnOffset = block.startColumn || 0;
          (block.rowData || []).forEach((row, index) => {
            const values = [...Array(columnOffset).fill(null), ...(row.values || [])].map(cell =>
              cell && Object.keys(cell).length ? cell : null);
            while (values.length && values.at(-1) == null) values.pop();
            if (values.some(cell => cell && (cell.userEnteredValue || cell.effectiveValue || cell.note || cell.hyperlink))) {
              rows.push({ number: (block.startRow || 0) + index + 1, cells: values });
            }
          });
        }
      }
    }
    sheets.push({ ...sheet, rows });
  }
  const after = await get(client, metadataUrl, roles.join('/') + ' final metadata check');
  if (hash(metadata) !== hash(after)) stop('Workbook structure changed during export. Retry within the approved snapshot window.');
  return { id, roles, properties: metadata.properties, namedRanges: metadata.namedRanges || [], sheets };
}

main(async ([output,flag,...extra]) => {
  if (!output || extra.length || (flag && flag!=='--verify')) {
    stop('Usage: node export-sheets.mjs <new-private-snapshot.json> [--verify]');
  }
  const main = process.env.RETINA_EXPORT_PRIMARY_SHEET_ID;
  const backend = process.env.RETINA_EXPORT_SCRIPT_SHEET_ID;
  const supplier = process.env.RETINA_EXPORT_SUPPLIER_SHEET_ID;
  const history = process.env.RETINA_EXPORT_PURCHASE_HISTORY_SHEET_ID;
  if (!main || !backend || !supplier) stop('Configure the primary, actual Apps Script and Supplier Master workbook IDs. Repeat the ID when they are the same workbook.');
  if (!history && process.env.RETINA_EXPORT_HISTORY_DISABLED !== 'true') {
    stop('Provide the historical purchases workbook or explicitly confirm that it is disabled.');
  }
  const byId = new Map();
  for (const [role,id] of Object.entries({ primary:main, script:backend, supplier, history })) {
    if (!id) continue;
    if (!/^[\w-]+$/.test(id)) stop('Use the workbook ID, rather than a URL, for each export input.');
    if (!byId.has(id)) byId.set(id, []);
    byId.get(id).push(role);
  }
  const ancillary = (process.env.RETINA_EXPORT_REFERENCE_SHEET_IDS || '').split(',').map(id => id.trim()).filter(Boolean);
  ancillary.forEach((id,index) => {
    if (!/^[\w-]+$/.test(id)) stop('Use comma-separated workbook IDs for reference sources.');
    if (!byId.has(id)) byId.set(id, []);
    byId.get(id).push('reference-' + (index + 1));
  });
  const auth = await new GoogleAuth({ scopes: [scope] }).getClient();
  const workbooks = [];
  const startedAt = new Date().toISOString();
  for (const [id,roles] of byId) workbooks.push(await exportWorkbook(auth,id,roles));
  const verification={mode:flag?'two-pass':'single-pass'};
  if (flag) {
    const checks=[];
    for (const original of workbooks) {
      const reread=await exportWorkbook(auth,original.id,original.roles);
      const matches=hash(original)===hash(reread);
      checks.push({roles:original.roles,matches});
    }
    verification.checks=checks;
    verification.allMatched=checks.every(check=>check.matches);
  }
  await saveJson(output, { format:'retina-sheets-v1',startedAt,finishedAt:new Date().toISOString(),verification,workbooks });
  console.log('Private Sheets snapshot written for %d workbook(s).', workbooks.length);
  if (verification.allMatched===false) stop('Workbook content changed on the verification pass. Keep this export as evidence and repeat from a stable cutoff.');
});
