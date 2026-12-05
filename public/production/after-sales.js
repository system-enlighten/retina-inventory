window.createRetinaService = function({esc,btn,panel,empty,grid,stats,heading,input,modal,request,render,salesData,dialog}) {
  const stages=['Confirmed sales order','Production','Dispatch','Installation','Testing & commissioning','Handover','Warranty & maintenance'];
  const statuses=['Open','Technical assessment','Site visit / inspection','Under service','Awaiting customer confirmation','Closed'];
  const requestChannels=['WhatsApp','Email','Phone','In person','Other'];
  const serviceRoutes=['Issue identified','Site diagnosis','Resolve during visit'];
  const failureModes=['Driver','LED / light source','Controls / dimming','Wiring / connection','Housing / mechanical','Optics / finish','Moisture / ingress','Installation','Other','Diagnosis pending'];
  let ticketFilter='Open';
  const warranties=['Verification pending','Under warranty','Out of warranty'];
  const categories=['Installation guidelines','Wiring diagram','Technical table','Site execution','Commissioning report','Handover','Photograph / video','Other'];
  const tasks={
    'Half-yearly maintenance':'Clean optics, check flicker, drivers, wiring and dimming. Record faults and replacements.',
    'Annual maintenance':'Inspect luminaires and controls, review warranty and scenes, and prepare annual report.',
    'Lighting designer staging':'Review artwork, furniture, aiming, intensity and scenes. Record before/after photographs.'
  };
  let data,revision,pending,error='',tab='Service Requests',selected='',query='';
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
    return table(['Ticket','Client / Project','Product / Serial','Issue','Photos','Technician','Warranty','Status','Resolved',''],items.slice().reverse().map(r=>{
      const p=project(r.projectId);
      return `<tr>${cell(r.ref)}${cell([p?.customer,projectName(r.projectId)].filter(Boolean).join(' · '))}
        ${cell([r.productName||r.product,r.serial].filter(Boolean).join(' · '))}
        ${cell(r.description)}${cell((r.photos||[]).length+(r.evidence?1:0))}
        ${cell(r.assignee)}${cell(r.warranty)}${cell(r.status)}${cell(r.completion?.date||'—')}
        <td>${btn('Open Ticket','service-request-edit',r.id,'mini')}</td></tr>`;
    }),'No service tickets in this view.');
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
    return `<div class="crm-actions row">${btn('Back to projects','service-tab','Projects')}${btn('Edit details','service-project-edit',p.id)}${btn('Update stage','service-stage',p.id)}${btn('Add Service Request','service-new-request',p.id,'primary')}</div>`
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
    const top=heading('','Service Management','Maintenance, warranty and after-sales support',`<div class="row crm-actions">${btn('+ Project','service-new-project')}${btn('+ Service Request','service-new-request','','primary')}</div>`);
    if(!data&&!pending&&!error)load();
    if(!data)return top+panel('','Service register',error?empty(error)+btn('Retry','service-refresh'):empty('Loading service register…'));
    const active=data.contracts.filter(c=>['Active','Renewal due'].includes(amcStatus(c)));
    const closed=data.requests.filter(r=>r.status==='Closed'&&r.closedAt);
    const avg=closed.length?(closed.reduce((sum,r)=>sum+(Date.parse(r.closedAt)-Date.parse(r.createdAt))/86400000,0)/closed.length).toFixed(1):'—';
    const nav=`<nav class="row crm-actions">${['Projects','Service Requests','Maintenance & Staging','AMC','Analysis'].map(t=>btn(t,'service-tab',t,t===tab?'primary':'')).join('')}${btn('Refresh','service-refresh')}</nav>`;
    const summary=stats([['Open requests',requests().filter(open).length],['Overdue requests',requests().filter(r=>open(r)&&r.due&&r.due<today()).length],['Upcoming / overdue visits',visits().filter(v=>v.status==='Scheduled').length],['AMC renewals',active.filter(c=>amcStatus(c)==='Renewal due').length],['Active AMC value',money(active.reduce((n,c)=>n+c.feeCents,0))]]);
    let body;
    if(tab==='Projects')body=selected&&project(selected)?detail(project(selected)):projectList();
    else if(tab==='Service Requests')body=panel('','Service Tickets',
      `<div class="row crm-actions">${['Open','Closed','All'].map(value=>btn(value,'service-ticket-filter',value,value===ticketFilter?'primary':'')).join('')}</div>`+
      requestTable(requests().filter(r=>ticketFilter==='All'||(ticketFilter==='Open'?open(r):!open(r)))));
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
    modal('New Service Request · '+p.name,formGrid(select('channel','Request received via',requestChannels,'Phone')+text('sourceReference','Message / call reference')+select('route','How to handle',serviceRoutes,'Site diagnosis')+select('productSelection','Product supplied',options,'',true)+text('manualProduct','Other product code')+text('productName','Product name')+text('quantity','Affected quantity',1,'number','min="1" step="1" required')+text('invoice','Invoice reference')+text('serial','Serial number')+select('priority','Priority',['Normal','Urgent','Emergency'],'Normal')+select('warranty','Warranty',warranties,'Verification pending')+text('assignee','Assigned engineer')+text('due','Due date','','date'))+notes('description','Complaint description')+text('evidence','Photograph / video URL','','url')+notes('notes','Additional notes'),
      async f=>{const v=Object.fromEntries(f);const supplied=v.productSelection!==''?supplies[Number(v.productSelection)]:null;v.product=v.manualProduct||supplied?.code||'';v.productName=v.productName||supplied?.name||'';if(!v.product&&!v.productName&&v.route==='Issue identified')throw Error('Select a supplied product or enter its code if known.');await save({...v,type:'request',projectId:p.id});tab='Service Requests';render();});
    const form=dialog().querySelector('form');
    form.elements.productSelection.addEventListener('change',()=>{
      const value=form.elements.productSelection.value;
      const supply=value!==''?supplies[Number(value)]:null;
      if(!supply)return;
      form.elements.manualProduct.value='';
      form.elements.productName.value=supply.name||'';
      form.elements.invoice.value=supply.invoice||'';
      form.elements.serial.value=supply.serial||'';
      form.elements.warranty.value=supply.warrantyExpiry?(supply.warrantyExpiry>=today()?'Under warranty':'Out of warranty'):'Verification pending';
    });
  }

  function editAmc(p,c={}){
    modal(c.id?'Annual Maintenance Contract':'New Annual Maintenance Contract',formGrid(text('start','Contract start',c.start||today(),'date','required')+text('fee','Annual fee (₹)',c.feeCents===undefined?'':c.feeCents/100,'number','min="0" step="0.01" required')+text('paid','Amount received (₹)',(c.paidCents||0)/100,'number','min="0" step="0.01"')+select('status','Contract status',['Offered','Active','Cancelled'],c.status||'Offered')+text('invoice','Estimate / invoice reference',c.invoice))+notes('coverage','Included services / parts',c.coverage||'Half-yearly preventive maintenance, yearly comprehensive maintenance and annual lighting designer staging.')+notes('exclusions','Exclusions / additional charges',c.exclusions)+notes('notes','Contract notes',c.notes)+(c.id?history(c):''),f=>change('amc',{id:c.id,projectId:p.id},f));
  }
  function requestWorkflow(r) {
    const report = r.diagnosis;
    const visit = r.siteVisit;
    const completion = r.completion;
    const approved = r.warranty === 'Under warranty' || r.approval;
    const detail = (title,value) => value ? `<p><strong>${esc(title)}</strong> · ${esc(value)}</p>` : '';
    return detail('Received via',[r.channel,r.sourceReference].filter(Boolean).join(' · ')) +
      detail('Service route',r.route) + detail('Failure mode',r.failureMode) +
      (r.rdFeedback ? detail('Feedback to R&D',r.rdFeedback.summary) : '') +
      ((r.actionLog||[]).length ? '<h3>Actions taken</h3><ul>' + r.actionLog.map(a =>
        `<li>${esc(a.action)}${a.parts ? ' · ' + esc(a.parts) : ''}<small> · ${time(a.at)} · ${esc(a.by)}</small></li>`).join('') + '</ul>' : '') +
      servicePhotos(r) +
      (visit ? detail('Site visit',[visit.date,visit.engineer].filter(Boolean).join(' · ')) +
        detail('Items carried',visit.parts) + detail('Stock checkout reference',visit.stockReference) : '') +
      (report ? detail('Survey / diagnosis',report.findings) + detail('Faulty products / components',report.faults) +
        detail('Replacement required',report.replacements) + `<p>${link(report.url,'Open survey report')}</p>` : '') +
      (r.quote ? detail('Service estimate',[r.quote.reference,money(r.quote.cents)].join(' · ')) : '') +
      (r.approval ? detail('Approved estimate',[r.approval.reference,money(r.approval.cents),r.approval.approvedBy].join(' · ')) +
        `<p>${link(r.approval.url,'Open approval evidence')}</p>` : '') +
      (completion ? detail('Work completed',completion.work) + detail('Customer sign-off',[completion.customer,completion.date].join(' · ')) +
        `<p>${link(completion.signedForm,'Open signed completion form')}</p>` : '') +
      `<div class="row crm-actions">
      ${btn('Add Photo','service-photo',r.id) + btn('Feedback to R&D','service-rd-feedback',r.id)}
      ${open(r) ? btn('Log Action','service-log-action',r.id) + btn(visit ? 'Update Site Visit' : 'Schedule Site Visit','service-site-visit',r.id) +
        btn(report ? 'Update Diagnosis' : 'Record Diagnosis / Survey','service-diagnosis',r.id) +
        (r.warranty === 'Out of warranty' && report ?
          btn(r.quote ? 'Edit Service Estimate' : 'Prepare Service Estimate','service-quote',r.id) +
          (r.quote ? btn('Print Service Estimate','service-print-quote',r.id) : '') +
          btn('Record Estimate Approval','service-approval',r.id) : '') +
        (report && approved ? btn('Complete & Record Sign-off','service-complete',r.id,'primary') : '') : ''}
      ${report ? btn('Print Completion Form','service-print-completion',r.id) : ''}</div>`;
  }

  function servicePhotos(r) {
    const photos = [...(r.evidence ? [{url:r.evidence,caption:'Original evidence'}] : []),...(r.photos||[])];
    return photos.length ? '<h3>Photographs & evidence</h3><div class="service-photos">' + photos.map(photo=>{
      if (!/^https:\/\/[^\s]+$/i.test(photo.url || '')) return '';
      const caption=photo.caption||'Open photograph';
      const preview=/\.(?:jpe?g|png|webp)(?:[?#]|$)/i.test(photo.url);
      return `<a href="${esc(photo.url)}" target="_blank" rel="noopener noreferrer">
        ${preview?`<img src="${esc(photo.url)}" alt="${esc(caption)}" loading="lazy">`:''}${esc(caption)}</a>`;
    }).join('')+'</div>' : '';
  }
  function printCompletion(r,quoteOnly = false) {
    const p = project(r.projectId);
    const page = document.createElement('iframe');
    page.style.cssText='position:fixed;width:1px;height:1px;opacity:0;border:0';
    page.onload=()=>{
      page.contentWindow.addEventListener('afterprint',()=>page.remove(),{once:true});
      page.contentWindow.print();
    };
    page.srcdoc=`<!doctype html><title>Retina · Service Completion</title><style>
      body{font:15px Arial;color:#20323e;margin:40px}header{border-bottom:2px solid #20323e}p{white-space:pre-wrap}
      .signature{margin-top:60px;display:flex;justify-content:space-between}
      </style><header><strong>RETINA</strong><h1>Service Completion Form</h1></header>
      <p><b>Request</b> ${esc(r.ref)} · ${esc(p?.name || '')}</p><p><b>Customer</b> ${esc(p?.customer || '')}</p>
      <p><b>Site</b> ${esc(p?.address || '')}</p><p><b>Reported issue</b> ${esc(r.description)}</p>
      <p><b>Diagnosis</b> ${esc(r.diagnosis?.findings || '')}</p><p><b>Replacement items</b> ${esc(r.diagnosis?.replacements || '')}</p>
      <p><b>Work completed</b> ${esc(r.completion?.work || r.resolution || '___________________________________')}</p>
      <p><b>Completion date</b> ${esc(r.completion?.date || '__________________')}</p>
      <div class="signature"><span>Engineer signature ___________________</span><span>Customer signature ___________________</span></div>`;
    if(quoteOnly && r.quote) page.srcdoc=`<!doctype html><title>Retina · Service Estimate</title>
      <style>body{font:15px Arial;color:#20323e;margin:36px}header{border-bottom:2px solid #20323e}p{white-space:pre-wrap}</style>
      <header><strong>RETINA</strong><h1>Service Estimate</h1></header>
      <p><b>Reference</b> ${esc(r.quote.reference)} · ${esc(p?.name || '')}</p>
      <p><b>Customer</b> ${esc(p?.customer || '')}</p><p><b>Site</b> ${esc(p?.address || '')}</p>
      <p><b>Scope and replacement items</b> ${esc(r.quote.scope)}</p>
      <p><b>Proposed amount</b> ${esc(money(r.quote.cents))}</p><p>Customer approval __________________</p>`;
    document.body.append(page);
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
    'service-ticket-filter':value=>{if(['Open','Closed','All'].includes(value)){ticketFilter=value;render();}},
    'service-photo':id=>{
      if(!data.requests.some(ticket=>ticket.id===id))return;
      modal('Add Ticket Photograph',text('caption','Photo description')+text('url','Photo link','','url')+
        '<label>Or upload a photo<input type="file" name="photo" accept="image/jpeg,image/png,image/webp"></label>',
        async f=>{
          let url=String(f.get('url')||'').trim();
          const file=f.get('photo');
          if(file?.size){
            if(file.size>3000000) throw Error('Choose a photo up to 3 MB or use a link.');
            const encoded=await new Promise((resolve,reject)=>{
              const reader=new FileReader();
              reader.onload=()=>resolve(String(reader.result).split(',')[1]);
              reader.onerror=()=>reject(Error('The image could not be read.'));
              reader.readAsDataURL(file);
            });
            const upload=await request('servicePhotoUpload',{name:file.name,encoded});
            url=upload.url;
          }
          await save({type:'requestPhoto',id,url,caption:f.get('caption')});
          return ()=>actions['service-request-edit'](id);
        },'Save photo');
    },
    'service-log-action':id=>modal('Log Service Action',notes('action','Action taken')+notes('parts','Replacement parts used · SKU and quantity'),
      async f=>{await change('requestAction',{id},f);return ()=>actions['service-request-edit'](id);}),
    'service-rd-feedback':id=>{
      const r=data.requests.find(ticket=>ticket.id===id);
      if(!r)return;
      modal('Feedback to R&D',notes('summary','Technical findings or suggested product changes',r.rdFeedback?.summary),
        async f=>{await change('requestFeedback',{id},f);return ()=>actions['service-request-edit'](id);},'Send to R&D');
    },
    'service-request-edit':id=>{
      const r=data.requests.find(r=>r.id===id);
      if(!r)return;
      const p=project(r.projectId);
      modal(r.ref+' · '+projectName(r.projectId),`<p><b>Client</b> · ${esc(p?.customer||'—')} · ${esc(p?.contact||'')} ${esc(p?.phone||'')}</p>
        <p><b>Site</b> · ${esc(p?.address||'—')}</p>
        <p><b>Product</b> · ${esc(r.productName||r.product||'Unidentified')} · Serial ${esc(r.serial||'—')}</p>
        <p>${esc(r.description)}</p>
        <p>Received ${time(r.createdAt)} · ${esc(r.product||'')} · Qty ${esc(r.quantity||1)} · ${esc(r.invoice||'')}</p>
        <p>${link(r.evidence,'Complaint evidence')}</p>`+requestWorkflow(r)+
        (open(r) ? formGrid(text('productName','Product name',r.productName)+text('serial','Serial number',r.serial)+select('status','Status',statuses.filter(s=>!['Closed','Awaiting customer confirmation'].includes(s) || s===r.status),r.status)+
          select('warranty','Warranty',warranties,r.warranty)+text('assignee','Assigned engineer',r.assignee)+
          text('jobReference','Repair / replacement job reference',r.jobReference)+text('estimateReference','Service estimate reference',r.estimateReference)+
          text('component','Faulty component',r.component)+text('supplier','Supplier',r.supplier)+
          text('cost','Recorded cost (₹)',(r.costCents||0)/100,'number','min="0" step="0.01"')+
          select('rating','Customer rating',['1','2','3','4','5'],r.rating,true))+notes('resolution','Resolution notes',r.resolution) : '')+history(r),
        open(r) ? f=>change('requestUpdate',{id},f) : undefined);
    },
    'service-site-visit':id=>{
      const r=data.requests.find(r=>r.id===id),v=r?.siteVisit||{};
      if(!r||!open(r))return;
      modal('Site Visit · '+r.ref,formGrid(
        text('date','Visit date',v.date||today(),'date','required')+
        text('engineer','Assigned engineer',v.engineer||r.assignee,'text','required')+
        text('stockReference','Stock checkout or challan reference',v.stockReference))+
        notes('parts','Items carried to site · SKU and quantity',v.parts)+notes('notes','Visit instructions',v.notes),
        async f=>{await change('requestVisit',{id},f);return ()=>actions['service-request-edit'](id);});
    },
    'service-diagnosis':id=>{
      const r=data.requests.find(r=>r.id===id), d=r?.diagnosis||{};
      if(!r||!open(r))return;
      modal('Diagnosis / Survey · '+r.ref,formGrid(select('warranty','Warranty',warranties,r.warranty)+
        text('url','Survey report / photos URL',d.url,'url')+select('failureMode','Failure mode',failureModes,r.failureMode||'Diagnosis pending'))+notes('findings','Findings',d.findings)+
        notes('faults','Faulty products or components',d.faults)+notes('replacements','Replacements · SKU and quantity',d.replacements),
        async f=>{await change('requestDiagnosis',{id},f);return ()=>actions['service-request-edit'](id);});
    },
    'service-quote':id=>{
      const r=data.requests.find(r=>r.id===id), q=r?.quote||{};
      if(!r||!open(r))return;
      modal('Prepare Service Estimate · '+r.ref,notes('scope','Work and replacement scope',q.scope||r.diagnosis?.replacements)+
        text('amount','Proposed amount (₹)',q.cents==null?'':q.cents/100,'number','required min="0.01" step="0.01"'),
        async f=>{await change('requestQuote',{id},f);return ()=>actions['service-request-edit'](id);});
    },
    'service-print-quote':id=>{const r=data.requests.find(r=>r.id===id);if(r?.quote)printCompletion(r,true);},
    'service-approval':id=>{
      const r=data.requests.find(r=>r.id===id), a=r?.approval||{};
      if(!r||!open(r))return;
      modal('Estimate Approval · '+r.ref,formGrid(
        text('reference','Estimate reference',a.reference||r.estimateReference,'text','required')+
        text('amount','Approved amount (₹)',a.cents==null?(r.quote ? r.quote.cents/100 : ''):a.cents/100,'number','required min="0.01" step="0.01"')+
        text('approvedBy','Customer approving the work',a.approvedBy,'text','required')+
        select('channel','Approval received via',requestChannels,a.channel||'WhatsApp')+
        text('url','Approval evidence URL',a.url,'url')),
        async f=>{await change('requestApproval',{id},f);return ()=>actions['service-request-edit'](id);});
    },
    'service-complete':id=>{
      const r=data.requests.find(r=>r.id===id);
      if(!r||!open(r))return;
      modal('Signed Completion · '+r.ref,formGrid(
        text('date','Completion date',today(),'date','required')+
        text('customer','Customer signatory','','text','required')+
        text('signedForm','Signed completion form URL','','url','required'))+
        notes('work','Work completed and items replaced',r.resolution),
        async f=>{await change('requestCompletion',{id},f);return ()=>actions['service-request-edit'](id);},'Save & Close Request');
    },
    'service-print-completion':id=>{const r=data.requests.find(r=>r.id===id);if(r)printCompletion(r);},
    'service-visit-edit':id=>{const v=data.visits.find(v=>v.id===id);modal(v.kind+' · '+projectName(v.projectId),`<p>Due ${esc(v.due)}</p><p>${esc(tasks[v.kind])}</p>`+select('status','Status',['Scheduled','Completed'],v.status)+text('assignee','Engineer / lighting designer',v.assignee)+notes('notes','Findings / work completed',v.notes)+text('report','Report / photo link',v.report,'url')+history(v),f=>change('visit',{id},f));},
    'service-amc':id=>chooseProject('Choose AMC project',p=>editAmc(p),id),
    'service-amc-edit':id=>{const c=data.contracts.find(c=>c.id===id);editAmc(project(c.projectId),c);}
  };
  function submit(event){if(event.target.id!=='service-search')return;event.preventDefault();query=String(new FormData(event.target).get('query')||'');render();}
  return {view,actions,submit};
};
