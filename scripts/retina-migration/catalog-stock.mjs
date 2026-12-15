import { clean, date, decimal, exactSum, generatedId, integer, key, list, sheetTimestamp, text } from './common.mjs';
import { col, fromRegister, rawCol, tabular } from './snapshot.mjs';

const code = value => text(value).toUpperCase();
const departmentKey = value => text(value).toLowerCase().replaceAll('&',' and ').replace(/[^a-z0-9]+/g,' ').trim();
const departments = new Map([
  ['manufacturing operations','manufacturing'],['sales and distribution','sales'],['purchase and supply chain','purchase'],
  ['marketing','marketing'],['accounts','accounts'],['patent and legal team','legal'],['hr and team building','hr'],
]);
const normalizeHeader = v => text(v).toLowerCase().replace(/\s+department$/,'');

function addEmployee(ctx,row,sourceKey) {
  const email = text(col(row,'employee email','email')).toLowerCase();
  const legacy = clean(col(row,'department'));
  const role = text(col(row,'role') || 'employee').toLowerCase();
  const status = text(col(row,'status'));
  const label = normalizeHeader(departmentKey(legacy));
  const warehouse = ['warehouse','warehouse team','stockroom'].includes(label);
  if (!email || !email.includes('@') || !status) throw Error('Invalid employee');
  const department = warehouse ? 'manufacturing' : departments.get(label) || [...departments.values()].find(d => d === label) || null;
  const id = ctx.entity('employees',{ id:email,email,name:clean(col(row,'name','employee name','full name')),status,legacy_department:legacy,warehouse },sourceKey,'permissions');
  if (id) ctx.entity('employee_roles',{ id:email,employee_id:email,role,department_id:department },sourceKey,'permissions');
  if (!department && label) ctx.issue('permissions','review','unknown-department',sourceKey,'The legacy label does not grant regular department access.');
}

export function lookupItem(ctx,sku) {
  return ctx.skus.get(code(sku)) || null;
}

function addCatalogItem(ctx,sku,name,category,unit,status,price,attachment,sourceKey) {
  const display = text(sku);
  if (!display) throw Error('Missing SKU');
  const existing = lookupItem(ctx,display);
  if (existing) return existing;
  const id = ctx.entity('catalog_items',{
    id:display,sku:display,name:text(name) || display,category:clean(category),unit:clean(unit),
    status:text(status) || 'Active',display_price:decimal(price,4),image_attachment_id:attachment,
  },sourceKey,'catalog');
  ctx.skus.set(code(display),id);
  return id;
}

function addCategory(ctx,kind,serial,item,specs,sourceKey) {
  const table = { Housing:'housings',LED:'led_modules',Driver:'drivers' }[kind];
  const map = { Housing:ctx.housings,LED:ctx.leds,Driver:ctx.drivers }[kind];
  const id = text(serial) || item;
  if (map.has(id)) {
    if (ctx.entities.get(table).get(map.get(id))?.row.catalog_item_id !== item) {
      ctx.issue('catalog','blocked','category-serial-conflict',sourceKey,'Two products map to the same category serial.');
    }
    return map.get(id);
  }
  const extras = kind === 'Housing' ? {} : { drive_mode:clean(specs?.mode) };
  const result = ctx.entity(table,{ id,catalog_item_id:item,serial:clean(serial),specs,...extras },sourceKey,'catalog');
  map.set(id,result);
  return result;
}

function addAlias(ctx,namespace,alias,item,sourceKey) {
  if (!text(alias) || !item) return;
  ctx.entity('sku_aliases',{ id:generatedId('alias',namespace,alias),namespace,alias:text(alias),catalog_item_id:item },sourceKey,'catalog');
}

function addVariant(ctx,housing,id,values,sourceKey) {
  const variantKey = key(housing,id);
  if (ctx.variants.has(variantKey)) {
    const current = ctx.entities.get('housing_variants').get(ctx.variants.get(variantKey)).row;
    for (const [field,value] of Object.entries(values)) {
      if (presentValue(value) && presentValue(current[field]) && text(current[field]) !== text(value)) {
        ctx.issue('catalog','review','variant-reference-disagreement',sourceKey,'Live variant and bundled reference differ.');
      }
    }
    return;
  }
  const variantId = generatedId('variant',housing,id);
  ctx.entity('housing_variants',{id:variantId,housing_id:housing,sequence:text(id),...values},sourceKey,'catalog');
  ctx.variants.set(variantKey,variantId);
}
const presentValue = value => text(value) !== '';

export function catalog(ctx,reference) {
  const primary = ctx.snapshot.workbooks.find(book => book.roles.includes('primary'));
  const script = ctx.snapshot.workbooks.find(book => book.roles.includes('script'));
  const productKeys = new Set();
  ctx.tryRows(tabular(ctx,'primary','Products'),'catalog',(row,s) => {
    const sku = col(row,'sku');
    if (productKeys.has(code(sku))) {
      ctx.issue('catalog','blocked','duplicate-product-sku',s,'Products contains a repeated case-insensitive SKU.');
      return;
    }
    productKeys.add(code(sku));
    addCatalogItem(ctx,sku,col(row,'product name'),col(row,'category'),col(row,'unit'),col(row,'status'),
      rawCol(row,'selling price','unit price','price'),ctx.attachment(col(row,'image url'),s),s);
  });
  ctx.tryRows(tabular(ctx,'primary','Users'),'permissions',(row,s) => addEmployee(ctx,row,s));
  if (primary.id !== script.id) {
    ctx.issue('permissions','review','split-primary-and-script','Users',
      'The Vercel and Apps Script workbooks differ. Compare their Users, Products and category data and approve effective permissions.');
    const projection = role => tabular(ctx,role,'Users').map(row => [
      text(col(row,'employee email','email')).toLowerCase(),departmentKey(col(row,'department')),
      text(col(row,'role')).toLowerCase(),text(col(row,'status')).toLowerCase(),
    ]).sort((a,b)=>key(...a).localeCompare(key(...b)));
    if (JSON.stringify(projection('primary')) !== JSON.stringify(projection('script'))) {
      ctx.issue('permissions','blocked','split-user-role-disagreement','Users','Vercel and Apps Script employee roles or active status disagree.');
    }
  }
  for (const kind of ['Housing','LED','Driver']) {
    const categorySheets = primary.id === script.id ? ['primary'] : ['primary','script'];
    for (const role of categorySheets) ctx.tryRows(tabular(ctx,role,kind),'catalog',(row,s) => {
      const sku = col(row,'sku');
      const item = addCatalogItem(ctx,sku,col(row,'product name'),kind,col(row,'unit'),col(row,'status'),null,
        ctx.attachment(col(row,'image url'),s),s);
      const details = rawCol(row,'details json');
      addCategory(ctx,kind,col(row,'number','s#','s #','s.no','s no'),item,details ? JSON.parse(details) : {},s);
    });
  }
  for (const [serial,details] of Object.entries(reference.config?.housings || {})) {
    const s = key('bundle','housing',serial);
    const existing = ctx.housings.get(serial);
    const item = existing ? ctx.entities.get('housings').get(existing).row.catalog_item_id
      : addCatalogItem(ctx,'D.'+serial,details.name,'Housing',null,null,null,null,s);
    const housing = addCategory(ctx,'Housing',serial,item,details,s);
    addAlias(ctx,'housing-serial','Housing-'+serial,item,s);
    addAlias(ctx,'housing-product-code',details.spec?.[0],item,s);
    ctx.entity('compatibility_rules',{id:generatedId('housing-rules',housing),housing_id:housing,source_rule:{
      origin:'housing-config-data.js',spec:details.spec,finished:details.finished,options:details.options,
    }},s,'catalog');
  }
  for (const [kind,values] of [['LED',reference.config?.led],['Driver',reference.config?.drivers]]) {
    for (const [serial,models] of Object.entries(values || {})) {
      const s = key('bundle',kind,serial);
      const table = kind === 'LED' ? 'led_modules' : 'drivers';
      const existing = (kind === 'LED' ? ctx.leds : ctx.drivers).get(serial);
      const item = existing ? ctx.entities.get(table).get(existing).row.catalog_item_id
        : addCatalogItem(ctx,(kind === 'LED' ? 'D0.'+serial+'.0' : 'D0.0.'+serial),models[0]?.[0],kind,null,null,null,null,s);
      addCategory(ctx,kind,serial,item,{ mode:kind === 'Driver' ? models[0]?.[1] : null,models },s);
      for (const model of models) addAlias(ctx,'bundle-model-'+kind,model[0],item,s);
    }
  }
  for (const row of tabular(ctx,'primary','Variants')) {
    const h = ctx.housings.get(text(col(row,'housing#')).replace(/^Housing-|^D\./i,''));
    if (!h) { ctx.issue('catalog','blocked','variant-housing-missing',row.sourceKey,'No matching housing serial.'); continue; }
    addVariant(ctx,h,col(row,'sequence') || col(row,'sku'),{
      sku:clean(col(row,'sku')),beam_angle:clean(col(row,'beam angle')),mounting_trim:clean(col(row,'mounting trim')),
      reflector_colour:clean(col(row,'reflector colour')),body_colour:clean(col(row,'body colour')),mount:clean(col(row,'mount')),
    },row.sourceKey);
  }
  for (const [serial,details] of Object.entries(reference.config?.housings || {})) {
    const h = ctx.housings.get(serial);
    for (const [variant,fields] of Object.entries(details.variants || {})) addVariant(ctx,h,variant,{
      beam_angle:clean(fields[0]),mounting_trim:clean(fields[1]),reflector_colour:clean(fields[2]),body_colour:clean(fields[3]),mount:clean(fields[4]),
    },key('bundle','variant',serial,variant));
  }
  ctx.tryRows(tabular(ctx,'primary','Dimensions'),'catalog',(row,s) => {
    const housing = ctx.housings.get(text(col(row,'housing#')).replace(/^Housing-|^D\./i,''));
    const part = col(row,'part sku');
    if (!housing) throw Error('Missing housing');
    ctx.entity('part_dimensions',{ id:generatedId('dimension',s),housing_id:housing,part_id:lookupItem(ctx,part),part_sku:clean(part),
      description:clean(col(row,'part name')),dimension:clean(col(row,'dimension')),image_attachment_id:ctx.attachment(col(row,'image url'),s),
      notes:clean(col(row,'notes')),
    },s,'catalog');
  });
  for (const [alias,target] of Object.entries(ctx.policy.skuAliases || {})) {
    const item = lookupItem(ctx,target);
    if (!item || (lookupItem(ctx,alias) && lookupItem(ctx,alias) !== item)) {
      ctx.issue('catalog','blocked','invalid-approved-sku-alias',key(alias),'The approved alias overlaps a different SKU or its target is missing.');
    } else {
      ctx.skus.set(code(alias),item);
      addAlias(ctx,'approved',alias,item,key('policy',alias));
    }
  }
  for (const [name,data] of Object.entries(reference)) ctx.records.push({kind:'bundled',key:key(name),payload:data});
  const p = ctx.production;
  ctx.tryRows(fromRegister(p,'ingredients','production'),'inventory',({value:v},s) => {
    const sku = text(v.id);
    addCatalogItem(ctx,sku,v.name,'Component',v.unit,'Active',null,null,s);
    inventoryItem(ctx,sku,v.name,v.unit,v.life,s);
  });
  ctx.tryRows(fromRegister(p,'menu','production'),'catalog',({value:v},s) => {
    const item = addCatalogItem(ctx,v.code || v.id,v.name,'Configured product',v.unit,'Active',v.price,ctx.attachment(v.image,s),s);
    const cfg = v.configuration;
    let configuration = null;
    if (cfg) {
      const housing = ctx.housings.get(text(cfg.housing).replace(/^Housing-/i,'')) || null;
      const variant = ctx.variants.get(key(housing,cfg.variant)) || null;
      const led = ctx.leds.get(text(cfg.led)) || null;
      const driver = ctx.drivers.get(text(cfg.driver)) || null;
      if ((cfg.housing && !housing) || (cfg.variant && !variant) || (cfg.led && !led) || (cfg.driver && !driver)) {
        ctx.issue('catalog','blocked','unresolved-configuration',s,'A configuration has a housing, variant, LED or driver reference without a normalized target.');
      }
      configuration = ctx.entity('configurations',{ id:text(v.id),item_id:item,product_code:text(cfg.code || v.code || v.id),
        housing_id:housing,variant_id:variant,led_id:led,driver_id:driver,length_mm:integer(v.linearLengthMm) },s,'catalog');
    }
    const recipe = Object.entries(v.recipe || {}).map(([sku,qty]) => [sku,sku,qty,null,[]]);
    const tree = list(v.sourceBOM);
    if (tree.length || recipe.length) {
      const bom = ctx.entity('boms',{ id:text(v.id),catalog_item_id:item,configuration_id:configuration,name:clean(v.name) },s,'catalog');
      const rev = ctx.entity('bom_revisions',{ id:key(bom,v.bomRevision ?? 'legacy'),bom_id:bom,revision:text(v.bomRevision ?? 'legacy') },s,'catalog');
      const readTree = (nodes,parent,depth) => {
        if (depth > 50) throw Error('Unexpected BOM depth');
        nodes.forEach(([sku,name,qty,unit,children],i) => {
          const id = generatedId('bom-node',rev,parent,i);
          ctx.entity('bom_nodes',{ id,revision_id:rev,parent_id:parent,item_id:lookupItem(ctx,sku),raw_sku:clean(sku),name:clean(name),
            quantity:decimal(qty || 1),unit:clean(unit),sort_order:i,kind:children?.length ? 'assembly' : 'component' },s,'catalog');
          readTree(list(children),id,depth+1);
        });
      };
      readTree(tree.length ? tree : recipe,null,0);
    }
  });
  mapReferenceBom(ctx,reference);
}

function mapReferenceBom(ctx,reference) {
  const rows = tabular(ctx,'primary','BOM_Master');
  const groups = new Map();
  for (const row of rows) {
    const h = text(col(row,'housing#')).replace(/^Housing-|^D\./i,'');
    if (!groups.has(h)) groups.set(h,[]);
    groups.get(h).push(row);
  }
  for (const [serial,source] of Object.entries(reference.bomMaster || {})) {
    if (groups.has(serial)) continue;
    const parts = list(source.Parts);
    if (parts.length) groups.set(serial,parts.map(([index,dimension,name,sku,qty,unit,tag],i) => ({
      sourceKey:key('bundle','BOM',serial,i), fields:Object.fromEntries(Object.entries({
        's#':index,dimension,description:name,sku,quantity:qty,unit,'#tag':tag,
      }).map(([k,v]) => [k,{ effectiveValue:typeof v === 'number' ? { numberValue:v } : { stringValue:v } }])),
    })));
  }
  for (const [serial,items] of groups) {
    const housing = ctx.housings.get(serial);
    if (!housing) { ctx.issue('catalog','blocked','bom-housing-missing',key(serial),'BOM has no matching housing serial.'); continue; }
    const item = ctx.entities.get('housings').get(housing).row.catalog_item_id;
    const bom = ctx.entity('boms',{id:generatedId('housing-bom',serial),catalog_item_id:item,name:'Housing BOM'},key(serial),'catalog');
    const rev = ctx.entity('bom_revisions',{id:key(bom,'reference'),bom_id:bom,revision:'reference'},key(serial),'catalog');
    const ids = new Map();
    const definitions = items.map((row,i) => {
      const sku = text(col(row,'sku'));
      const id = generatedId('reference-bom-node',rev,col(row,'s#'),i);
      if (sku) ids.set(code(sku),[...(ids.get(code(sku)) || []),id]);
      return { ...row,id,sku,index:i };
    });
    const waiting = [...definitions];
    const pending = new Set(waiting.map(row => row.id));
    while (waiting.length) {
      const before = waiting.length;
      for (let i=0;i<waiting.length;) {
        const row = waiting[i];
        const parent = col(row,'parent sku');
        const candidates = ids.get(code(parent)) || [];
        if (parent && (candidates.length !== 1 || candidates[0] === row.id)) {
          ctx.issue('catalog','blocked','ambiguous-bom-parent',row.sourceKey,'A parent SKU is missing, repeated, or self-referential.');
        } else if (pending.has(candidates[0])) { i++; continue; }
        else {
          ctx.tryRows([row],'catalog',(_,s) => ctx.entity('bom_nodes',{
            id:row.id,revision_id:rev,parent_id:candidates[0] || null,item_id:lookupItem(ctx,row.sku),raw_sku:clean(row.sku),
            name:clean(col(row,'description')),quantity:decimal(rawCol(row,'quantity') ?? 1),unit:clean(col(row,'unit')),
            sort_order:row.index,kind:clean(col(row,'row type')),stage:clean(col(row,'#tag')),variable_group:clean(col(row,'variable group')),
          },s,'catalog'));
        }
        pending.delete(row.id);
        waiting.splice(i,1);
      }
      if (waiting.length === before) {
        for (const row of waiting) ctx.issue('catalog','blocked','cyclic-bom',row.sourceKey,'The BOM cannot be ordered without a cycle.');
        break;
      }
    }
  }
}

function inventoryItem(ctx,sku,name,unit,life,s) {
  const item = lookupItem(ctx,sku);
  const id = item || text(sku);
  if (!id) throw Error('Missing inventory SKU');
  const current = ctx.entities.get('inventory_items')?.get(id)?.row;
  if (current) return id;
  return ctx.entity('inventory_items',{ id,catalog_item_id:item,sku:item || text(sku),name:text(name) || id,
    unit:text(unit) || 'Nos',shelf_life_days:integer(life) },s,'inventory');
}

export function inventory(ctx) {
  const p = ctx.production;
  const location = (label,s) => {
    const name = text(label) || '(unspecified)';
    return ctx.entity('stock_locations',{ id:generatedId('location',name),source_label:name },s,'inventory');
  };
  const importBalance = (params,s) => {
    const { model,item,locationId,quantity,lotId,condition,receivedOn,receivedQty } = params;
    if (!item || quantity === null || Number(quantity) < 0) {
      if (item) ctx.failedItems.add(item);
      throw Error('Invalid stock balance');
    }
    const id = generatedId('stock-source',model,model === 'register' ? lotId : s);
    const row = { id,item_id:item,model,location_id:locationId,observed_lot_id:lotId,
      quantity,received_quantity:receivedQty || null,observed_date:receivedOn,condition:clean(condition) };
    if (ctx.has('stock_source_balances',id)) {
      ctx.failedItems.add(item);
      ctx.issue('inventory','blocked','duplicate-stock-source-id',s,'Repeated source balance or lot identifier.');
      return;
    }
    ctx.entity('stock_source_balances',row,s,'inventory');
    ctx.stockEvidence.push(row);
  };
  const primary = ctx.snapshot.workbooks.find(book => book.roles.includes('primary'));
  const script = ctx.snapshot.workbooks.find(book => book.roles.includes('script'));
  const legacyRole = primary.id === script.id ? 'primary' : ctx.policy.legacyStockWorkbook;
  if (!['primary','script'].includes(legacyRole)) {
    ctx.issue('inventory','blocked','split-stock-workbooks','Stock','Select the Vercel or Apps Script workbook as the legacy inventory source, with a documented decision.');
  } else {
    const slots = new Set();
    ctx.tryRows(tabular(ctx,legacyRole,'Stock'),'inventory',(row,s) => {
      const sourceUnit = clean(col(row,'unit'));
      const item = inventoryItem(ctx,col(row,'sku'),col(row,'product name'),sourceUnit,null,s);
      const locationId = location(col(row,'storage location','location'),s);
      const slot = key(item,locationId);
      if (slots.has(slot) || (sourceUnit && code(sourceUnit) !== code(ctx.entities.get('inventory_items').get(item).row.unit))) {
        ctx.failedItems.add(item);
        ctx.issue('inventory','blocked','legacy-stock-duplicate-or-unit-conflict',s,'Duplicate SKU and location or a different source unit.');
      }
      slots.add(slot);
      const lotId = generatedId('legacy-lot',item,locationId,s);
      ctx.entity('stock_lots',{ id:lotId,item_id:item,location_id:locationId },s,'inventory');
      try {
        importBalance({model:'legacy',item,locationId,quantity:decimal(rawCol(row,'quantity')),lotId,
          receivedOn:date(rawCol(row,'last updated'))},s);
      } catch (error) { ctx.failedItems.add(item); throw error; }
    });
    ctx.tryRows(tabular(ctx,legacyRole,'Transactions'),'inventory',(row,s) => {
      const dateValue = rawCol(row,'date','timestamp');
      ctx.entity('legacy_stock_events',{id:generatedId('legacy-move',s),item_id:knownStock(ctx,col(row,'sku')),
        source_model:'legacy',document_reference:clean(col(row,'transaction id','reference')),
        occurred_at:sheetTimestamp(dateValue,(legacyRole==='primary' ? primary : script).properties?.timeZone),
        occurred_on:date(dateValue),movement_type:clean(col(row,'type')),quantity:decimal(rawCol(row,'quantity')),
        balance_after:decimal(rawCol(row,'balance after')),actor:clean(col(row,'employee email','user')),note:clean(col(row,'notes','reference')),
      },s,'inventory');
    });
  }
  ctx.tryRows(fromRegister(p,'batches','production'),'inventory',({value:v},s) => {
    const sku = text(v.ingredient);
    const item = knownStock(ctx,sku);
    if (!item) throw Error('Unresolved ingredient stock');
    try {
      const locationId = location([v.room,v.shelf].filter(Boolean).join(' · '),s);
      const lot = ctx.entity('stock_lots',{id:text(v.id),item_id:item,location_id:locationId,lot_code:clean(v.lot),
        condition:clean(v.condition),received_on:date(v.received),expires_on:date(v.expiry),unit_cost:decimal(v.unitCost,4)},s,'inventory');
      const quantity = decimal(v.left);
      const receivedQty = decimal(v.receivedQty);
      if (Number(quantity) > Number(receivedQty) && receivedQty !== null) throw Error('Lot exceeds received balance');
      importBalance({ model:'register',item,locationId,lotId:lot,quantity,receivedQty,condition:v.condition,receivedOn:date(v.received) },s);
    } catch (error) { ctx.failedItems.add(item); throw error; }
  });
  ctx.tryRows(fromRegister(p,'activity','production'),'inventory',({value:v},s) => {
    const sku = v.sku || text(v.name).match(/\(([^()]*)\)\s*$/)?.[1];
    ctx.entity('legacy_stock_events',{ id:text(v.id) || generatedId('batch-event',s),item_id:knownStock(ctx,sku),source_model:'register',
      document_reference:clean(v.ref),occurred_on:date(v.date),quantity:decimal(v.qty),location_label:clean(v.location),note:clean(v.reason),
    },s,'inventory');
  });
  const groups = new Map();
  for (const line of ctx.stockEvidence) {
    if (!groups.has(line.item_id)) groups.set(line.item_id,[]);
    groups.get(line.item_id).push(line);
  }
  for (const [id,lines] of groups) {
    const sets = Object.groupBy(lines,line=>line.model);
    const decision = ctx.policy.stockBySku?.[id];
    let model = sets.register ? 'register' : 'legacy';
    let reason = 'Only one model has a source balance';
    if (sets.legacy && sets.register) {
      if (!decision?.reason || !sets[decision.model] || !['legacy','register'].includes(decision.model)) {
        ctx.issue('inventory','blocked','overlapping-stock-models',id,'Contains both stock models. An explicit owner-approved authority decision is required.');
        continue;
      }
      model = decision.model;
      reason = text(decision.reason);
      const comparison = group => exactSum(group.map(row=>row.quantity));
      if (comparison(sets.legacy) !== comparison(sets.register)) {
        ctx.issue('inventory','review','stock-model-quantity-difference',id,'Source totals disagree. The unselected source remains available for reconciliation.');
      }
    }
    if (ctx.failedItems.has(id)) continue;
    if (primary.id !== script.id && (!legacyRole || !text(ctx.policy.legacyStockDecision))) continue;
    ctx.entity('stock_authority',{ id,model,approval_note:reason },id,'inventory');
    for (const source of sets[model]) {
      if (source.quantity === '0') continue;
      ctx.entity('stock_movements',{ id:generatedId('opening',source.id),item_id:id,lot_id:source.observed_lot_id,
        kind:'opening',quantity_delta:source.quantity,occurred_at:ctx.policy.openingAsOf+'T00:00:00+05:30',
        document_reference:'Retina migration opening',source_balance_id:source.id },id,'inventory');
    }
  }
}
export function knownStock(ctx,sku) {
  const id = lookupItem(ctx,sku) || text(sku);
  return ctx.has('inventory_items',id) ? id : null;
}
