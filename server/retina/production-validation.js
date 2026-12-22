import housingData from '../housing-config-data.js';
import housingDatabase from '../housing-database.js';
import { HttpError,same } from './database.js';

const normalized = v=>String(v ?? '').trim().toUpperCase();
const locations = new Map(housingDatabase.rows.map(row=>[String(row[0]),row[14]]));
const scale = 1000000;

function scaled(value) {
  const amount=Number(value);
  const micro=Math.round(amount*scale);
  if (!Number.isSafeInteger(micro) || Math.abs(micro/scale-amount)>1e-8) throw new HttpError(400,'Invalid movement quantity.');
  return micro;
}
function add(map,key,quantity) { map.set(key,(map.get(key) || 0)+quantity); }
function equalAmounts(left,right) {
  return [...new Set([...left.keys(),...right.keys()])].every(id=>(left.get(id)||0)===(right.get(id)||0));
}

function range(raw,unit) {
  const value=String(raw ?? '').trim().toUpperCase().replace(/[–—]/g,'-').replace(/\s+/g,'');
  const match=value.match(/^(\d+(?:\.\d+)?)(MA|A|V|W)?(?:-(\d+(?:\.\d+)?)(MA|A|V|W)?)?$/);
  if (!match) return null;
  const [,first,firstUnit,last,lastUnit]=match;
  const fromUnit=firstUnit || lastUnit || unit, toUnit=lastUnit || fromUnit;
  const convert=(amount,from)=>from===unit?Number(amount):unit==='MA'&&from==='A'?Number(amount)*1000:NaN;
  const min=convert(first,fromUnit),max=convert(last || first,toUnit);
  return min>0 && max>=min ? {min,max,ranged:last!==undefined} : null;
}
export function verifyConfiguration(configuration,source=housingData,heatLimits=locations) {
  const serial=String(configuration.housing || '').replace(/^Housing-/,'');
  const h=source.housings[serial];
  if (!h || Boolean(h.finished)!==Boolean(configuration.finished)) return false;
  const v=String(configuration.variant ?? '');
  const ledId=String(configuration.led || '');
  const driverId=String(configuration.driver || '');
  const combination=h.options?.some(row=>row[0]===configuration.code && String(row[1] ?? '')===v &&
    String(row[2] || '')===ledId && String(row[3] || '')===driverId);
  if (!combination || (v && !h.variants?.[v])) return false;
  if (h.finished) return !ledId && !driverId;
  const leds=source.led[ledId],drivers=source.drivers[driverId];
  if (leds?.length!==1 || drivers?.length!==1) return false;
  const spec=leds[0], driver=drivers[0];
  const limit=range(String(heatLimits.get(serial) || '').replace(/^(?:UP\s*TO|MAX(?:IMUM)?\.?)\s*/i,''),'W');
  const mode=(/^\d+$/.test(ledId)&&Number(ledId)>0&&Number(ledId)<=100) || /\b(?:strip|linear flex)\b/i.test(spec[0]) ? 'CV' : 'CC';
  const voltage=range(spec[4],'V'),current=range(spec[3],'MA'),power=range(spec[2],'W');
  const outVoltage=range(driver[2],'V'),outCurrent=range(driver[3],'MA'),outPower=range(driver[4],'W');
  if (!voltage || (spec[3]?.trim()&&!current) || (mode==='CC'&&(!current||current.ranged)) ||
    (mode==='CV'&&(voltage.ranged||(!power&&!current))) || !limit || limit.ranged || !outPower || !outVoltage
    || normalized(driver[1])!==mode || outPower.max>=limit.max) return false;
  const minCurrent=current?.min ?? power.min/voltage.max*1000;
  const maxCurrent=current?.max ?? power.max/voltage.min*1000;
  const minPower=Math.min(power?.min ?? Infinity,voltage.min*minCurrent/1000);
  const maxPower=Math.max(power?.max ?? 0,voltage.max*maxCurrent/1000);
  if (maxPower>outPower.max+1e-8 || (outPower.ranged&&minPower<outPower.min-1e-8)) return false;
  if (mode==='CC') return Boolean(outCurrent && minCurrent>=outCurrent.min && maxCurrent<=outCurrent.max &&
    voltage.min>=outVoltage.min && voltage.max<=outVoltage.max);
  return !outVoltage.ranged && voltage.min===outVoltage.min && (!driver[3]?.trim() || Boolean(outCurrent)) &&
    maxCurrent<=(outCurrent?.max ?? outPower.max/voltage.min*1000)+1e-8;
}

export function bomDemand(lines,{nested=false}={}) {
  const demand=new Map();
  for (const line of lines || []) {
    const copies=Number(line.count);
    if (!Number.isSafeInteger(copies) || copies<1 || copies>1000000) throw new HttpError(400,'Invalid production line quantity.');
    const recipe=Object.entries(line.recipe || {});
    const listed=new Set(recipe.map(([sku])=>normalized(sku)));
    for (const [sku,value] of recipe) {
      const quantity=scaled(Number(value)*copies);
      if (!sku || quantity<=0) throw new HttpError(400,'Invalid BOM component quantity.');
      add(demand,normalized(sku),quantity);
    }
    let nodes=0;
    const walk=(tree,multiplier,depth=1)=>{
      if (depth>40 || !Array.isArray(tree)) throw new HttpError(400,'Invalid multi-level BOM.');
      for (const node of tree) {
        if (!Array.isArray(node) || ++nodes>5000) throw new HttpError(400,'Invalid multi-level BOM node.');
        const [sku,,count,,children]=node;
        const quantity=Number(count ?? 1);
        if (!Number.isFinite(quantity) || quantity<=0) throw new HttpError(400,'Invalid multi-level BOM quantity.');
        if (children?.length) walk(children,multiplier*quantity,depth+1);
        else if (sku && !listed.has(normalized(sku)) && nested) add(demand,normalized(sku),scaled(multiplier*quantity*copies));
      }
    };
    if (line.sourceBOM?.length) walk(line.sourceBOM,1);
  }
  return demand;
}

function verifyBatches(before,after) {
  const previous=new Map((before.batches || []).map(row=>[row.id,row]));
  const bySku=new Map(), byLot=new Map();
  for (const lot of after.batches || []) {
    const available=scaled(lot.left ?? 0);
    const old=scaled(previous.get(lot.id)?.left ?? 0);
    if (available!==old) {
      add(bySku,normalized(lot.ingredient),available-old);
      add(byLot,lot.id,available-old);
    }
    previous.delete(lot.id);
  }
  for (const lot of previous.values()) if (scaled(lot.left)>0) throw new HttpError(409,'Remove remaining stock through a stock movement first.');
  const oldActivity=before.activity || [];
  const newActivity=after.activity || [];
  if (newActivity.length<oldActivity.length || oldActivity.some((r,i)=>!same(r,newActivity[i]))) {
    throw new HttpError(409,'Previously recorded movements are immutable.');
  }
  const audited=new Map();
  for (const record of newActivity.slice(oldActivity.length)) {
    const sku=normalized(record.sku || String(record.name || '').match(/\(([^()]*)\)\s*$/)?.[1]);
    if (!sku) throw new HttpError(400,'A new stock movement must identify its SKU.');
    add(audited,sku,scaled(record.qty));
  }
  if (!equalAmounts(bySku,audited)) throw new HttpError(409,'Stock balance changes do not match the submitted movement history.');
  return byLot;
}

function verifyAllocation(before,demand,changes,message) {
  const calculated=new Map();
  const remaining=new Map(demand);
  const ordered=[...(before.batches || [])].sort((a,b)=>String(a.expiry ?? '').localeCompare(String(b.expiry ?? '')) ||
    String(a.received||'').localeCompare(String(b.received||'')) || a.id.localeCompare(b.id));
  for (const lot of ordered) {
    const sku=normalized(lot.ingredient);
    const need=remaining.get(sku)||0;
    if (!need || normalized(lot.condition)==='DAMAGED') continue;
    const use=Math.min(need,scaled(lot.left));
    if (use>0) {
      calculated.set(lot.id,-use);
      remaining.set(sku,need-use);
    }
  }
  if ([...remaining.values()].some(Boolean)||!equalAmounts(calculated,changes)) {
    throw new HttpError(409,message);
  }
}

function verifyDirect(before,after,changes) {
  const prior=new Set((before.sales || []).map(row=>row.id));
  const dispatches=(after.sales || []).filter(row=>!prior.has(row.id));
  if (!dispatches.length) return;
  const demand=new Map();
  for (const dispatch of dispatches) {
    const project=(before.tables || []).find(row=>row.id===dispatch.projectId);
    const cleared=(after.tables || []).find(row=>row.id===dispatch.projectId);
    if (!project?.directLines?.length || cleared?.directLines?.length || !same(project.directLines,dispatch.lines)) {
      throw new HttpError(409,'Direct dispatch must consume the staged lines for its project.');
    }
    for (const line of dispatch.lines) add(demand,normalized(line.code),scaled(line.count));
  }
  verifyAllocation(before,demand,changes,'Direct dispatch stock must match the available FEFO allocation.');
}

function verifyWarehouseIssues(before,after,changes) {
  const previous=before.warehouseIssues || [];
  const existing=new Map(previous.map(issue=>[issue.id,issue]));
  const refs=new Set(previous.map(issue=>issue.ref));
  const demand=new Map();
  let added=0;
  for (const issue of after.warehouseIssues || []) {
    if (existing.has(issue.id)) {
      if (!same(existing.get(issue.id),issue)) throw new HttpError(409,'An issued material challan cannot be changed.');
      existing.delete(issue.id);
      continue;
    }
    const bench=(before.tables || []).find(row=>row.id===issue.benchId);
    if (!issue.id || !issue.ref || refs.has(issue.ref) || !bench?.lines?.length || bench.materialIssue ||
      (bench.productionSheetId || null)!==(issue.sheetId || null)) {
      throw new HttpError(409,'The material challan must match an unissued job at its workbench.');
    }
    const sheet=(before.productionSheets || []).find(row=>row.id===bench.productionSheetId);
    const required=bomDemand(bench.lines,{nested:sheet?.jobType==='Mock-up'});
    const submitted=new Map();
    for (const line of issue.stock || []) {
      const quantity=scaled(line.qty);
      if (!line.sku || quantity<=0) throw new HttpError(400,'Invalid material issue line.');
      add(submitted,normalized(line.sku),quantity);
    }
    if (!equalAmounts(required,submitted)) throw new HttpError(409,'Material quantities must match the workbench recipe.');
    for (const [sku,quantity] of required) add(demand,sku,quantity);
    refs.add(issue.ref);
    added++;
  }
  if (existing.size) throw new HttpError(409,'An issued material challan cannot be removed.');
  if (added) verifyAllocation(before,demand,changes,'Warehouse issue stock must match the available FEFO allocation.');
}

export function verifyProductionSnapshot(before,after) {
  const changes=verifyBatches(before,after);
  verifyDirect(before,after,changes);
  verifyWarehouseIssues(before,after,changes);
  const previousMenu=new Map((before.menu || []).map(row=>[row.id,row]));
  for (const product of after.menu) {
    const saved=previousMenu.get(product.id);
    if (same(saved,product)) continue;
    if (product.configuration && !same(saved?.configuration,product.configuration) && !verifyConfiguration(product.configuration)) {
      throw new HttpError(409,'Housing, variant, LED, driver and ordering code must match the verified product configuration.');
    }
    bomDemand([{...product,count:1}]);
  }
  const assignments=(after.tables || []).filter(table=>table.productionSheetId && /bench/i.test(table.kind || table.name)).map(table=>table.productionSheetId);
  if (new Set(assignments).size!==assignments.length) throw new HttpError(409,'A production sheet is already assigned to a workbench.');
  const previousMockups=new Map((before.productionSheets || []).filter(row=>row.jobType==='Mock-up').map(row=>[row.id,row]));
  for (const sheet of (after.productionSheets || []).filter(row=>row.jobType==='Mock-up')) {
    const previous=previousMockups.get(sheet.id);
    if (!previous || ['jobType','projectId','ref','lines','requirement','mockupPaymentCents','createdAt'].some(key=>!same(previous[key],sheet[key])))
      throw new HttpError(409,'Use the dedicated mock-up request action for request details.');
    if (sheet.status==='Assigned' && !sheet.warehouseReviewedAt)
      throw new HttpError(409,'Complete the Warehouse review before assigning a mock-up.');
    previousMockups.delete(sheet.id);
  }
  if (previousMockups.size) throw new HttpError(409,'Mock-up requests cannot be removed by a production save.');
  const oldReady=new Map((before.readyDispatches || []).filter(row=>row.jobType==='Mock-up').map(row=>[row.id,row]));
  for (const row of (after.readyDispatches || []).filter(row=>row.jobType==='Mock-up')) {
    const previous=oldReady.get(row.id);
    if (!previous || !same(previous.mockupPayment,row.mockupPayment) || !same(previous.mockupPaymentCents,row.mockupPaymentCents) ||
        !same(previous.productionSheetId,row.productionSheetId))
      throw new HttpError(409,'Use the dedicated finished-goods or payment action.');
    oldReady.delete(row.id);
  }
  if (oldReady.size) throw new HttpError(409,'Use the dedicated dispatch action for a finished mock-up.');
  const oldHandovers=new Set((before.warehouseFgInbox || []).map(row=>row.id));
  for (const handover of (after.warehouseFgInbox || []).filter(row=>!oldHandovers.has(row.id))) {
    if (handover.jobType==='Mock-up') {
      const request=(before.productionSheets || []).find(row=>row.id===handover.productionSheetId);
      if (request?.jobType==='Mock-up' && (!request.warehouseReviewedAt ||
          handover.mockupPaymentCents!==request.mockupPaymentCents || !handover.lines?.length))
        throw new HttpError(409,'Mock-up handover must match the reviewed production request.');
      continue;
    }
    const sheet=after.productionSheets?.find(row=>row.id===handover.productionSheetId);
    const estimate=before.estimates?.find(row=>row.id===sheet?.estimateId);
    const version=estimate?.versions?.find(row=>row.revision===sheet?.estimateRevision);
    if (!estimate?.payment || !version?.gstMode || !handover.lines?.length || handover.lines.some(line=>{
      return !version.items.some(item=>item.sku===line.code && item.cents===Math.round(Number(line.price)*100) && (!line.hsn || line.hsn===item.hsn));
    })) throw new HttpError(409,'Finished goods must match an issued estimate with a recorded advance.');
  }
}
