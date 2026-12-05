function retinaService_(input) {
  var lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    var book = getSpreadsheet_(), sheet = book.getSheetByName('Retina After Sales');
    var row = sheet ? sheet.getRange(1,1,1,31).getValues()[0] : [];
    var revision = row[0] || 0;
    var data = revision ? JSON.parse(Utilities.newBlob(Utilities.base64Decode(row.slice(1).map(function(c){return String(c).slice(2);}).join(''))).getDataAsString('UTF-8')) : {projects:[],requests:[],visits:[],contracts:[]};
    if (input.action === 'serviceLoad') return {ok:true,revision:revision,data:data};
    if (input.revision !== revision) return {ok:false,conflict:true,error:'Service register changed. Reload and retry.'};
    var c = input.change || {}, now = new Date().toISOString();
    function str(value, max) { return String(value == null ? '' : value).trim().slice(0,max || 250); }
    function required(value,label) { var v=str(value,2000); if (!v) throw Error('Enter '+label+'.'); return v; }
    function date(value) {
      var v=str(value);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(v) || isNaN(Date.parse(v+'T00:00:00Z')) || new Date(v+'T00:00:00Z').toISOString().slice(0,10)!==v) throw Error('Enter a valid date.');
      return v;
    }
    function addMonths(value,months) {
      var d=new Date(date(value)+'T00:00:00Z'), n=d.getUTCDate();
      d.setUTCDate(1);d.setUTCMonth(d.getUTCMonth()+months);
      var last=new Date(Date.UTC(d.getUTCFullYear(),d.getUTCMonth()+1,0)).getUTCDate();
      d.setUTCDate(Math.min(last,n));return d.toISOString().slice(0,10);
    }
    function pick(value,options) { if (options.indexOf(value)<0) throw Error('Select a valid option.'); return value; }
    function get(list,id) { var item=list.find(function(x){return x.id===id;}); if(!item) throw Error('Record not found.');return item; }
    function fields(keys,source) { var out={}; keys.forEach(function(key){out[key]=str(source[key],key==='notes'||key==='description'||key==='coverage'||key==='resolution'?2000:500);});return out; }
    function cash(value) { var n=Number(value); if(!isFinite(n)||n<0||n>100000000)throw Error('Enter a valid amount.');return Math.round(n*100); }
    function event(record,type,note) { (record.history || (record.history=[])).push({at:now,by:input.email,type:type,note:note||''}); }
    function schedule(project,anchor,kind,months,occurrence) {
      occurrence=occurrence||1;
      var due=addMonths(anchor,months*occurrence);
      if (!data.visits.some(function(v){return v.projectId===project.id&&v.kind===kind&&v.due===due;}))
        data.visits.push({id:Utilities.getUuid(),projectId:project.id,kind:kind,due:due,interval:months,anchor:anchor,occurrence:occurrence,status:'Scheduled',assignee:'',history:[]});
    }
    function plan(project,anchor) {
      if (data.visits.some(function(v){return v.projectId===project.id;})) return;
      schedule(project,anchor,'Half-yearly maintenance',6);
      schedule(project,anchor,'Annual maintenance',12);
      schedule(project,anchor,'Lighting designer staging',12);
    }
    function serviceApproved(request) {
      if (!request.diagnosis || !request.diagnosis.findings) throw Error('Record the diagnosis or survey first.');
      if (request.warranty === 'Verification pending') throw Error('Confirm warranty coverage first.');
      if (request.warranty === 'Out of warranty' && !request.approval) throw Error('Record the customer’s estimate approval first.');
    }
    function serviceUrl(value,label) {
      var v = str(value,2048);
      if (v && !/^https:\/\/[^\s]+$/i.test(v)) throw Error('Enter a valid HTTPS ' + label + ' link.');
      return v;
    }
    var id;
    if(c.type==='project') {
      var project=c.id?get(data.projects,c.id):{id:Utilities.getUuid(),history:[],supplies:[],documents:[]};
      var v=fields(['name','customer','address','contact','phone','architect','sourceId','notes'],c);
      v.name=required(v.name,'project name');
      if(v.sourceId && data.projects.some(function(p){return p.id!==project.id&&p.sourceId===v.sourceId;})) throw Error('This sales project is already linked.');
      if(c.id && project.sourceId && project.sourceId!==v.sourceId) throw Error('The linked sales project cannot be changed.');
      Object.assign(project,v);
      if(!c.id) {project.stage='Confirmed sales order';data.projects.push(project);}
      event(project,c.id?'Project updated':'Project registered','');id=project.id;
    } else if(c.type==='stage') {
      var project=get(data.projects,c.projectId);
      project.stage=pick(c.stage,['Confirmed sales order','Production','Dispatch','Installation','Testing & commissioning','Handover','Warranty & maintenance']);
      if(c.handover) {
        var handover=date(c.handover);
        if(project.handover && project.handover!==handover) throw Error('Handover date has already been recorded.');
        if(!project.handover){project.handover=handover;plan(project,handover);}
      }
      event(project,'Stage updated',project.stage+' '+str(c.notes,2000));id=project.id;
    } else if(c.type==='supply') {
      var project=get(data.projects,c.projectId), count=Number(c.quantity);
      if(!Number.isSafeInteger(count)||count<1||count>1000000)throw Error('Enter a positive whole quantity.');
      var supply=fields(['code','name','invoice','serial','specification','supplier'],c);
      supply.code=required(supply.code,'product code');supply.quantity=count;supply.id=Utilities.getUuid();
      supply.purchaseDate=c.purchaseDate?date(c.purchaseDate):'';supply.warrantyExpiry=c.warrantyExpiry?date(c.warrantyExpiry):'';
      if(supply.purchaseDate&&supply.warrantyExpiry&&supply.warrantyExpiry<supply.purchaseDate)throw Error('Warranty expiry precedes purchase date.');
      project.supplies.push(supply);event(project,'Supply recorded',supply.code);id=project.id;
    } else if(c.type==='document') {
      var project=get(data.projects,c.projectId), url=required(c.url,'document URL');
      if(!/^https:\/\/[^\s]+$/i.test(url))throw Error('Enter a valid HTTPS document link.');
      project.documents.push({id:Utilities.getUuid(),category:pick(c.category,['Installation guidelines','Wiring diagram','Technical table','Site execution','Commissioning report','Handover','Photograph / video','Other']),title:required(c.title,'document title'),url:url});
      event(project,'Document linked',str(c.title));id=project.id;
    } else if(c.type==='request') {
      var project=get(data.projects,c.projectId), request={id:Utilities.getUuid(),ref:'SR-'+String(data.requests.length+1).padStart(4,'0'),projectId:project.id,createdAt:now,status:'Open',history:[]};
      Object.assign(request,fields(['product','productName','invoice','serial','description','assignee','notes','evidence','sourceReference'],c));
      request.description=required(c.description,'complaint description');
      request.channel=pick(c.channel || 'Other',['WhatsApp','Email','Phone','In person','Other']);
      request.route=pick(c.route || 'Site diagnosis',['Issue identified','Site diagnosis','Resolve during visit']);
      request.quantity=Number(c.quantity||1);if(!Number.isSafeInteger(request.quantity)||request.quantity<1||request.quantity>1000000)throw Error('Enter a positive affected quantity.');
      request.priority=pick(c.priority,['Normal','Urgent','Emergency']);
      if(request.evidence&&!/^https:\/\/[^\s]+$/i.test(request.evidence))throw Error('Enter a valid HTTPS evidence link.');
      request.due=c.due?date(c.due):'';
      request.warranty=pick(c.warranty,['Verification pending','Under warranty','Out of warranty']);
      event(request,'Request received',request.description);data.requests.push(request);id=request.id;
    } else if(['requestPhoto','requestAction','requestFeedback'].indexOf(c.type)>=0) {
      var request=get(data.requests,c.id);
      if(c.type==='requestPhoto') {
        var photo=serviceUrl(c.url,'photograph');
        if(!photo)throw Error('Upload a photograph or enter its link.');
        var photos=request.photos || (request.photos=[]);
        if(photos.length>=20)throw Error('This ticket already has 20 photographs.');
        photos.push({url:photo,caption:str(c.caption,160),at:now,by:input.email});
        event(request,'Photo added',str(c.caption,160));
      } else if(c.type==='requestAction') {
        if(request.status==='Closed')throw Error('This ticket is closed.');
        var actionLog=request.actionLog || (request.actionLog=[]);
        actionLog.push({action:required(c.action,'action taken'),parts:str(c.parts,2000),by:input.email,at:now});
        event(request,'Service action logged','');
      } else {
        request.rdFeedback={summary:required(c.summary,'technical feedback'),at:now,by:input.email};
        event(request,'Feedback shared with R&D','');
      }
      id=request.id;
    } else if(['requestVisit','requestDiagnosis','requestQuote','requestApproval','requestCompletion'].indexOf(c.type)>=0) {
      var request=get(data.requests,c.id);
      if(request.status==='Closed')throw Error('This service request is closed.');
      if(c.type==='requestVisit') {
        request.siteVisit={date:date(c.date),engineer:required(c.engineer,'assigned engineer'),stockReference:str(c.stockReference),parts:str(c.parts,2000),notes:str(c.notes,2000)};
        request.assignee=request.siteVisit.engineer;
        request.status='Site visit / inspection';
        event(request,'Site visit scheduled',request.siteVisit.date+' · '+request.siteVisit.engineer);
      } else if(c.type==='requestDiagnosis') {
        request.failureMode=pick(c.failureMode || 'Diagnosis pending',['Driver','LED / light source','Controls / dimming',
          'Wiring / connection','Housing / mechanical','Optics / finish','Moisture / ingress','Installation','Other','Diagnosis pending']);
        request.diagnosis={findings:required(c.findings,'diagnosis findings'),faults:str(c.faults,2000),replacements:str(c.replacements,2000),
          url:serviceUrl(c.url,'survey report'),at:now,by:input.email};
        request.warranty=pick(c.warranty,['Verification pending','Under warranty','Out of warranty']);
        if(request.approval){event(request,'Estimate approval reset','Diagnosis changed');delete request.approval;}
        delete request.quote;
        request.status='Technical assessment';
        event(request,'Diagnosis recorded',request.diagnosis.findings);
      } else if(c.type==='requestQuote') {
        if(!request.diagnosis || request.warranty!=='Out of warranty')throw Error('Confirm an out-of-warranty diagnosis first.');
        var quoteCents=cash(c.amount);
        if(quoteCents<=0)throw Error('Enter the proposed amount.');
        request.quote={reference:request.ref+'-EST',scope:required(c.scope,'work and replacement scope'),
          cents:quoteCents,at:now,by:input.email};
        delete request.approval;
        request.estimateReference=request.quote.reference;
        event(request,'Service estimate prepared',request.quote.reference);
      } else if(c.type==='requestApproval') {
        if(!request.diagnosis || request.warranty!=='Out of warranty')throw Error('Record the diagnosis and confirm out-of-warranty status first.');
        var approvedCents=cash(c.amount);
        if(approvedCents<=0)throw Error('Enter the approved estimate amount.');
        request.approval={reference:required(c.reference,'estimate reference'),cents:approvedCents,
          approvedBy:required(c.approvedBy,'customer approving the work'),channel:pick(c.channel,['WhatsApp','Email','Phone','In person','Other']),
          url:serviceUrl(c.url,'approval evidence'),at:now,by:input.email};
        request.estimateReference=request.approval.reference;
        event(request,'Customer approval recorded',request.estimateReference);
      } else {
        serviceApproved(request);
        var signed=serviceUrl(c.signedForm,'signed completion form');
        if(!signed)throw Error('Attach the signed completion form to close the request.');
        request.completion={date:date(c.date),customer:required(c.customer,'customer signatory'),
          work:required(c.work,'work completed'),signedForm:signed,at:now,by:input.email};
        request.resolution=request.completion.work;
        request.status='Closed';
        request.closedAt=now;
        event(request,'Signed completion recorded',request.completion.customer);
      }
      id=request.id;
    } else if(c.type==='requestUpdate') {
      var request=get(data.requests,c.id);
      var status=pick(c.status,['Open','Technical assessment','Site visit / inspection','Under service','Awaiting customer confirmation','Closed']);
      if(request.status==='Closed' && status!=='Closed')throw Error('This service request is closed.');
      if((status==='Closed' || status==='Awaiting customer confirmation') && request.status!=='Closed')
        throw Error('Use the completion form to record the work and signed customer acceptance.');
      var proposedWarranty=pick(c.warranty,['Verification pending','Under warranty','Out of warranty']);
      if(status==='Under service') serviceApproved(Object.assign({},request,{warranty:proposedWarranty}));
      Object.assign(request,fields(['productName','serial','assignee','resolution','jobReference','estimateReference','supplier','component'],c));
      request.status=status;request.warranty=pick(c.warranty,['Verification pending','Under warranty','Out of warranty']);
      request.costCents=cash(c.cost||0);request.rating=c.rating?pick(c.rating,['1','2','3','4','5']):'';
      request.closedAt=status==='Closed'?(request.closedAt||now):'';
      event(request,'Service updated',status+' · '+str(c.resolution,2000));id=request.id;
    } else if(c.type==='visit') {
      var visit=get(data.visits,c.id);
      var previous=visit.status;
      visit.status=pick(c.status,['Scheduled','Completed']);
      visit.assignee=str(c.assignee);visit.notes=str(c.notes,2000);visit.report=str(c.report,500);
      if(visit.report&&!/^https:\/\/[^\s]+$/i.test(visit.report))throw Error('Enter a valid HTTPS report link.');
      if(previous==='Completed'&&visit.status!=='Completed')throw Error('Completed visits cannot be reopened.');
      if(visit.status==='Completed'&&!visit.notes)throw Error('Record the maintenance or staging findings.');
      if(visit.status==='Completed'&&previous!=='Completed'){
        visit.completedAt=now;
        var project=get(data.projects,visit.projectId);
        schedule(project,visit.anchor||visit.due,visit.kind,visit.interval,(visit.occurrence||1)+1);
      }
      event(visit,'Visit updated',visit.status+' · '+visit.notes);id=visit.id;
    } else if(c.type==='amc') {
      var project=get(data.projects,c.projectId), start=date(c.start), expiry=addMonths(start,12);
      var contract=c.id?get(data.contracts,c.id):{id:Utilities.getUuid(),projectId:project.id,history:[]};
      if(contract.projectId!==project.id)throw Error('AMC belongs to a different project.');
      if(data.contracts.some(function(x){return x.id!==contract.id&&x.projectId===project.id&&x.status!=='Cancelled'&&start<x.expiry&&expiry>x.start;}))throw Error('An overlapping AMC already exists.');
      Object.assign(contract,fields(['coverage','exclusions','invoice','notes'],c),{start:start,expiry:expiry,feeCents:cash(c.fee),paidCents:cash(c.paid||0),status:pick(c.status,['Offered','Active','Cancelled'])});
      if(contract.paidCents>contract.feeCents)throw Error('Payment exceeds annual fee.');
      if(!c.id)data.contracts.push(contract);
      if(contract.status==='Active'&&!project.handover)plan(project,start);
      event(contract,c.id?'AMC updated':'AMC recorded',contract.status);id=contract.id;
    } else throw Error('Unknown service update.');
    var encoded=Utilities.base64Encode(JSON.stringify(data),Utilities.Charset.UTF_8);
    if(encoded.length>1200000)throw Error('Service register has reached its storage limit.');
    if(!sheet)sheet=book.insertSheet('Retina After Sales');
    var columns=sheet.getMaxColumns();if(columns<31)sheet.insertColumnsAfter(columns,31-columns);
    var chunks=[revision+1];for(var offset=0;offset<encoded.length;offset+=40000)chunks.push('j:'+encoded.slice(offset,offset+40000));
    while(chunks.length<31)chunks.push('');
    sheet.getRange(1,1,1,31).setValues([chunks]);SpreadsheetApp.flush();
    return {ok:true,data:data,revision:revision+1,id:id};
  } finally {lock.releaseLock();}
}
