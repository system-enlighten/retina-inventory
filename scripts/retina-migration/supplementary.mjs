import { clean, date, decimal, generatedId, instant, integer, key, list, text } from './common.mjs';
import { lookupItem } from './catalog-stock.mjs';
import { register, relation } from './operations.mjs';

const rowId = (v,ns,s) => text(v.id) || generatedId(ns,s);
const at = value => value && text(value).includes('T') ? instant(value) : null;
const i = value => value === '' || value == null ? null : integer(value);
const memberEmployee = (ctx,email) => ctx.has('employees',text(email).toLowerCase()) ? text(email).toLowerCase() : null;
const use = (ctx,table,id) => ctx.has(table,id) ? id : null;

export function supplementary(ctx) {
  const add = (table,row,s,area) => ctx.entity(table,row,s,area);
  const reg = (store,source,group,fn) => register(ctx,store,source,group,source,fn);
  const attachmentLink = (v,field,id,s,area) => {
    const attachment = ctx.attachment(v,s);
    if (attachment) add('attachment_links',{
      id:rowId(v,'attachment-link',key(field,id,s)),attachment_id:attachment,[field]:id,
      customer_visible:v.customerVisible === true,label:clean(v.title || v.caption || v.name || v.category),
    },s,area);
  };
  reg(ctx.production,'catalog','productFamilies',(v,s)=>{
    const family = add('product_families',{id:text(v.id),name:text(v.name || v.family || v.id),brand:clean(v.brand)},s,'catalog');
    if (!family) return;
    list(v.models).forEach((model,index)=>{
      const id = add('product_models',{id:rowId(model,'family-model',key(family,index)),family_id:family,
        name:text(model.name || model.model || model.id),model_code:clean(model.code || model.model)},s,'catalog');
      list(model.variants).forEach((variant,j)=>add('model_variants',{id:rowId(variant,'model-variant',key(id,j)),
        model_id:id,sku:clean(variant.sku),attributes:variant},s,'catalog'));
    });
  });
  const linkFitting = (v,s) => add('fitting_links',{id:rowId(v,'fitting-link',s),item_id:lookupItem(ctx,v.code || v.sku || v.productId),
    external_fitting_id:clean(v.fittingId || v.technicalId),reference_key:clean(v.referenceKey || v.productId)},s,'catalog');
  reg(ctx.production,'catalog','fittingLinks',linkFitting);
  if (ctx.production.fittingLinks && !Array.isArray(ctx.production.fittingLinks)) {
    for (const [k,v] of Object.entries(ctx.production.fittingLinks)) {
      for (const [ordinal,link] of (Array.isArray(v) ? v : [v]).entries()) {
        linkFitting(typeof link === 'string' ? {fittingId:k,productId:link} : {...link,fittingId:link?.fittingId || k},key(k,ordinal));
      }
    }
  }
  reg(ctx.production,'catalog','productIntakes',(v,s)=>{
    const intake = add('product_intakes',{id:text(v.id),item_id:lookupItem(ctx,v.code),code:clean(v.code),
      name:text(v.name || v.code || v.id),stage:clean(v.stage),description:clean(v.description),
      published_at:at(v.publishedAt),specifications:v.specifications || null},s,'catalog');
    if (intake) list(v.documents).forEach((d,index)=>attachmentLink(d,'product_intake_id',intake,key(s,index),'catalog'));
  });
  for (const group of ['teamTasks','tasks']) reg(ctx.production,'manufacturing',group,(v,s)=>{
    add('department_tasks',{id:rowId(v,'department-task',s),department_id:'manufacturing',employee_id:memberEmployee(ctx,v.email),
      title:text(v.title || v.name),status:clean(v.status),start_on:date(v.startDate),due_on:date(v.dueDate)},s,'manufacturing');
  });
  reg(ctx.rd,'rd','members',(v,s)=>add('rd_members',{id:text(v.id),member_id:text(v.memberId),employee_id:memberEmployee(ctx,v.email),
    role:clean(v.role),status:v.active === false ? 'Inactive' : 'Active',password_salt:clean(v.salt),password_hash:clean(v.hash)},s,'rd'));
  reg(ctx.rd,'rd','teams',(v,s)=>add('rd_teams',{id:text(v.id),name:text(v.name)},s,'rd'));
  reg(ctx.rd,'rd','teams',(v,s)=>{
    for (const member of new Set(list(v.memberIds))) {
      if (relation(ctx,'rd_members',member,s,'rd')) add('rd_team_members',{id:key(v.id,member),team_id:v.id,member_id:member},s,'rd');
    }
  });
  reg(ctx.rd,'rd','members',(v,s)=>{
    for (const team of new Set(list(v.teamIds))) {
      if (relation(ctx,'rd_teams',team,s,'rd')) add('rd_team_members',{id:key(team,v.id),team_id:team,member_id:v.id},s,'rd');
    }
  });
  reg(ctx.rd,'rd','projects',(v,s)=>{
    const project = add('rd_projects',{id:text(v.id),name:text(v.name || v.title || v.id),
      team_id:relation(ctx,'rd_teams',v.teamId || v.teamIds?.[0],s,'rd'),status:clean(v.status)},s,'rd');
    if (!project) return;
    for (const team of new Set(list(v.teamIds))) {
      if (relation(ctx,'rd_teams',team,s,'rd')) add('rd_project_teams',{id:key(project,team),project_id:project,team_id:team},s,'rd');
    }
    for (const member of new Set(list(v.memberIds))) {
      if (relation(ctx,'rd_members',member,s,'rd')) add('rd_project_grants',{id:key(project,member),project_id:project,member_id:member},s,'rd');
    }
    list(v.tasks).forEach((task,j)=>add('rd_project_tasks',{id:rowId(task,'rd-task',key(project,j)),project_id:project,
      member_id:relation(ctx,'rd_members',task.assigneeMemberId,s,'rd'),title:text(task.title),status:clean(task.status),due_on:date(task.dueDate)},s,'rd'));
    list(v.bomItems).forEach((line,j)=>add('rd_project_bom_items',{id:rowId(line,'rd-bom',key(project,j)),project_id:project,
      item_id:lookupItem(ctx,line.sku),raw_sku:clean(line.sku),description:clean(line.description),quantity:decimal(line.qty),
      unit:clean(line.unit),stage:clean(line.stage)},s,'rd'));
  });
  reg(ctx.crm,'crm','accounts',(v,s)=>add('crm_accounts',{id:text(v.id),name:text(v.name),kind:clean(v.kind),assigned_to:clean(v.owner)},s,'crm'));
  reg(ctx.crm,'crm','leads',(v,s)=>{
    const lead = add('crm_leads',{id:text(v.id),account_id:relation(ctx,'crm_accounts',v.accountId,s,'crm'),
      project_id:use(ctx,'projects',v.projectId),name:text(v.name),stage:clean(v.stage),created_at:at(v.createdAt),
      latitude:decimal(v.latitude,12),longitude:decimal(v.longitude,12),area:clean(v.area)},s,'crm');
    if (!lead) return;
    list(v.history).forEach((e,j)=>add('crm_lead_events',{id:rowId(e,'crm-event',key(lead,j)),lead_id:lead,
      event_kind:clean(e.type || e.kind),event_at:at(e.at),outcome:clean(e.outcome),note:clean(e.note),actor:clean(e.by)},s,'crm'));
    list(v.selection).forEach((o,j)=>add('crm_lead_selections',{id:rowId(o,'crm-selection',key(lead,j)),lead_id:lead,
      item_id:lookupItem(ctx,o.sku),sku:clean(o.sku),quantity:decimal(o.count),selection_options:{...o.options,cents:o.cents}},s,'crm'));
  });
  reg(ctx.crm,'crm','tariffs',(v,s)=>add('crm_tariffs',{id:rowId(v,'crm-tariff',v.key || s),category:clean(v.options?.category),
    effect:clean(v.options?.effect),amount_minor:i(v.cents)},s,'crm'));
  reg(ctx.service,'service','projects',(v,s)=>{
    const project = add('service_projects',{id:text(v.id),project_id:relation(ctx,'projects',v.sourceId,s,'service'),
      customer:clean(v.customer),title:text(v.name || v.title),stage:clean(v.stage)},s,'service');
    if (!project) return;
    list(v.supplies).forEach((supply,j)=>add('service_assets',{id:rowId(supply,'service-asset',key(project,j)),service_project_id:project,
      item_id:lookupItem(ctx,supply.code),raw_sku:clean(supply.code),serial:clean(supply.serial),supplied_on:date(supply.purchaseDate),
      warranty_to:date(supply.warrantyExpiry),quantity:decimal(supply.quantity)},s,'service'));
    list(v.documents).forEach((d,j)=>attachmentLink(d,'service_project_id',project,key(s,j),'service'));
    list(v.history).forEach((e,j)=>add('service_project_events',{id:rowId(e,'service-project-event',key(project,j)),service_project_id:project,
      kind:clean(e.type || e.kind),event_at:at(e.at),note:clean(e.note),actor:clean(e.by)},s,'service'));
  });
  reg(ctx.service,'service','requests',(v,s)=>{
    const request = add('service_requests',{id:text(v.id),service_project_id:relation(ctx,'service_projects',v.projectId,s,'service'),
      reference:clean(v.ref),item_id:lookupItem(ctx,v.product),product:clean(v.product),status:clean(v.status),warranty:clean(v.warranty),
      failure_mode:clean(v.failureMode),created_at:at(v.createdAt),quoted_minor:i(v.quoteCents ?? v.quote?.cents)},s,'service');
    if (!request) return;
    list(v.history).forEach((e,j)=>add('service_events',{id:rowId(e,'service-event',key(request,j)),request_id:request,
      kind:clean(e.type || e.kind),event_at:at(e.at),note:clean(e.note),actor:clean(e.by),details:e},s,'service'));
    const links = [...list(v.photos),...(v.evidence ? [{url:v.evidence,title:'Evidence'}] : [])];
    links.forEach((d,j)=>attachmentLink(d,'request_id',request,key(s,j),'service'));
  });
  reg(ctx.service,'service','visits',(v,s)=>add('service_visits',{id:text(v.id),
    service_project_id:relation(ctx,'service_projects',v.projectId,s,'service'),
    request_id:relation(ctx,'service_requests',v.requestId,s,'service'),kind:clean(v.kind),
    due_on:date(v.due),status:clean(v.status),completed_at:at(v.completedAt)},s,'service'));
  reg(ctx.service,'service','contracts',(v,s)=>add('service_contracts',{id:text(v.id),
    service_project_id:relation(ctx,'service_projects',v.projectId,s,'service'),reference:clean(v.ref || v.number),
    starts_on:date(v.start || v.startsOn),ends_on:date(v.expiry || v.end || v.endsOn),status:clean(v.status),
    amount_minor:i(v.feeCents ?? v.cents),paid_minor:i(v.paidCents)},s,'service'));
}
