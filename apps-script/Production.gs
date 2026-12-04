/**
 * The production register has its own worksheet. Both the revision and all
 * data chunks are committed in one range write with the script lock held.
 */
function productionRegister_(input) {
  var sheetName = 'Retina Production Register';
  var schema = 'RETINA_PRODUCTION_V1';
  var chunkSize = 40000;
  var chunkCount = 30;
  var fieldCount = 3 + chunkCount;
  var salesMutation = ['estimateSave','estimateIssue','estimatePayment','estimateEdit', 'estimateDelete','invoiceEdit', 'invoiceIssue', 'readyDispatch', 'saveDispatchDetails','invoicePayment','salesProjectCreate'].indexOf(input.action) !== -1;
  var isSave = input.action === 'productionSave' || salesMutation;
  var encoded = '';
  if (isSave && !salesMutation) {
    var state = input.state;
    var lists = ['tables', 'ingredients', 'batches', 'menu', 'kots', 'sales', 'activity'];
    if (!Number.isSafeInteger(input.revision) || input.revision < 0 ||
        !state || typeof state !== 'object' || typeof state.name !== 'string' ||
        typeof state.currency !== 'string' || !/^[A-Z]{3}$/.test(state.currency) ||
        !lists.every(function(key) {
          return Array.isArray(state[key]) && state[key].every(function(row) {
            return row && typeof row === 'object' && !Array.isArray(row);
          });
        })) {
      throw Error('Invalid production register data.');
    }
    encoded = Utilities.base64Encode(JSON.stringify(state), Utilities.Charset.UTF_8);
    if (encoded.length > chunkSize * chunkCount) throw Error('Production register exceeds the cloud storage limit.');
  }

  var lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    var spreadsheet = getSpreadsheet_();
    var sheet = spreadsheet.getSheetByName(sheetName);
    var row = sheet ? sheet.getRange(1, 1, 1, Math.min(fieldCount, sheet.getMaxColumns())).getValues()[0] : [];
    var hasData = row.some(function(cell) { return cell !== ''; });
    if (hasData && (row[0] !== schema || !Number.isSafeInteger(row[1]) || row[1] < 1)) {
      throw Error('Production worksheet has an unrecognized format.');
    }
    var revision = hasData ? row[1] : 0;
    if (!isSave || salesMutation) {
      var current = null;
      if (revision) {
        var chunks = row.slice(3).filter(function(cell) { return cell !== ''; });
        if (!chunks.length || chunks.some(function(chunk) { return typeof chunk !== 'string' || chunk.slice(0, 2) !== 'j:'; })) {
          throw Error('Production worksheet data could not be read.');
        }
        var joined = chunks.map(function(chunk) { return chunk.slice(2); }).join('');
        current = JSON.parse(Utilities.newBlob(Utilities.base64Decode(joined)).getDataAsString('UTF-8'));
      }
      if (!salesMutation) return { ok: true, revision: revision, state: current };
      if (!current) current = {name:'Retina Lighting Systems',currency:'INR',tables:[],ingredients:[],batches:[],menu:[],kots:[],sales:[],activity:[]};
      var estimate = retinaEstimateMutation_(current, input);
      encoded = Utilities.base64Encode(JSON.stringify(current), Utilities.Charset.UTF_8);
      if (encoded.length > chunkSize * chunkCount) throw Error('Production register exceeds the cloud storage limit.');
    } else if (input.revision !== revision) {
      return { ok: false, conflict: true, error: 'A newer production revision is already saved.' };
    }
    if (!sheet) sheet = spreadsheet.insertSheet(sheetName);
    var width = sheet.getMaxColumns();
    if (width < fieldCount) sheet.insertColumnsAfter(width, fieldCount - width);
    var values = [schema, revision + 1, new Date()];
    for (var offset = 0; offset < encoded.length; offset += chunkSize) {
      values.push('j:' + encoded.slice(offset, offset + chunkSize));
    }
    while (values.length < fieldCount) values.push('');
    sheet.getRange(1, 1, 1, fieldCount).setValues([values]);
    SpreadsheetApp.flush();
    return { ok: true, revision: revision + 1, estimate: estimate };
  } finally {
    lock.releaseLock();
  }
}


function retinaEstimateMutation_(state, input) {
  var data = input.estimate || {};
  if (input.action === 'salesProjectCreate') {
    var name = typeof data.name === 'string' ? data.name.trim() : '';
    var address = typeof data.address === 'string' ? data.address.trim() : '';
    if (typeof data.id !== 'string' || !/^[0-9a-f-]{36}$/i.test(data.id) ||
        !name || name.length > 120 || address.length > 500)
      throw Error('Enter a project or person name and an optional address.');
    var saved = state.tables.find(function(row) { return row.id === data.id; });
    if (saved) {
      if (saved.recordType === 'project' && saved.name === name && (saved.address || '') === address) return saved;
      throw Error('This project identifier is already in use.');
    }
    var newProject = {id:data.id,name:name,address:address,kind:'Other project',recordType:'project',lines:[]};
    state.tables.push(newProject);
    return newProject;
  }

  if (input.action === 'invoiceIssue') {
    var issuedInvoice = (state.invoices || []).find(function(invoice) { return invoice.id === data.id; });
    if (!issuedInvoice || !issuedInvoice.gstMode || !(state.readyDispatches || []).some(function(order) { return order.invoiceId === issuedInvoice.id; }))
      throw Error('Select an invoice linked to a ready workshop order.');
    if (issuedInvoice.status !== 'Issued') {
      issuedInvoice.status = 'Issued';
      issuedInvoice.issuedAt = new Date().toISOString();
    }
    return issuedInvoice;
  }
  if (input.action === 'readyDispatch' || input.action === 'saveDispatchDetails') {
    state.sales = state.sales || [];
    var done = state.sales.find(function(row) { return row.readyId === data.id; });
    if (done) return done;
    var order = (state.readyDispatches || []).find(function(row) { return row.id === data.id; });
    if (!order) throw Error('This order is not ready for dispatch.');
    var isHandover = input.action === 'readyDispatch';
    if (isHandover && !order.dispatchDetails) throw Error('Complete the Ready for Dispatch register first.');
    var details = isHandover ? order.dispatchDetails : data;
    var recipient = String(details.recipient || '').trim();
    var transport = String(details.transport || '').trim();
    if (!recipient || !transport || recipient.length > 120 || transport.length > 120) throw Error('Enter the recipient and handover reference.');
    var documentRef = String(details.challan || '').trim();
    var invoice = (state.invoices || []).find(function(row) { return row.id === order.invoiceId; });
    if (order.invoiceId) {
      var received = invoice && (invoice.payments || []).reduce(function(total,row) { return total + row.cents; },invoice.advanceCents || 0);
      if (!invoice || invoice.status !== 'Issued' || !Number.isSafeInteger(invoice.totalCents) || received < invoice.totalCents)
        throw Error('Issue the invoice and record the full payment before dispatch.');
      documentRef = invoice.id;
    } else if (order.jobType !== 'Mock-up' || !documentRef || documentRef.length > 120) {
      throw Error('A delivery challan is required for a mock-up.');
    }
    if (state.sales.some(function(row) { return row.ref === documentRef; })) throw Error('This document is already in the dispatch register.');
    if (!isHandover) {
      var rack = String(data.rack || '').trim(), crate = String(data.crate || '').trim();
      var packages = Number(data.packages);
      if (!rack || rack.length > 120 || !crate || crate.length > 120 ||
          !Number.isSafeInteger(packages) || packages < 1 || packages > 100000)
        throw Error('Enter the rack, crate and number of packages.');
      order.dispatchDetails = {recipient:recipient,transport:transport,challan:invoice ? '' : documentRef,
        rack:rack,crate:crate,packages:packages,preparedAt:new Date().toISOString()};
      return order;
    }
    var dispatchId = 'DISP-' + String(state.sales.length + 1).padStart(4,'0');
    var now = new Date();
    var dispatch = Object.assign({},order,{id:dispatchId,readyId:order.id,date:Utilities.formatDate(now,'Asia/Kolkata','yyyy-MM-dd'),
      ref:documentRef,method:invoice ? 'Invoice' : 'Delivery Challan',recipient:recipient,transport:transport,dispatchedBy:input.email,dispatchedAt:now.toISOString()});
    state.sales.push(dispatch);
    state.readyDispatches = state.readyDispatches.filter(function(row) { return row.id !== order.id; });
    var sheet = (state.productionSheets || []).find(function(row) { return row.id === order.productionSheetId; });
    if (sheet) { sheet.status = 'Dispatched'; sheet.dispatchRef = documentRef; }
    if (invoice) { invoice.dispatchId = dispatchId; invoice.dispatchRef = documentRef; }
    return dispatch;
  }

  if (input.action === 'invoiceEdit' || input.action === 'invoicePayment') {
    var invoice = (state.invoices || []).find(function(row) { return row.id === data.id; });
    if (!invoice) throw Error('Invoice not found.');
    if (input.action === 'invoiceEdit') {
      if (Array.isArray(data.lines) && data.lines.length) {
        if (invoice.totalCents != null || (invoice.status && invoice.status !== 'Draft') || (invoice.payments || []).length)
          throw Error('Products can only be added to a draft invoice before payments are recorded.');
        if (invoice.subtotalCents !== data.expectedSubtotal) throw Error('Reload the invoice before adding products.');
        if (data.lines.length > 300) throw Error('Add up to 300 products at a time.');
        var addedCents = 0;
        var added = data.lines.map(function(line) {
          var sku = String(line.sku || '').trim().toUpperCase();
          var name = String(line.name || '').trim().slice(0,160);
          if (!sku || sku.length > 100 || !name || !Number.isSafeInteger(line.count) || line.count < 1 || line.count > 1000000 ||
              !Number.isSafeInteger(line.cents) || line.cents < 1 || line.cents > 100000000)
            throw Error('Each product needs a SKU, quantity and unit price.');
          addedCents += line.count * line.cents;
          return {code:sku,name:name,count:line.count,price:line.cents/100,billingOnly:true};
        });
        if (!Number.isSafeInteger(invoice.subtotalCents + addedCents)) throw Error('Invoice total is too large.');
        invoice.lines = invoice.lines.concat(added);
        invoice.subtotalCents += addedCents;
      }
      invoice.note = String(data.note || '').trim().slice(0,250);
      return invoice;
    }
    if (invoice.totalCents != null && invoice.status !== 'Issued') throw Error('Issue the invoice before recording payment.');
    invoice.payments = invoice.payments || [];
    var paymentRef = String(data.reference || '').trim();
    if (!paymentRef || paymentRef.length > 120 || !Number.isSafeInteger(data.cents) || data.cents < 1)
      throw Error('Enter a valid payment amount and reference.');
    var duplicate = invoice.payments.find(function(payment) { return payment.reference === paymentRef; });
    if (duplicate) {
      if (duplicate.cents !== data.cents) throw Error('This reference has already been recorded.');
      return invoice;
    }
    var received = invoice.payments.reduce(function(sum,payment) { return sum + payment.cents; },0);
    if (data.cents > (invoice.totalCents == null ? invoice.subtotalCents : invoice.totalCents) - invoice.advanceCents - received)
      throw Error('Payment exceeds the invoice balance.');
    invoice.payments.push({reference:paymentRef,cents:data.cents,method:data.method === 'Cash' ? 'Cash' : 'Bank',receivedAt:new Date().toISOString()});
    return invoice;
  }
  state.estimates = state.estimates || [];
  var existing = state.estimates.find(function(row) { return row.id === data.id; });
  if (input.action === 'estimateDelete') {
    if (!existing) return null;
    if (existing.payment || existing.salesOrder ||
        (state.invoices || []).some(function(row) { return row.estimateId === existing.id; }) ||
        (state.productionSheets || []).some(function(row) { return row.estimateId === existing.id; }))
      throw Error('This estimate is linked to a payment, invoice, or production order.');
    state.estimateSequence = nextRetinaEstimateSequence_(state) - 1;
    state.estimates = state.estimates.filter(function(row) { return row.id !== existing.id; });
    return null;
  }
  if (input.action === 'estimateSave' || input.action === 'estimateIssue' || input.action === 'estimateEdit') {
    if (input.action === 'estimateEdit' && (!existing || existing.versions && existing.versions.length)) throw Error('Only drafts can be edited without issuing a revision.');
    if (existing && existing.payment) throw Error('A released estimate cannot be revised.');
    if (existing && input.action === 'estimateSave') return existing;
    var versions = existing ? existing.versions || [] : [];
    if (input.action === 'estimateIssue' && data.revision !== versions.length) throw Error('Reload the current estimate before issuing a revision.');
    var name = String(data.name || '').trim();
    if (!/^[a-f0-9-]{36}$/i.test(data.id || '') || !name || name.length > 120 ||
        !Array.isArray(data.items) || !data.items.length || data.items.length > 300) throw Error('Enter a project name and up to 300 estimate lines.');
    var items = data.items.map(function(item) {
      var sku = String(item && item.sku || '').trim().toUpperCase();
      if (!sku || sku.length > 100 || !Number.isSafeInteger(item.count) || item.count < 1 || item.count > 1000000 ||
          !Number.isSafeInteger(item.cents) || item.cents < 1 || item.cents > 100000000) throw Error('Each estimate line needs a SKU, quantity and unit price.');
      var hsn = String(item.hsn || '').trim();
      if (!/^\d+$/.test(hsn) || hsn.length > 12) throw Error('Enter a numeric HSN for every estimate line.');
      var kind = item.kind === 'Linear' ? 'Linear' : 'Basic';
      if (kind === 'Linear' && (!Number.isSafeInteger(item.lengthMm) || item.lengthMm < 1 || item.lengthMm > 1000000))
        throw Error('Every linear line needs a valid cut length in millimetres.');
      var configuration = item.configuration ? ['housing','variant','led','driver','code'].reduce(function(result,key) {
        result[key] = String(item.configuration[key] || '').slice(0,100);
        return result;
      },{finished:item.configuration.finished === true}) : null;
      var specs = ['country','finish','ip','watts','beam','cct'].reduce(function(result,key) {
        var value = String(item.specs && item.specs[key] || '').slice(0,100);
        if (value) result[key] = value;
        return result;
      },{});
      return {sku:sku,name:String(item.name || "").slice(0,160),configuration:configuration,
        unit:item.unit === 'm' ? 'm' : 'pcs',hsn:hsn,variant:String(item.variant || '').slice(0,160),specs:specs,
        count:item.count,cents:item.cents,kind:kind,lengthMm:kind === 'Linear' ? item.lengthMm : null,
        sourceArticle:String(item.sourceArticle || '').slice(0,100),circuit:String(item.circuit || '').slice(0,100),
        floor:String(item.floor || '').slice(0,100),zone:String(item.zone || '').slice(0,100)};
    });
    var nextSequence = nextRetinaEstimateSequence_(state);
    var estimate = existing || {id:data.id,ref:'EST-' + String(nextSequence).padStart(4,'0'),versions:[]};
    var source = data.source || existing && existing.source || {};
    if (existing && existing.source && existing.source.projectId && source.projectId !== existing.source.projectId)
      throw Error('Use technical output from the same project when issuing a revision.');
    var gstMode = data.gstMode || existing && existing.gstMode || '';
    if (['local','interstate'].indexOf(gstMode) === -1) throw Error('Select within-state or outside-state GST treatment.');
    estimate.gstMode = gstMode;
    estimate.name = name;
    estimate.items = items;
    var localProjectId = String(source.localProjectId || existing && existing.source && existing.source.localProjectId || '').slice(0,100);
    if (localProjectId && !state.tables.some(function(row) { return row.id === localProjectId && (row.recordType === 'project' || ['Commercial','Residential','Hospitality','Other project'].indexOf(row.kind) !== -1); }))
      throw Error('Select an existing project.');
    estimate.source = {localProjectId:localProjectId,projectId:String(source.projectId || '').slice(0,100),projectCode:String(source.projectCode || '').slice(0,100),
      technicalVersion:String(source.technicalVersion || '').slice(0,100)};
    if (input.action === 'estimateIssue') {
      estimate.versions = versions;
      versions.push({version:versions.length+1,revision:versions.length,issuedAt:new Date().toISOString(),name:name,items:items,gstMode:gstMode,source:estimate.source});
    }
    if (!existing) { state.estimateSequence = nextSequence; state.estimates.push(estimate); }
    return estimate;
  }
  if (!existing) throw Error('Estimate not found.');
  if (existing.payment) return existing;
  var issued = (existing.versions || []).slice(-1)[0];
  if (!issued || issued.revision !== data.revision) throw Error('Issue and select the current revision before recording the advance.');
  var reference = String(data.reference || '').trim();
  var total = issued.items.reduce(function(sum,item) { return sum + item.count * item.cents; },0);
  if (!reference || reference.length > 100 || !Number.isSafeInteger(data.cents) || data.cents < 1 || data.cents > total)
    throw Error('Enter a reference and an advance between zero and the issued estimate total.');
  var priority = data.priority || 'Standard';
  if (['Standard','Urgent','Emergency'].indexOf(priority) === -1) throw Error('Select a valid production priority.');
  var priorityReason = String(data.priorityReason || '').trim();
  if (priorityReason.length > 120 || (priority !== 'Standard' && !priorityReason))
    throw Error('Enter a priority reason of up to 120 characters.');
  var now = new Date().toISOString();
  var route = issued.source.projectId || issued.source.technicalVersion ? 'Enlighten technical table' : 'Direct BOQ';
  var order = {ref:existing.ref.replace(/^EST-/, 'SO-'),releasedAt:now,priority:priority,
    priorityReason:priority === 'Standard' ? '' : priorityReason,route:route,estimateRevision:issued.revision};
  var project = issued.source.localProjectId && state.tables.find(function(row) { return row.id === issued.source.localProjectId; });
  if (!project && issued.source.projectId) project = state.tables.find(function(row) {
    return row.recordType === 'project' && row.enlightenProjectId === issued.source.projectId;
  });
  if (!project) {
    project = {id:Utilities.getUuid(),name:issued.name,kind:'Other project',recordType:'project',lines:[],
      enlightenProjectId:issued.source.projectId,estimateRef:existing.ref};
    state.tables.push(project);
  }
  state.productionSheets = state.productionSheets || [];
  (route === 'Direct BOQ' ? ['Direct'] : ['Basic','Linear']).forEach(function(kind) {
    var lines = [], pending = [];
    issued.items.filter(function(item) { return kind === 'Direct' || item.kind === kind; }).forEach(function(item) {
      var matches = state.menu.filter(function(product) {
        return String(product.code || '').trim().toUpperCase() === item.sku && Object.keys(product.recipe || {}).length &&
          (!item.lengthMm || product.linearLengthMm === item.lengthMm) &&
          (!item.configuration || product.configuration && ['housing','variant','led','driver','code'].every(function(key) {
            return String(product.configuration[key] || '') === item.configuration[key];
          }));
      });
      if (matches.length !== 1) { pending.push(item); return; }
      var product = matches[0];
      lines.push({id:Utilities.getUuid(),dish:product.id,name:product.name,group:product.group,code:item.sku,
        price:item.cents / 100,hsn:item.hsn,unit:item.unit,recipe:product.recipe,count:item.count,bomRevision:product.bomRevision,configuration:product.configuration,sourceBOM:product.sourceBOM || [],
        lengthMm:item.lengthMm,circuit:item.circuit,floor:item.floor,zone:item.zone});
    });
    if (!lines.length && !pending.length) return;
    state.productionSheets.push({id:Utilities.getUuid(),projectId:project.id,name:project.name,ref:existing.ref + '-R' + issued.revision + '-' + kind.toUpperCase(),
      estimateId:existing.id,estimateRevision:issued.revision,salesOrderRef:order.ref,kind:kind,lines:lines,pending:pending,status:'Draft',createdAt:now,paymentRequired:true});
  });
  existing.salesOrder = order;
  existing.payment = {reference:reference,cents:data.cents,receivedAt:now,revision:issued.revision};
  return existing;
}

function nextRetinaEstimateSequence_(state) {
  return (state.estimates || []).reduce(function(highest,row) {
    var match = /^EST-(\d+)$/i.exec(row.ref || '');
    return match ? Math.max(highest, Number(match[1])) : highest;
  },state.estimateSequence || 0) + 1;
}
