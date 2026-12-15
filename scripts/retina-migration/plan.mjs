import { hash, stop } from './common.mjs';
import { prepare } from './snapshot.mjs';
import { catalog, inventory } from './catalog-stock.mjs';
import { finance, financeMasters, partyFor } from './finance.mjs';
import { operations } from './operations.mjs';
import { supplementary } from './supplementary.mjs';

export async function bundledReference() {
  const [config,bomMaster,housingDatabase,supplierAliases,ledBrackets] = await Promise.all([
    import('../../server/housing-config-data.js'),
    import('../../server/housing-bom-master.js'),
    import('../../server/housing-database.js'),
    import('../../server/housing-supplier-aliases.js'),
    import('../../server/led-bracket-source.js'),
  ]);
  return { config:config.default,bomMaster:bomMaster.default,housingDatabase:housingDatabase.default,
    supplierAliases:supplierAliases.default,ledBrackets:ledBrackets.default };
}

export function buildPlan(snapshot,policy,drive,reference = {}) {
  const ctx = prepare(snapshot,policy,drive);
  ctx.inputSha = hash([ctx.snapshotSha,reference]);
  ctx.snapshotSha = hash([ctx.inputSha,ctx.policySha]);
  ctx.postedJournals = new Set();
  catalog(ctx,reference);
  inventory(ctx);
  financeMasters(ctx);
  operations(ctx);
  supplementary(ctx);
  for (const [lotId,line] of ctx.lotReceiptLinks || []) {
    const record = ctx.entities.get('stock_lots')?.get(lotId);
    if (record) {
      record.row.receipt_line_id = line;
      record.fingerprint = hash(record.row);
    }
  }
  for (const [invoiceId,item] of ctx.entities.get('invoices') || []) {
    const source = (ctx.production.invoices || []).find(row=>row.id===invoiceId);
    const linkedParty = partyFor(ctx,source || {});
    if (linkedParty) {
      item.row.party_id = linkedParty;
      item.fingerprint = hash(item.row);
    } else if (item.row.total_minor !== null) {
      ctx.issue('accounts','review','invoice-party-unresolved',item.sourceKey,'No unique Accounts party alias matches this invoice. Posting remains disabled.');
    }
  }
  finance(ctx);
  if (!ctx.entities.get('employees')?.size) ctx.issue('permissions','blocked','empty-users','Users','No live employees were mapped.');
  if (!ctx.entities.get('catalog_items')?.size) ctx.issue('catalog','blocked','empty-catalog','Products','No catalogue rows were mapped.');
  if (!ctx.entities.size) stop('The source contains no normalized rows.');
  return ctx;
}
