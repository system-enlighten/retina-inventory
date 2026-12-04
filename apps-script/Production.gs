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
  var salesMutation = ['estimateSave','estimateIssue','estimatePayment','estimateEdit', 'estimateDelete','invoiceEdit', 'invoiceIssue', 'readyDispatch', 'saveDispatchDetails', 'generalPurchaseRequest', 'generalPurchaseBill', 'purchaseOrderSave', 'purchaseOrderRelease', 'purchasePrepare', 'purchaseReceive', 'purchaseHistoryImport', 'purchaseHistoryLinkSku', 'purchaseHistoryDelete','invoicePayment','salesProjectCreate'].indexOf(input.action) !== -1;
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
  if (input.action === 'purchaseHistoryImport') return retinaImportPreviousPurchases_(state,data,input.email);
  if (input.action === 'purchaseHistoryLinkSku') return retinaLinkPreviousPurchaseSku_(state,data);
  if (input.action === 'purchaseHistoryDelete') return retinaDeletePreviousPurchase_(state,data);
  if (input.action === 'generalPurchaseBill') return retinaGeneralBill_(state,input);
  if (input.action === 'generalPurchaseRequest') return retinaGeneralRequest_(state,input);
  if (input.action === 'purchaseOrderSave' || input.action === 'purchaseOrderRelease') return retinaPurchaseOrder_(state,input);
  if (input.action === 'purchasePrepare') return retinaPreparePurchaseRows_(state,data.rows,input.email);
  if (input.action === 'purchaseReceive') {
    var pending = state.pendingPurchaseReceipts || [];
    var receipt = pending.find(function(row) { return row.id === data.id; });
    if (!receipt) {
      if (state.batches.some(function(batch) { return batch.id === data.id && batch.purchaseReceipt; })) return {received:0};
      throw Error('This purchase is not awaiting check-in.');
    }
    var posted = retinaReceivePurchaseRows_(state,[Object.assign({},receipt,{room:data.room,shelf:data.shelf})]);
    state.pendingPurchaseReceipts = pending.filter(function(row) { return row.id !== data.id; });
    return posted;
  }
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

function retinaReceivePurchaseRows_(state, rows) {
  if (!Array.isArray(rows) || !rows.length || rows.length > 100) throw Error('Save between 1 and 100 receipt rows.');
  var clean = function(value) { return String(value == null ? '' : value).trim(); };
  var datePattern = /^\d{4}-\d{2}-\d{2}$/;
  var validDate = function(date) {
    return datePattern.test(date) && !isNaN(Date.parse(date)) && new Date(date).toISOString().slice(0,10) === date;
  };
  var prepared = [];
  var ids = new Set();
  rows.forEach(function(row,index) {
    var prefix = 'Row ' + (index + 1) + ': ';
    var id = clean(row && row.id);
    if (!/^[a-z0-9-]{8,80}$/i.test(id) || ids.has(id)) throw Error(prefix + 'invalid receipt reference.');
    ids.add(id);
    var previous = state.batches.find(function(batch) { return batch.id === id && batch.purchaseReceipt; });
    if (previous) return;
    var sku = clean(row.sku).toUpperCase();
    var item = state.ingredients.find(function(entry) { return String(entry.id).toUpperCase() === sku; });
    if (!item) throw Error(prefix + 'select a Retina SKU from Database.');
    var received = clean(row.received), invoiceDate = clean(row.invoiceDate);
    var room = clean(row.room), shelf = clean(row.shelf), invoice = clean(row.invoice);
    var supplier = clean(row.supplier), lot = clean(row.lot), description = clean(row.description);
    var qty = Number(row.qty), condition = clean(row.condition);
    var rawCost = clean(row.cost), cost = rawCost === '' ? null : Number(rawCost);
    if (!validDate(received) || (invoiceDate && !validDate(invoiceDate))) throw Error(prefix + 'enter a valid date.');
    if (!room || !shelf || [room,shelf,invoice,supplier,lot,description].some(function(v) { return v.length > 250; }))
      throw Error(prefix + 'enter rack and crate, and keep text within 250 characters.');
    var scale = /^(meter|metre|m|kg)s?$/i.test(item.unit) ? 1000 : 1;
    if (!Number.isFinite(qty) || qty <= 0 || qty > 1000000 || Math.abs(qty*scale-Math.round(qty*scale)) > 0.00001)
      throw Error(prefix + 'quantity does not match the stock unit.');
    if (cost !== null && (!Number.isFinite(cost) || cost < 0 || cost > 100000000 ||
        Math.abs(cost*100-Math.round(cost*100)) > 0.00001)) throw Error(prefix + 'enter a valid unit cost.');
    if (['New','Used','Damaged'].indexOf(condition) === -1) throw Error(prefix + 'select a condition.');
    var expiry = new Date(Date.parse(received) + (Number(item.life) || 365) * 86400000).toISOString().slice(0,10);
    var batch = {id:id,ingredient:item.id,received:received,expiry:expiry,receivedQty:qty,left:qty,supplier:supplier,
      lot:lot,condition:condition,unitCost:cost,room:room,shelf:shelf,purchaseReceipt:{invoice:invoice,invoiceDate:invoiceDate,description:description,po:clean(row.po),attachment:clean(row.attachment),checkedBy:clean(row.checkedBy)}};
    prepared.push({batch:batch,movement:{date:received,name:item.name+' ('+item.id+')',unit:item.unit,qty:qty,
      reason:'Purchase received' + (invoice ? ' · ' + invoice : ''),location:room+' · '+shelf}});
  });
  prepared.forEach(function(entry) { state.batches.push(entry.batch); state.activity.push(entry.movement); });
  return {received:prepared.length};
}


function retinaPreparePurchaseRows_(state, rows, email) {
    if (!Array.isArray(rows) || !rows.length || rows.length > 100) throw Error('Send between 1 and 100 purchase rows.');
    var pending = state.pendingPurchaseReceipts || [];
    var processed = new Set(pending.map(function(row) { return row.id; }));
    state.batches.forEach(function(batch) { processed.add(batch.id); });
    var fresh = rows.filter(function(row) { return !processed.has(row && row.id); }).map(function(row,index) {
      var po = String(row && row.po || '').trim(), invoice = String(row && row.invoice || '').trim();
      var link = String(row && row.attachment || '').trim();
      if (!po || !invoice || !String(row.supplier || '').trim() || !String(row.description || '').trim() || row.verified !== true)
        throw Error('Row ' + (index+1) + ': enter supplier, invoice, billed description and PO, then tick PO Checked.');
      if (po.length > 120 || (link && (!/^https?:\/\//i.test(link) || link.length > 2048)))
        throw Error('Enter a valid purchase order reference and attachment link.');
      return {id:row.id,sku:String(row.sku || '').trim(),received:row.received,invoiceDate:row.invoiceDate,
        invoice:invoice,po:po,attachment:link,description:row.description,supplier:row.supplier,
        qty:row.qty,cost:row.cost,condition:row.condition,lot:row.lot,
        room:row.room || '',shelf:row.shelf || '',checkedBy:String(email || ''),checkedAt:new Date().toISOString()};
    });
    if (!fresh.length) return {queued:0};
    var validationState = {ingredients:state.ingredients,batches:[],activity:[]};
    retinaReceivePurchaseRows_(validationState,fresh.map(function(row) {
      return Object.assign({},row,{room:row.room || 'Pending',shelf:row.shelf || 'Pending'});
    }));
    var submitted = new Map();
    fresh.forEach(function(row) {
      var po = (state.purchaseOrders || []).find(function(order) { return order.ref.toUpperCase() === row.po.toUpperCase(); });
      if (!po) return;
      if (po.status !== 'Released') throw Error('Release ' + po.ref + ' before sending its purchase for check-in.');
      if (po.supplier.trim().toUpperCase() !== String(row.supplier).trim().toUpperCase()) throw Error('Supplier does not match ' + po.ref + '.');
      var sku = row.sku.toUpperCase();
      var line = po.lines.find(function(item) { return item.sku.toUpperCase() === sku; });
      if (!line) throw Error('SKU ' + sku + ' is not on ' + po.ref + '.');
      var already = state.batches.reduce(function(total,batch) {
        return total + (String(batch.purchaseReceipt && batch.purchaseReceipt.po || '').toUpperCase() === po.ref && batch.ingredient.toUpperCase() === sku ? batch.receivedQty : 0);
      },0);
      var booked = pending.reduce(function(total,p) {
        return total + (p.po.toUpperCase() === po.ref && p.sku.toUpperCase() === sku ? Number(p.qty) : 0);
      },0);
      var key = po.ref + '|' + sku;
      var requested = (submitted.get(key) || 0) + Number(row.qty);
      if (already + booked + requested > line.qty + 0.000001) throw Error('Receipt exceeds the outstanding PO quantity for ' + sku + '.');
      submitted.set(key,requested);
      row.po = po.ref;
    });
    state.pendingPurchaseReceipts = pending.concat(fresh);
    return {queued:fresh.length};
  }

function retinaPurchaseOrder_(state, input) {
  var data = input.estimate || {};
  var orders = state.purchaseOrders || [];
  var clean = function(value) { return String(value == null ? '' : value).trim(); };
  var id = clean(data.id);
  if (!/^[a-z0-9-]{8,80}$/i.test(id)) throw Error('Invalid purchase order reference.');
  var existing = orders.find(function(order) { return order.id === id; });
  if (input.action === 'purchaseOrderRelease') {
    if (!existing) throw Error('Purchase order not found.');
    if (existing.status === 'Released') return existing;
    existing.status = 'Released';
    var request = (state.generalPurchaseRequests || []).find(function(row) { return row.id === existing.requestId; });
    if (request) request.status = 'PO released';
    existing.releasedAt = new Date().toISOString();
    existing.releasedBy = input.email;
    return existing;
  }
  if (existing && existing.status === 'Released') throw Error('A released purchase order cannot be edited.');
  var supplier = clean(data.supplier), currency = clean(data.currency).toUpperCase();
  var delivery = clean(data.delivery), note = clean(data.note);
  if (!supplier || supplier.length > 160 || !/^[A-Z]{3}$/.test(currency) || delivery.length > 250 || note.length > 500)
    throw Error('Enter a supplier and a valid currency.');
  if (!Array.isArray(data.lines) || data.lines.length < 1 || data.lines.length > 100)
    throw Error('Add between 1 and 100 products or components.');
  var requestId = clean(data.requestId || (existing && existing.requestId));
  var request = requestId && (state.generalPurchaseRequests || []).find(function(row) { return row.id === requestId; });
  if (requestId && (!request || (request.orderId && request.orderId !== id))) throw Error('This request already has a purchase order or is unavailable.');
  if (request && data.lines.length !== 1) throw Error('A general request purchase order contains its requested item.');
  var seen = new Set();
  var lines = data.lines.map(function(line) {
    var sku = clean(line.sku).toUpperCase(), qty = Number(line.qty), cents = Number(line.cents);
    var item = state.ingredients.find(function(row) { return clean(row.id).toUpperCase() === sku; });
    if (request && !sku) item={id:'',name:request.name,unit:request.unit};
    if (!item || seen.has(sku)) throw Error('Each stock item must have a unique Retina stock SKU.');
    seen.add(sku);
    var scale = request || /^(meter|metre|m|kg)s?$/i.test(item.unit) ? 1000 : 1;
    if (!Number.isFinite(qty) || qty <= 0 || qty > 1000000 || Math.abs(qty*scale-Math.round(qty*scale)) > 0.00001 ||
        !Number.isSafeInteger(cents) || cents < 0 || cents > 100000000)
      throw Error('Enter a valid quantity and unit cost for ' + sku + '.');
    var hsn = clean(line.hsn || item.hsn), supplierSku = clean(line.supplierSku);
    if ((hsn && !/^\d{1,12}$/.test(hsn)) || supplierSku.length > 120)
      throw Error('Check the HSN and supplier article for ' + sku + '.');
    return {sku:item.id,name:item.name,unit:item.unit,qty:qty,cents:cents,hsn:hsn,supplierSku:supplierSku};
  });
  var seq = state.purchaseOrderSequence || 0;
  var order = existing || {id:id,ref:'PO-'+String(++seq).padStart(5,'0'),status:'Draft',createdAt:new Date().toISOString(),createdBy:input.email};
  Object.assign(order,{supplier:supplier,currency:currency,delivery:delivery,note:note,lines:lines,requestId:requestId});
  if(request) { request.orderId=id; request.orderRef=order.ref; request.status='PO draft'; }
  if (!existing) { orders.push(order); state.purchaseOrderSequence = seq; }
  state.purchaseOrders = orders;
  return order;
}

function retinaGeneralRequest_(state,input) {
  var data = input.estimate || {};
  var list = state.generalPurchaseRequests || [];
  var id = String(data.id || '').trim(), name = String(data.name || '').trim();
  var category = String(data.category || '').trim(), notes = String(data.notes || '').trim();
  var qty = Number(data.qty), unit = String(data.unit || '').trim();
  var existing = list.find(function(row) { return row.id === id; });
  if (existing) return existing;
  if (!/^[a-z0-9-]{8,80}$/i.test(id) || !name || name.length > 160 ||
      ['Office supplies','Tools','Services','Other general purchase'].indexOf(category) < 0 ||
      !Number.isFinite(qty) || qty <= 0 || qty > 1000000 || !unit || unit.length > 24 || notes.length > 500)
    throw Error('Enter the item name, category, quantity and unit.');
  var ref = 'PRQ-' + String(list.length+1).padStart(5,'0');
  var record = {id:id,ref:ref,name:name,category:category,qty:qty,unit:unit,notes:notes,
    status:'Requested',createdAt:new Date().toISOString(),createdBy:input.email};
  list.push(record);
  state.generalPurchaseRequests = list;
  return record;
}

function retinaGeneralBill_(state,input) {
  var data=input.estimate || {};
  var request=(state.generalPurchaseRequests || []).find(function(row){return row.id===data.id;});
  var order=request && (state.purchaseOrders || []).find(function(po){return po.id===request.orderId;});
  if(!order || order.status!=='Released')throw Error('Release the purchase order before recording its supplier bill.');
  var invoice=String(data.invoice || '').trim(), date=String(data.date || '').trim();
  var attachment=String(data.attachment || '').trim(), cents=Number(data.cents);
  if(!invoice || invoice.length>120 || !/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(Date.parse(date)) ||
      new Date(date).toISOString().slice(0,10)!==date || !Number.isSafeInteger(cents) || cents<0 || cents>100000000 ||
      attachment && (!/^https:\/\/[^\s]+$/i.test(attachment) || attachment.length>2048))
    throw Error('Enter a valid supplier invoice number, date, and unit price.');
  if(request.bill) {
    if(request.bill.invoice===invoice && request.bill.date===date && request.bill.price===cents/100) return request;
    throw Error('A supplier bill has already been recorded for this request.');
  }
  request.bill={name:request.name,invoice:invoice,date:date,supplier:order.supplier,
    price:cents/100,currency:order.currency,unit:request.unit,attachment:attachment,recordedBy:input.email};
  request.status='Bill recorded';
  return request;
}

function retinaBuildCatalogMap_(catalogItems) {
  var map = new Map();
  if (!Array.isArray(catalogItems)) return map;
  var clean = function(value) { return String(value == null ? '' : value).trim(); };
  catalogItems.slice(0,250).forEach(function(item) {
    var id = clean(item && item.id).slice(0,100);
    var name = clean(item && item.name).slice(0,160);
    if (!id || !name) return;
    var image = clean(item.image).slice(0,500);
    if (image && !/^(https?:\/\/|\/production\/|data:image\/)/i.test(image)) image = '';
    map.set(id.toUpperCase(),{
      id:id,
      name:name,
      group:clean(item.group || 'Housing').slice(0,60) || 'Housing',
      image:image,
      unit:clean(item.unit || 'piece').slice(0,24) || 'piece'
    });
  });
  return map;
}

function retinaEnsureIngredient_(state, sku, catalogMap) {
  var key = String(sku || '').trim().toUpperCase();
  if (!key) return null;
  state.ingredients = state.ingredients || [];
  var existing = state.ingredients.find(function(row) { return String(row.id || '').trim().toUpperCase() === key; });
  if (existing) return existing;
  var cat = catalogMap && catalogMap.get(key);
  if (!cat) return null;
  var created = {id:cat.id,name:cat.name,group:cat.group,image:cat.image,unit:cat.unit || 'piece',min:0,life:365};
  state.ingredients.push(created);
  return created;
}

function retinaImportPreviousPurchases_(state, data, email) {
  var rows = data && data.rows;
  if (!Array.isArray(rows) || !rows.length || rows.length > 250) throw Error('Upload between 1 and 250 purchase rows per batch.');
  var clean = function(value) { return String(value == null ? '' : value).trim(); };
  var datePattern = /^\d{4}-\d{2}-\d{2}$/;
  var validDate = function(value) {
    return datePattern.test(value) && !isNaN(Date.parse(value)) && new Date(value).toISOString().slice(0,10) === value;
  };
  var catalogMap = retinaBuildCatalogMap_(data.catalogItems);
  var existingList = state.previousPurchases || [];
  var seen = new Set(existingList.map(function(row) { return row.id; }));
  var fresh = [];
  var now = new Date().toISOString();
  rows.forEach(function(row,index) {
    var prefix = 'Row ' + (index + 1) + ': ';
    var id = clean(row && row.id);
    if (!/^[a-z0-9-]{8,80}$/i.test(id)) throw Error(prefix + 'invalid upload reference.');
    if (seen.has(id)) return;
    seen.add(id);
    var description = clean(row.description);
    var supplier = clean(row.supplier);
    var invoice = clean(row.invoice);
    if (!description || !supplier || !invoice ||
        description.length > 250 || supplier.length > 250 || invoice.length > 250) {
      throw Error(prefix + 'enter billed description, supplier, and invoice number (within 250 characters).');
    }
    var invoiceDate = clean(row.invoiceDate);
    var received = clean(row.received) || invoiceDate;
    if (!invoiceDate && validDate(received)) invoiceDate = received;
    if (!validDate(invoiceDate) || !validDate(received)) throw Error(prefix + 'enter a valid invoice or received date (YYYY-MM-DD).');
    var po = clean(row.po).slice(0,120);
    var attachment = clean(row.attachment);
    if (attachment && (!/^https?:\/\//i.test(attachment) || attachment.length > 2048))
      throw Error(prefix + 'enter a valid HTTP or HTTPS attachment link.');
    var qty = Number(row.qty);
    if (!Number.isFinite(qty) || qty <= 0 || qty > 1000000 || Math.abs(qty * 1000 - Math.round(qty * 1000)) > 0.00001)
      throw Error(prefix + 'enter a positive quantity.');
    var rawCost = row.cost == null ? '' : String(row.cost).trim();
    var cost = rawCost === '' ? null : Number(rawCost);
    if (cost !== null && (!Number.isFinite(cost) || cost < 0 || cost > 100000000 || Math.abs(cost * 100 - Math.round(cost * 100)) > 0.0001))
      throw Error(prefix + 'enter a valid unit cost.');
    var rawSku = clean(row.sku).toUpperCase();
    var linked = null;
    if (rawSku) {
      linked = retinaEnsureIngredient_(state, rawSku, catalogMap);
      if (!linked) throw Error(prefix + 'Retina SKU "' + rawSku + '" was not found.');
    }
    var unit = clean(row.unit).slice(0,24) || (linked && linked.unit) || 'piece';
    var condition = clean(row.condition) || 'New';
    if (['New','Used','Damaged'].indexOf(condition) === -1) throw Error(prefix + 'select a valid condition (New, Used, or Damaged).');
    var kind = (data.kind === 'General' || row.kind === 'General') ? 'General' : 'Component';
    fresh.push({
      id:id,
      sku:linked ? linked.id : '',
      description:description,
      supplier:supplier,
      invoice:invoice,
      po:po,
      attachment:attachment,
      invoiceDate:invoiceDate,
      received:received,
      qty:qty,
      unit:unit,
      cost:cost,
      room:clean(row.room).slice(0,250),
      shelf:clean(row.shelf).slice(0,250),
      condition:condition,
      lot:clean(row.lot).slice(0,250),
      purchaseType:clean(row.purchaseType || 'Local').slice(0,40),
      kind:kind,
      uploadedBy:String(email || ''),
      uploadedAt:now
    });
  });
  state.previousPurchases = existingList.concat(fresh);
  return { imported:fresh.length, total:state.previousPurchases.length };
}

function retinaLinkPreviousPurchaseSku_(state, data) {
  var ids = data && data.ids;
  if (!Array.isArray(ids) || !ids.length || ids.length > 250) throw Error('Select at least one uploaded purchase row to link.');
  var clean = function(value) { return String(value == null ? '' : value).trim(); };
  var rawSku = clean(data.sku).toUpperCase();
  var catalogMap = retinaBuildCatalogMap_(data.catalogItems || (data.catalogItem ? [data.catalogItem] : []));
  var item = null;
  if (rawSku) {
    item = retinaEnsureIngredient_(state, rawSku, catalogMap);
    if (!item) throw Error('Retina SKU "' + rawSku + '" was not found.');
  }
  var target = new Set(ids.map(clean));
  var updated = 0;
  (state.previousPurchases || []).forEach(function(row) {
    if (!target.has(row.id)) return;
    row.sku = item ? item.id : '';
    if (item && (!row.unit || row.unit === 'piece')) row.unit = item.unit || row.unit;
    updated++;
  });
  if (!updated) throw Error('No matching uploaded purchase rows were found.');
  return { updated:updated, sku:item ? item.id : '' };
}

function retinaDeletePreviousPurchase_(state, data) {
  var id = String(data && data.id || '').trim();
  if (!id) throw Error('Select an uploaded purchase row to remove.');
  var list = state.previousPurchases || [];
  var target = list.find(function(row) { return row.id === id; });
  if (!target) return { deleted:null };
  if (data.generalOnly && target.kind !== 'General') throw Error('Accounts can only remove general purchase records.');
  state.previousPurchases = list.filter(function(row) { return row.id !== id; });
  return { deleted:id };
}
