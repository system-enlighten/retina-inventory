import { digest, HttpError, once, schema } from './database.js';

const clean = value=>String(value ?? '').trim();
const nullable = value=>clean(value)||null;
const location = batch=>[batch.room,batch.shelf].filter(Boolean).join(' · ') || '(unspecified)';
const skuKey = sku=>clean(sku).toUpperCase();

function amount(value) {
  const input=clean(value);
  if (!/^-?\d{1,13}(?:\.\d{1,6})?$/.test(input)) throw new HttpError(400,'Stock quantity must have at most six decimal places.');
  const [whole,fraction='']=input.replace('-','').split('.');
  const micro=BigInt(whole)*1000000n+BigInt(fraction.padEnd(6,'0'));
  return input.startsWith('-') ? -micro : micro;
}

function units(micro) {
  const abs=micro<0n ? -micro : micro;
  return (micro<0n?'-':'')+abs/1000000n+'.'+String(abs%1000000n).padStart(6,'0');
}
const validDate = value=>/^\d{4}-\d{2}-\d{2}$/.test(value || '') ? value : null;

async function itemFor(tx,sku,{create=false,name,unit}={}) {
  const result=await tx.query(`
    SELECT c.id AS catalog_item_id,c.sku,c.name,c.unit,c.status,i.id AS inventory_id
    FROM ${schema}.catalog_items c LEFT JOIN ${schema}.inventory_items i ON c.id=i.catalog_item_id
    WHERE upper(c.sku)=upper($1) OR EXISTS (SELECT 1 FROM ${schema}.sku_aliases a WHERE a.catalog_item_id=c.id
       AND a.namespace='approved' AND upper(a.alias)=upper($1))
    ORDER BY c.id LIMIT 2`,[sku]);
  if (result.rows.length>1) throw new HttpError(409,'The stock SKU has multiple catalogue matches.');
  const row=result.rows[0];
  if (!create || row?.inventory_id) return row || null;
  const inventoryId=row?.catalog_item_id || clean(sku);
  const inserted=await tx.query(`INSERT INTO ${schema}.inventory_items AS current(id,catalog_item_id,sku,name,unit)
    VALUES($1,$2,$3,$4,$5) ON CONFLICT(id) DO UPDATE SET id=excluded.id
    RETURNING id AS inventory_id,sku,name,unit,catalog_item_id`,
  [inventoryId,row?.catalog_item_id || null,row?.sku || clean(sku),nullable(name)||row?.name||clean(sku),nullable(unit)||row?.unit||'Nos']);
  return {...inserted.rows[0],status:row?.status};
}

async function ensureLocation(tx,label) {
  const id='runtime-location:'+digest(label).slice(0,32);
  await tx.query(`INSERT INTO ${schema}.stock_locations(id,source_label) VALUES($1,$2) ON CONFLICT(id) DO NOTHING`,[id,label]);
  return id;
}

async function post(tx,id,lot,kind,value,reference,actor) {
  try {
    await tx.query(`SELECT ${schema}.post_stock_movement($1,$2,$3,$4,clock_timestamp(),$5,$6)`,
      [id,lot,kind,units(value),reference,actor]);
  } catch (error) {
    if (error.code==='P0001') throw new HttpError(409,'The stock lot does not allow this movement or has insufficient stock.');
    throw error;
  }
}

export async function hydrateStock(db,state) {
  const {rows}=await db.query(`
    SELECT l.id,l.item_id,i.sku,i.name,i.unit,l.condition,l.received_on::text,l.expires_on::text,l.unit_cost::text,
      l.lot_code,loc.source_label,COALESCE(q.quantity,0)::text AS quantity
    FROM ${schema}.stock_lots l JOIN ${schema}.inventory_items i ON i.id=l.item_id
    JOIN ${schema}.stock_locations loc ON loc.id=l.location_id
    LEFT JOIN ${schema}.stock_on_hand q ON q.lot_id=l.id
    WHERE q.lot_id IS NOT NULL OR NOT EXISTS (SELECT 1 FROM ${schema}.stock_source_balances b
      WHERE b.observed_lot_id=l.id)
    ORDER BY l.id`);
  const lots = new Map(rows.map(row=>[row.id,row]));
  const known = new Set((state.batches || []).map(b=>b.id));
  const usedIngredients = new Map((state.ingredients || []).map(i=>[skuKey(i.id),i]));
  const batches=(state.batches || []).map(b=>({...b,left:Number(lots.get(b.id)?.quantity || 0)}));
  const ingredients=[...(state.ingredients || [])];
  for (const row of rows) {
    if (known.has(row.id) || Number(row.quantity)<=0) continue;
    let ingredient=usedIngredients.get(skuKey(row.sku));
    if (!ingredient) {
      ingredient={id:row.sku,name:row.name,unit:row.unit,group:'Database',life:365,min:0};
      ingredients.push(ingredient);
      usedIngredients.set(skuKey(row.sku),ingredient);
    }
    batches.push({id:row.id,ingredient:ingredient.id,received:row.received_on || '',expiry:row.expires_on || '9999-12-31',
      receivedQty:Number(row.quantity),left:Number(row.quantity),condition:row.condition || 'New',lot:row.lot_code || '',
      room:row.source_label,shelf:'',unitCost:row.unit_cost===null?null:Number(row.unit_cost)});
  }
  return {...state,batches,ingredients};
}

export async function persistBatchChanges(tx,before,after,options) {
  const old=new Map((before.batches || []).map(batch=>[batch.id,batch]));
  const known=new Map((after.ingredients || []).map(item=>[item.id,item]));
  const ids=new Set();
  for (const batch of after.batches || []) {
    const id=clean(batch?.id);
    if (!id || id.length>150 || ids.has(id) || !known.has(batch.ingredient)) throw new HttpError(400,'Invalid or duplicate stock batch.');
    ids.add(id);
    const previous=old.get(id);
    const quantity=amount(batch.left ?? 0);
    const delta=quantity-amount(previous?.left ?? 0);
    if (quantity<0n || quantity>amount(batch.receivedQty ?? batch.left ?? 0)) throw new HttpError(400,'Invalid remaining stock batch quantity.');
    if (previous && previous.ingredient!==batch.ingredient) throw new HttpError(409,'An existing lot cannot be assigned another SKU.');
    const relocated=previous && location(previous)!==location(batch);
    if (previous && delta===0n && !relocated) continue;
    const ingredient=known.get(batch.ingredient);
    const existing=await tx.query(`SELECT id FROM ${schema}.stock_lots WHERE id=$1 FOR UPDATE`,[id]);
    if (!existing.rowCount) {
      const item=await itemFor(tx,batch.ingredient,{create:true,name:ingredient.name,unit:ingredient.unit});
      const locationId=await ensureLocation(tx,location(batch));
      await tx.query(`INSERT INTO ${schema}.stock_lots(id,item_id,location_id,lot_code,condition,received_on,expires_on,unit_cost)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8)`,[id,item.inventory_id,locationId,nullable(batch.lot),nullable(batch.condition),
          validDate(batch.received),validDate(batch.expiry),batch.unitCost ?? null]);
    }
    if (relocated && existing.rowCount) {
      const locationId=await ensureLocation(tx,location(batch));
      await tx.query(`UPDATE ${schema}.stock_lots SET location_id=$2 WHERE id=$1`,[id,locationId]);
    }
    if (!delta) continue;
    const kind = delta>0n ? (previous?'return':'receipt') : (options.action==='readyDispatch'?'dispatch':'adjustment');
    await post(tx,'production:'+digest([options.revision,id]).slice(0,48),id,kind,delta,options.reference,options.actor);
  }
  for (const [id,row] of old) if (!ids.has(id) && amount(row.left)>0n) {
    throw new HttpError(409,'Move remaining stock before removing its production lot.');
  }
}

export async function legacyMovement(tx,input) {
  const id=clean(input.id);
  if (id.length<6 || id.length>120) throw new HttpError(400,'Invalid transaction ID.');
  await tx.query(`SELECT domain FROM ${schema}.api_registers WHERE domain='production' FOR UPDATE`);
  const reference=clean(input.reference).slice(0,250);
  const entries=[];
  const seen=new Set();
  for (const line of input.items) {
    const sku=clean(line?.sku);
    const quantity=Number(line?.quantity);
    if (!sku || !Number.isSafeInteger(quantity) || quantity<1 || quantity>1000000) throw new HttpError(400,'Invalid SKU or quantity.');
    const item=await itemFor(tx,sku);
    if (!item || clean(item.status).toLowerCase()==='archived') throw new HttpError(400,'SKU is not active in the catalogue.');
    if (seen.has(item.catalog_item_id)) throw new HttpError(400,'The same SKU occurs more than once in this movement.');
    seen.add(item.catalog_item_id);
    entries.push({sku,quantity,item,name:nullable(line.name),unit:nullable(line.unit),location:nullable(line.location)});
  }
  const fingerprint=entries.map(({sku,quantity,item,unit,location})=>({sku:item.catalog_item_id,quantity,unit,location})).sort((a,b)=>a.sku.localeCompare(b.sku));
  const response=await once(tx,'stock-movement',id,{type:input.type,reference,items:fingerprint},async()=>{
    const balances=[];
    for (const [ordinal,line] of entries.entries()) {
      const item=line.item.inventory_id ? line.item : await itemFor(tx,line.sku,{create:true,name:line.name,unit:line.unit});
      await tx.query(`SELECT id FROM ${schema}.inventory_items WHERE id=$1 FOR UPDATE`,[item.inventory_id]);
      let left=BigInt(line.quantity)*1000000n;
      const result=await tx.query(`SELECT l.id,q.quantity::text FROM ${schema}.stock_lots l
        JOIN ${schema}.stock_on_hand q ON q.lot_id=l.id
        WHERE l.item_id=$1 AND q.quantity>0 AND lower(coalesce(l.condition,''))<>'damaged'
        ORDER BY l.expires_on NULLS LAST,l.received_on NULLS LAST,l.id`,[item.inventory_id]);
      if (input.type==='IN') {
        const lot='legacy-receipt:'+digest([id,item.inventory_id]).slice(0,40);
        const loc=await ensureLocation(tx,line.location || '(unspecified)');
        await tx.query(`INSERT INTO ${schema}.stock_lots(id,item_id,location_id,received_on,condition) VALUES($1,$2,$3,(now() AT TIME ZONE 'Asia/Kolkata')::date,'New')`,
          [lot,item.inventory_id,loc]);
        await post(tx,'legacy:'+digest([id,ordinal]).slice(0,48),lot,'receipt',left,reference,input.email);
      } else {
        for (const lot of result.rows) {
          if (left===0n) break;
          const available=amount(lot.quantity);
          const used=left<available?left:available;
          await post(tx,'legacy:'+digest([id,ordinal,lot.id]).slice(0,48),lot.id,'issue',-used,reference,input.email);
          left-=used;
        }
        if (left>0n) throw new HttpError(400,'Insufficient stock for '+line.sku+'.');
      }
      const balance=await tx.query(`SELECT COALESCE(sum(quantity),0)::text AS balance FROM ${schema}.stock_on_hand WHERE item_id=$1`,[item.inventory_id]);
      balances.push({sku:line.sku,balance:Number(balance.rows[0].balance)});
    }
    return {ok:true,id,type:input.type,items:balances};
  });
  return response.replayed ? {ok:true,duplicate:true,id} : response.value;
}

export async function catalogRead(db,canReadStock,{limit,cursor}={}) {
  const paged=limit!==undefined || cursor!==undefined;
  let after=['',''];
  if (cursor!==undefined) {
    try {
      if (typeof cursor!=='string' || cursor.length>400) throw Error('Invalid cursor');
      after=JSON.parse(Buffer.from(cursor,'base64url').toString('utf8'));
      if (!Array.isArray(after) || after.length!==2 || !['Products','Housing','LED','Driver'].includes(after[0])
        || typeof after[1]!=='string' || after[1].length>160) throw Error('Invalid cursor');
    } catch { throw new HttpError(400,'Invalid catalogue cursor.'); }
  }
  const size=limit ?? 100;
  if (paged && (!Number.isSafeInteger(size) || size<1 || size>250)) throw new HttpError(400,'Catalogue page size must be 1 to 250.');
  const [catalog,stock]=await Promise.all([
    paged ? db.query(`SELECT category,sku,fields FROM ${schema}.api_catalog_source
      WHERE (category,sku)>($1,$2) ORDER BY category,sku LIMIT $3`,[...after,size+1]) :
      db.query(`SELECT category,sku,fields FROM ${schema}.api_catalog_source ORDER BY category,sku`),
    canReadStock ? db.query(`SELECT i.sku AS "SKU",i.name AS "Product Name",i.unit AS "Unit",COALESCE(SUM(q.quantity),0)::text AS "Quantity"
      FROM ${schema}.inventory_items i JOIN ${schema}.stock_on_hand q ON q.item_id=i.id
      GROUP BY i.id ORDER BY i.sku`) : {rows:[]},
  ]);
  const records=paged ? catalog.rows.slice(0,size) : catalog.rows;
  const last=records.at(-1);
  const nextCursor=paged && catalog.rows.length>size ? Buffer.from(JSON.stringify([last.category,last.sku])).toString('base64url') : null;
  const grouped=Object.groupBy(records,row=>row.category);
  return {stock:stock.rows,products:(grouped.Products || []).map(r=>r.fields),
    catalogs:Object.fromEntries(['Housing','LED','Driver'].map(key=>[key,(grouped[key] || []).map(r=>r.fields)])),
    ...(paged?{nextCursor}:{})};
}

export async function saveProduct(tx,{category,number,fields,status}) {
  const sku=category==='Housing'?'D.'+number:category==='LED'?'D0.'+number+'.0':'D0.0.'+number;
  const name=clean(category==='Driver'?fields.code:fields.name);
  const image=clean(fields.img);
  const row={SKU:sku,'Product Name':name,'Image URL':image,Status:status};
  const {rows:[item]}=await tx.query(`INSERT INTO ${schema}.catalog_items (id,sku,name,category,status,source_image_url)
    VALUES($1,$1,$2,$3,$4,$5)
    ON CONFLICT(sku) DO UPDATE SET name=excluded.name,category=excluded.category,status=excluded.status,source_image_url=excluded.source_image_url
    RETURNING id`,[sku,name,category,status,image || null]);
  const table={Housing:'housings',LED:'led_modules',Driver:'drivers'}[category];
  await tx.query(`INSERT INTO ${schema}.${table}(id,catalog_item_id,serial,specs)
    VALUES($1,$2,$1,$3::jsonb) ON CONFLICT(id) DO UPDATE SET specs=excluded.specs
    WHERE ${table}.catalog_item_id=excluded.catalog_item_id RETURNING id`,[String(number),item.id,JSON.stringify(fields)])
    .then(result=>{if(!result.rowCount) throw new HttpError(409,'Catalogue serial already belongs to another SKU.');});
  for (const [tab,data] of [['Products',{...row,Category:category,...(category==='Housing'?{Housing:number}:{})}],
    [category,{...row,Number:number,'Details JSON':JSON.stringify(fields)}]]) {
    await tx.query(`INSERT INTO ${schema}.api_catalog_source AS current(category,sku,fields) VALUES($1,$2,$3::jsonb)
      ON CONFLICT(category,sku) DO UPDATE SET fields=current.fields||excluded.fields`,[tab,sku,JSON.stringify(data)]);
  }
  return {ok:true,sku,category,number,status};
}
