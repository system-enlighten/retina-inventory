import { digest,HttpError,same,schema } from './database.js';
import { bomDemand,verifyConfiguration } from './production-validation.js';

const text = value=>String(value ?? '').trim();
const nullable = value=>text(value)||null;

export async function projectMenuChanges(tx,before,after) {
  const prior=new Map((before || []).map(row=>[row.id,row]));
  const seen=new Set();
  for (const item of after || []) {
    const id=text(item.id);
    if (!id || seen.has(id)) throw new HttpError(400,'Missing or duplicate product definition ID.');
    seen.add(id);
    const old=prior.get(id);
    if (same(old,item)) continue;
    const code=text(item.code || item.id);
    const name=text(item.name || code);
    let config=null;
    const cfg=item.configuration;
    if (cfg && !same(old?.configuration,cfg) && !verifyConfiguration(cfg)) throw new HttpError(409,'Product configuration is incompatible.');
    if (cfg || item.recipe || item.sourceBOM) bomDemand([{...item,count:1}]);
    const lookup=await tx.query(`SELECT id FROM ${schema}.catalog_items WHERE upper(sku)=upper($1) LIMIT 2`,[code]);
    if (lookup.rows.length>1) throw new HttpError(409,'Product code matches multiple catalogue items.');
    let catalog=lookup.rows[0]?.id;
    if (!catalog) {
      catalog=code;
      await tx.query(`INSERT INTO ${schema}.catalog_items(id,sku,name,category,unit,status,display_price,source_image_url)
        VALUES($1,$1,$2,$3,$4,'Active',$5,$6)`,[catalog,name,nullable(item.group),nullable(item.unit),item.price ?? null,nullable(item.image)]);
    }
    if (cfg) {
      const h=text(cfg.housing).replace(/^Housing-/,'');
      const variant=await tx.query(`SELECT id FROM ${schema}.housing_variants WHERE housing_id=$1 AND sequence=$2`,[h,String(cfg.variant ?? '')]);
      if (cfg.variant && variant.rows.length!==1) throw new HttpError(409,'The configured housing variant is not uniquely mapped in PostgreSQL.');
      await tx.query(`INSERT INTO ${schema}.configurations(id,item_id,product_code,housing_id,variant_id,led_id,driver_id,length_mm)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT(id) DO UPDATE SET product_code=excluded.product_code,item_id=excluded.item_id,
        housing_id=excluded.housing_id,variant_id=excluded.variant_id,led_id=excluded.led_id,driver_id=excluded.driver_id,length_mm=excluded.length_mm`,
      [id,catalog,text(cfg.code || code),h,variant.rows[0]?.id || null,nullable(cfg.led),nullable(cfg.driver),item.linearLengthMm || null]);
      config=id;
    }
    const tree=item.sourceBOM?.length ? item.sourceBOM : Object.entries(item.recipe || {}).map(([sku,count])=>[sku,sku,count,null,[]]);
    if (!tree.length) continue;
    const revision=text(item.bomRevision ?? 'legacy');
    const changed=!same(old?.recipe,item.recipe)||!same(old?.sourceBOM,item.sourceBOM);
    if (old && changed && revision===text(old.bomRevision ?? 'legacy')) {
      throw new HttpError(409,'A changed BOM needs a new revision.');
    }
    await tx.query(`INSERT INTO ${schema}.boms(id,catalog_item_id,configuration_id,name)
      VALUES($1,$2,$3,$4) ON CONFLICT(id) DO UPDATE SET catalog_item_id=excluded.catalog_item_id,
      configuration_id=excluded.configuration_id,name=excluded.name`,[id,catalog,config,name]);
    const revisionId=JSON.stringify([id,revision]);
    const inserted=await tx.query(`INSERT INTO ${schema}.bom_revisions(id,bom_id,revision,created_at)
      VALUES($1,$2,$3,now()) ON CONFLICT(id) DO NOTHING RETURNING id`,[revisionId,id,revision]);
    if (!inserted.rowCount) {
      if (old && changed) throw new HttpError(409,'A BOM revision with that ID already exists.');
      continue;
    }
    async function descend(nodes,parent=null) {
      for (const [index,[sku,label,quantity,unit,children]] of nodes.entries()) {
        const node='runtime-bom-node:'+digest([revisionId,parent,index]).slice(0,40);
        const lookup=sku?await tx.query(`SELECT id FROM ${schema}.catalog_items WHERE upper(sku)=upper($1) LIMIT 2`,[sku]):{rows:[]};
        if (lookup.rows.length>1) throw new HttpError(409,'A BOM component matches ambiguous SKUs.');
        await tx.query(`INSERT INTO ${schema}.bom_nodes(id,revision_id,parent_id,item_id,raw_sku,name,quantity,unit,sort_order,kind)
          VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,[node,revisionId,parent,lookup.rows[0]?.id || null,nullable(sku),nullable(label),
          quantity ?? 1,nullable(unit),index,children?.length?'assembly':'component']);
        if (children?.length) await descend(children,node);
      }
    }
    await descend(tree);
  }
}
