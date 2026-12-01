window.createRetinaService = function({esc,btn,panel,empty,grid,stats,heading,input,modal,request,render,salesData,dialog}) {
  const stages=['Confirmed sales order','Production','Dispatch','Installation','Testing & commissioning','Handover','Warranty & maintenance'];
  const statuses=['Open','Technical assessment','Site visit / inspection','Under service','Awaiting customer confirmation','Closed'];
  const warranties=['Verification pending','Under warranty','Out of warranty'];
  const categories=['Installation guidelines','Wiring diagram','Technical table','Site execution','Commissioning report','Handover','Photograph / video','Other'];
  const tasks={
    'Half-yearly maintenance':'Clean optics, check flicker, drivers, wiring and dimming. Record faults and replacements.',
    'Annual maintenance':'Inspect luminaires and controls, review warranty and scenes, and prepare annual report.',
    'Lighting designer staging':'Review artwork, furniture, aiming, intensity and scenes. Record before/after photographs.'
  };
  let data,revision,pending,error='',tab='Projects',selected='',query='';
  const today=()=>new Date().toLocaleDateString('sv-SE',{timeZone:'Asia/Kolkata'});
  const time=v=>v?new Date(v).toLocaleString('en-IN',{timeZone:'Asia/Kolkata',dateStyle:'medium',timeStyle:'short'}):'—';
  const money=c=>new Intl.NumberFormat('en-IN',{style:'currency',currency:'INR'}).format((c||0)/100);
  const text=(name,label,value='',type='text',attrs="maxlength='500'")=>input(name,label,value??'',type,attrs);
  const notes=(name,label,value='')=>`<label>${esc(label)}<textarea name="${name}" rows="3" maxlength="2000">${esc(value)}</textarea></label>`;
  const select=(name,label,values,value='',optional=false)=>`<label>${esc(label)}<select name="${name}" ${optional?'':'required'}><option value="">Select</option>${values.map(option=>{
    const [key,caption]=Array.isArray(option)?option:[option,option];return `<option value="${esc(key)}" ${key===value?'selected':''}>${esc(caption)}</option>`;
  }).join('')}</select></label>`;
  const formGrid=html=>`<div class="crm-form-grid">${html}</div>`;
  const cell=v=>`<td>${esc(v??'—')}</td>`;
  const row=values=>`<tr>${values.map(cell).join('')}</tr>`;
  const link=(url,label)=>/^https:\/\/[^\s]+$/i.test(url||'')?`<a href="${esc(url)}" target="_blank" rel="noopener noreferrer">${esc(label)}</a>`:'—';
  const project=id=>data.projects.find(p=>p.id===id);
  const projectName=id=>project(id)?.name||'Unknown project';
  const requests=id=>data.requests.filter(r=>!id||r.projectId===id);
  const visits=id=>data.visits.filter(v=>!id||v.projectId===id);
  const contracts=id=>data.contracts.filter(c=>!id||c.projectId===id);
  const open=r=>r.status!=='Closed';
  const receive=r=>{data=r.data;revision=r.revision;error='';};
  async function load(){
    if(pending)return pending;
    pending=request('serviceLoad').then(receive).catch(e=>{error=e.message;}).finally(()=>{pending=null;render();});
    return pending;
  }
  async function save(change){
    try {const result=await request('serviceSave',{revision,change});receive(result);render();return result;}
    catch(e){if(e.status===409)await load();throw e;}
  }
  const change=(type,extra,form)=>save({...Object.fromEntries(form),type,...extra});
  const table=(headers,rows,message)=>rows.length?grid(headers,rows.join('')):empty(message);
  function history(record){
    return `<ul class="crm-history">${(record.history||[]).slice().reverse().map(e=>`<li><strong>${esc(e.type)}</strong><small>${time(e.at)} · ${esc(e.by)}</small>${e.note?`<p>${esc(e.note)}</p>`:''}</li>`).join('')}</ul>`;
  }
  function salesRecords(p){
    const {estimates=[],invoices=[]}=salesData();
    const quotes=estimates.filter(e=>p.sourceId&&e.source?.localProjectId===p.sourceId);
    const ids=new Set(quotes.map(e=>e.id));
    const billed=invoices.filter(i=>i.dispatchId&&ids.has(i.estimateId));
    const supplied=billed.flatMap(i=>i.lines.filter(l=>!l.billingOnly).map(l=>({code:l.code||l.sku,name:l.name,quantity:l.count,invoice:i.id,purchaseDate:(i.issuedAt||i.createdAt||'').slice(0,10),configuration:l.configuration,dispatch:i.dispatchRef})));
    return {quotes,billed,supplied};
  }
  function supplyRows(p){
    return [...salesRecords(p).supplied,...p.supplies];
  }
  function projectList(){
    const {projects=[]}=salesData();
    const available=projects.filter(p=>!data.projects.some(x=>x.sourceId===p.id));
    const q=query.trim().toLowerCase();
    const matches=p=>[p.name,p.customer,p.address].some(v=>String(v||'').toLowerCase().includes(q));
    const rows=data.projects.filter(matches).map(p=>`<tr><td>${btn(p.name,'service-project-open',p.id,'mini')}</td>${cell(p.customer)}${cell(p.address)}${cell(p.stage)}${cell(requests(p.id).filter(open).length)}</tr>`);
    const unlinked=available.filter(matches).map(p=>`<tr>${cell(p.name)}${cell(p.address)}<td>${btn('Open project','service-project-link',p.id,'mini')}</td></tr>`);
    return panel('','Projects',`<form id="service-search" class="row crm-actions">${text('query','Search projects',query,'search')}<button class="btn" type="submit">Search</button></form>`
      +table(['Project','Customer','Address','Stage','Open requests'],rows,'No service projects registered.')+
      (unlinked.length?`<h3>Sales projects</h3>`+table(['Project','Address',''],unlinked,''):'' ));
  }
  function requestTable(items){
    return table(['Request','Project','Product','Issue','Assigned to','Priority','Status','Due'],items.slice().reverse().map(r=>`<tr><td>${btn(r.ref,'service-request-edit',r.id,'mini')}</td>${cell(projectName(r.projectId))}${cell(r.product)}${cell(r.description)}${cell(r.assignee)}${cell(r.priority)}${cell(r.status)}${cell(r.due||'—')}</tr>`),'No service requests.');
  }
  function visitTable(items){
    return table(['Project','Activity','Due date','Assigned to','Status','Report',''],items.slice().sort((a,b)=>a.due.localeCompare(b.due)).map(v=>`<tr>${cell(projectName(v.projectId))}${cell(v.kind)}${cell(v.due)}${cell(v.assignee)}${cell(v.status==='Scheduled'&&v.due<today()?'Overdue':v.status)}<td>${link(v.report,'View report')}</td><td>${btn('View / update','service-visit-edit',v.id,'mini')}</td></tr>`),'No visits scheduled. Record the handover date or activate an AMC.');
  }
  function amcStatus(c){
    if(c.status!=='Active')return c.status;
    if(c.expiry<=today())return 'Expired';
    if(c.start>today())return 'Upcoming';
    const days=(Date.parse(c.expiry)-Date.parse(today()))/86400000;
    return days<=30?'Renewal due':'Active';
  }
  function contractTable(items){
    return table(['Project','Start','Expiry','Annual fee','Received','Balance','Status',''],items.slice().sort((a,b)=>a.expiry.localeCompare(b.expiry)).map(c=>`<tr>${cell(projectName(c.projectId))}${cell(c.start)}${cell(c.expiry)}${cell(money(c.feeCents))}${cell(money(c.paidCents))}${cell(money(c.feeCents-c.paidCents))}${cell(amcStatus(c))}<td>${btn('View / edit','service-amc-edit',c.id,'mini')}</td></tr>`),'No annual maintenance contracts.');
  }
  function detail(p){
    const {quotes,billed}=salesRecords(p);
    return `<div class="crm-actions row">${btn('Back to projects','service-tab','Projects')}${btn('Edit details','service-project-edit',p.id)}${btn('Update stage','service-stage',p.id)}${btn('+ Service Request','service-new-request',p.id,'primary')}</div>`
    +panel('',esc(p.name),`<ol class="crm-timeline">${stages.map((s,i)=>`<li ${s===p.stage?'aria-current="step"':i<stages.indexOf(p.stage)?'class="visited"':''}>${esc(s)}</li>`).join('')}</ol><dl class="crm-details">${[['Customer',p.customer],['Address',p.address],['Contact',p.contact],['Phone',p.phone],['Architect',p.architect],['Handover',p.handover],['Notes',p.notes]].filter(([,v])=>v).map(([k,v])=>`<div><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join('')}</dl>`)
    +panel('','Products supplied',btn('+ Record historical supply','service-supply',p.id)+table(['Code','Product','Qty','Invoice','Date','Warranty expiry','Configuration'],supplyRows(p).map(l=>row([l.code,l.name,l.quantity,l.invoice,l.purchaseDate,l.warrantyExpiry||'Verification pending',l.specification||Object.entries(l.configuration||{}).map(([k,v])=>k+': '+v).join(' · ')])),'No recorded supplies.'))
    +panel('','Sales orders, invoices and dispatch',table(['Estimate','Sales order','Project',''],quotes.map(e=>row([e.ref,e.salesOrder?.ref||'—',e.name,e.payment?'Released':'Estimate'])),'No linked estimates.')+table(['Invoice','Dispatch','Value','Date'],billed.map(i=>row([i.id,i.dispatchRef,money(i.subtotalCents),time(i.issuedAt||i.createdAt)])),'No linked invoices.'))
    +panel('','Installation, commissioning & documents',btn('+ Link document','service-document',p.id)+table(['Category','Document'],p.documents.map(d=>`<tr>${cell(d.category)}<td>${link(d.url,d.title)}</td></tr>`),'No documents linked.'))
    +panel('','Service history',requestTable(requests(p.id)))
    +panel('','Maintenance & staging',visitTable(visits(p.id)))
    +panel('','Annual maintenance contracts',btn('+ AMC','service-amc',p.id)+contractTable(contracts(p.id)))
    +panel('','Project activity',history(p));
  }
  function view(){
    const top=heading('','After-Sales Service','',`<div class="row crm-actions">${btn('+ Project','service-new-project')}${btn('+ Service Request','service-new-request','','primary')}</div>`);
    if(!data&&!pending&&!error)load();
    if(!data)return top+panel('','Service register',error?empty(error)+btn('Retry','service-refresh'):empty('Loading service register…'));
    const active=data.contracts.filter(c=>['Active','Renewal due'].includes(amcStatus(c)));
    const closed=data.requests.filter(r=>r.status==='Closed'&&r.closedAt);
    const avg=closed.length?(closed.reduce((sum,r)=>sum+(Date.parse(r.closedAt)-Date.parse(r.createdAt))/86400000,0)/closed.length).toFixed(1):'—';
    const nav=`<nav class="row crm-actions">${['Projects','Service Requests','Maintenance & Staging','AMC','Analysis'].map(t=>btn(t,'service-tab',t,t===tab?'primary':'')).join('')}${btn('Refresh','service-refresh')}</nav>`;
    const summary=stats([['Open requests',requests().filter(open).length],['Overdue requests',requests().filter(r=>open(r)&&r.due&&r.due<today()).length],['Upcoming / overdue visits',visits().filter(v=>v.status==='Scheduled').length],['AMC renewals',active.filter(c=>amcStatus(c)==='Renewal due').length],['Active AMC value',money(active.reduce((n,c)=>n+c.feeCents,0))]]);
    let body;
    if(tab==='Projects')body=selected&&project(selected)?detail(project(selected)):projectList();
    else if(tab==='Service Requests')body=panel('',tab,requestTable(requests()));
    else if(tab==='Maintenance & Staging')body=panel('',tab,visitTable(visits()));
    else if(tab==='AMC')body=panel('',tab,btn('+ AMC','service-amc')+contractTable(contracts()));
    else {
      const groups=new Map();
      for(const r of requests()){const key=r.product||'Unspecified';const a=groups.get(key)||{count:0,cost:0};a.count++;a.cost+=r.costCents||0;groups.set(key,a);}
      const ratings=closed.filter(r=>r.rating);
      body=panel('',tab,stats([['Average resolution days',avg],['Recorded service cost',money(requests().reduce((n,r)=>n+(r.costCents||0),0))],['Customer satisfaction',ratings.length?(ratings.reduce((n,r)=>n+Number(r.rating),0)/ratings.length).toFixed(1)+' / 5':'—']])+table(['Product','Complaints','Recorded service cost'],[...groups].map(([name,v])=>row([name,v.count,money(v.cost)])),'No recorded complaints.'));
    }
    return top+nav+summary+(error?empty(error):'')+`<div class="service-body">${body}</div>`;
  }
  function editProject(p={}){
    modal(p.id?'Edit project':'Register project',formGrid(text('name','Project name',p.name,'text','required maxlength="250"')+text('customer','Customer',p.customer)+text('address','Site address',p.address)+text('contact','Contact person',p.contact)+text('phone','Phone',p.phone,'tel')+text('architect','Architect / designer',p.architect))+notes('notes','Project notes',p.notes),
      async f=>{const r=await change('project',{id:p.id,sourceId:p.sourceId||''},f);selected=r.id;tab='Projects';render();});
  }
  function chooseProject(title,action,id){
    if(id)return action(project(id));
    if(!data.projects.length)return editProject();
    modal(title,select('projectId','Project',data.projects.map(p=>[p.id,p.name])),f=>()=>action(project(f.get('projectId'))),'Continue');
  }
  function newRequest(p){
    const supplies=supplyRows(p);
    const options=supplies.map((l,i)=>[String(i),[l.code,l.name,l.invoice].filter(Boolean).join(' · ')]);
    modal('New Service Request · '+p.name,formGrid(select('productSelection','Product supplied',options,'',true)+text('manualProduct','Other product code')+text('quantity','Affected quantity',1,'number','min="1" step="1" required')+text('invoice','Invoice reference')+text('serial','Serial number')+select('priority','Priority',['Normal','Urgent','Emergency'],'Normal')+select('warranty','Warranty',warranties,'Verification pending')+text('assignee','Assigned engineer')+text('due','Due date','','date'))+notes('description','Complaint description')+text('evidence','Photograph / video URL','','url')+notes('notes','Additional notes'),
      async f=>{const v=Object.fromEntries(f);v.product=v.manualProduct||(v.productSelection!==''?supplies[Number(v.productSelection)]?.code:'');if(!v.product)throw Error('Select a supplied product or enter its code.');await save({...v,type:'request',projectId:p.id});tab='Service Requests';render();});
    const form=dialog().querySelector('form');
    form.elements.productSelection.addEventListener('change',()=>{
      const value=form.elements.productSelection.value;
      const supply=value!==''?supplies[Number(value)]:null;
      if(!supply)return;
      form.elements.manualProduct.value='';
      form.elements.invoice.value=supply.invoice||'';
      form.elements.serial.value=supply.serial||'';
      form.elements.warranty.value=supply.warrantyExpiry?(supply.warrantyExpiry>=today()?'Under warranty':'Out of warranty'):'Verification pending';
    });
  }

  function editAmc(p,c={}){
    modal(c.id?'Annual Maintenance Contract':'New Annual Maintenance Contract',formGrid(text('start','Contract start',c.start||today(),'date','required')+text('fee','Annual fee (₹)',c.feeCents===undefined?'':c.feeCents/100,'number','min="0" step="0.01" required')+text('paid','Amount received (₹)',(c.paidCents||0)/100,'number','min="0" step="0.01"')+select('status','Contract status',['Offered','Active','Cancelled'],c.status||'Offered')+text('invoice','Estimate / invoice reference',c.invoice))+notes('coverage','Included services / parts',c.coverage||'Half-yearly preventive maintenance, yearly comprehensive maintenance and annual lighting designer staging.')+notes('exclusions','Exclusions / additional charges',c.exclusions)+notes('notes','Contract notes',c.notes)+(c.id?history(c):''),f=>change('amc',{id:c.id,projectId:p.id},f));
  }
  const actions={
    'service-refresh':load,
    'service-tab':t=>{tab=t;selected='';render();},
    'service-new-project':()=>editProject(),
    'service-project-open':id=>{selected=id;tab='Projects';render();},
    'service-project-link':id=>{const p=salesData().projects.find(p=>p.id===id);if(p)editProject({sourceId:p.id,name:p.name,address:p.address});},
    'service-project-edit':id=>editProject(project(id)),
    'service-stage':id=>{const p=project(id);modal('Project lifecycle',select('stage','Stage',stages,p.stage)+text('handover','Handover date',p.handover,'date',p.handover?'readonly':'')+notes('notes','Progress notes'),f=>change('stage',{projectId:id},f));},
    'service-supply':id=>modal('Record Historical Supply',formGrid(text('code','Product code','','text','required')+text('name','Product name')+text('quantity','Quantity',1,'number','min="1" step="1" required')+text('invoice','Invoice reference')+text('serial','Serial / batch number')+text('supplier','Supplier')+text('purchaseDate','Purchase date','','date')+text('warrantyExpiry','Warranty expiry','','date'))+notes('specification','Product specifications'),f=>change('supply',{projectId:id},f)),
    'service-document':id=>modal('Link Project Document',select('category','Category',categories)+text('title','Document name','','text','required')+text('url','HTTPS document URL','','url','required'),f=>change('document',{projectId:id},f)),
    'service-new-request':id=>chooseProject('Choose service project',newRequest,id),
    'service-request-edit':id=>{const r=data.requests.find(r=>r.id===id);modal(r.ref+' · '+projectName(r.projectId),`<p>${esc(r.description)}</p><p>Received ${time(r.createdAt)} · ${esc(r.product||'')} · Qty ${esc(r.quantity||1)} · ${esc(r.invoice||'')}</p><p>${link(r.evidence,'Complaint evidence')}</p>`+formGrid(select('status','Status',statuses,r.status)+select('warranty','Warranty',warranties,r.warranty)+text('assignee','Assigned engineer',r.assignee)+text('jobReference','Repair / replacement job reference',r.jobReference)+text('estimateReference','Service estimate reference',r.estimateReference)+text('component','Faulty component',r.component)+text('supplier','Supplier',r.supplier)+text('cost','Recorded cost (₹)',(r.costCents||0)/100,'number','min="0" step="0.01"')+select('rating','Customer rating',['1','2','3','4','5'],r.rating,true))+notes('resolution','Resolution / customer confirmation',r.resolution)+history(r),f=>change('requestUpdate',{id},f));},
    'service-visit-edit':id=>{const v=data.visits.find(v=>v.id===id);modal(v.kind+' · '+projectName(v.projectId),`<p>Due ${esc(v.due)}</p><p>${esc(tasks[v.kind])}</p>`+select('status','Status',['Scheduled','Completed'],v.status)+text('assignee','Engineer / lighting designer',v.assignee)+notes('notes','Findings / work completed',v.notes)+text('report','Report / photo link',v.report,'url')+history(v),f=>change('visit',{id},f));},
    'service-amc':id=>chooseProject('Choose AMC project',p=>editAmc(p),id),
    'service-amc-edit':id=>{const c=data.contracts.find(c=>c.id===id);editAmc(project(c.projectId),c);}
  };
  function submit(event){if(event.target.id!=='service-search')return;event.preventDefault();query=String(new FormData(event.target).get('query')||'');render();}
  return {view,actions,submit};
};
