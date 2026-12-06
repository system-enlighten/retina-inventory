/**
 * The production register has its own worksheet. Both the revision and all
 * data chunks are committed in one range write with the script lock held.
 */
function retinaSideSheetConfigs_() {
  return [
    { sheetName: 'Retina Previous Purchases', keys: ['previousPurchases'] },
    { sheetName: 'Retina Sales & Billing', keys: ['estimates', 'invoices', 'readyDispatches', 'pickups', 'sales'] },
    { sheetName: 'Retina Production & Purchase', keys: ['productionSheets', 'productionPurchaseRequests', 'purchaseOrders', 'pendingPurchaseReceipts', 'warehouseFgInbox'] },
    { sheetName: 'Retina Product Catalogue', keys: ['productFamilies', 'fittingLinks'] }
  ];
}

function retinaReadChunkedSheet_(spreadsheet, sheetName, schema, fieldCount) {
  var sheet = spreadsheet.getSheetByName(sheetName);
  if (!sheet) return null;
  var row = sheet.getRange(1, 1, 1, Math.min(fieldCount, sheet.getMaxColumns())).getValues()[0];
  var hasData = row.some(function(cell) { return cell !== ''; });
  if (!hasData) return null;
  if (row[0] !== schema || !Number.isSafeInteger(row[1]) || row[1] < 1) {
    throw Error(sheetName + ' worksheet has an unrecognized format.');
  }
  var chunks = row.slice(3).filter(function(cell) { return cell !== ''; });
  if (!chunks.length || chunks.some(function(chunk) { return typeof chunk !== 'string' || chunk.slice(0, 2) !== 'j:'; })) {
    throw Error(sheetName + ' worksheet data could not be read.');
  }
  var joined = chunks.map(function(chunk) { return chunk.slice(2); }).join('');
  return { revision: row[1], data: JSON.parse(Utilities.newBlob(Utilities.base64Decode(joined)).getDataAsString('UTF-8')) };
}

function retinaWriteChunkedSheet_(spreadsheet, sheetName, schema, revision, data, chunkSize, fieldCount) {
  var encoded = Utilities.base64Encode(JSON.stringify(data), Utilities.Charset.UTF_8);
  if (encoded.length > chunkSize * (fieldCount - 3)) {
    throw Error(sheetName + ' exceeds the cloud storage limit.');
  }
  var sheet = spreadsheet.getSheetByName(sheetName);
  if (!sheet) sheet = spreadsheet.insertSheet(sheetName);
  var width = sheet.getMaxColumns();
  if (width < fieldCount) sheet.insertColumnsAfter(width, fieldCount - width);
  var values = [schema, revision, new Date()];
  for (var offset = 0; offset < encoded.length; offset += chunkSize) {
    values.push('j:' + encoded.slice(offset, offset + chunkSize));
  }
  while (values.length < fieldCount) values.push('');
  sheet.getRange(1, 1, 1, fieldCount).setValues([values]);
}

function productionRegister_(input) {
  var sheetName = 'Retina Production Register';
  var schema = 'RETINA_PRODUCTION_V1';
  var chunkSize = 40000;
  var chunkCount = 30;
  var fieldCount = 3 + chunkCount;
  var salesMutation = ['estimateSave','estimateIssue','estimatePayment','estimateEdit', 'estimateDelete','invoiceGenerate','invoiceEdit', 'invoiceIssue', 'invoiceFollowUp', 'fgCheckIn', 'readyDispatch', 'saveDispatchDetails', 'pickupUpdate', 'generalPurchaseRequest', 'generalPurchaseBill', 'purchaseOrderSave', 'purchaseOrderRelease', 'purchasePrepare', 'purchaseReceive', 'purchaseHistoryImport', 'purchaseHistoryLinkSku', 'purchaseHistoryDelete','invoicePayment','salesProjectCreate'].indexOf(input.action) !== -1;
  var isSave = input.action === 'productionSave' || salesMutation;
  var stateToSave = null;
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
    stateToSave = Object.assign({}, state);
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
    var sideConfigs = retinaSideSheetConfigs_();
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
      if (current) {
        sideConfigs.forEach(function(cfg) {
          var side = retinaReadChunkedSheet_(spreadsheet, cfg.sheetName, schema, fieldCount);
          if (side && side.data && typeof side.data === 'object') {
            cfg.keys.forEach(function(k) {
              if (side.data[k] !== undefined) current[k] = side.data[k];
            });
          }
        });
      }
      if (!salesMutation) return { ok: true, revision: revision, state: current };
      if (!current) current = {name:'Retina Lighting Systems',currency:'INR',tables:[],ingredients:[],batches:[],menu:[],kots:[],sales:[],activity:[]};
      var estimate = retinaEstimateMutation_(current, input);
      stateToSave = Object.assign({}, current);
    } else if (input.revision !== revision) {
      return { ok: false, conflict: true, error: 'A newer production revision is already saved.' };
    }
    var nextRevision = revision + 1;
    sideConfigs.forEach(function(cfg) {
      var bucket = {};
      var hasBucketData = false;
      cfg.keys.forEach(function(k) {
        if (stateToSave[k] !== undefined) {
          bucket[k] = stateToSave[k];
          if (!Array.isArray(stateToSave[k]) || stateToSave[k].length) hasBucketData = true;
          delete stateToSave[k];
        }
      });
      if (hasBucketData || spreadsheet.getSheetByName(cfg.sheetName)) {
        retinaWriteChunkedSheet_(spreadsheet, cfg.sheetName, schema, nextRevision, bucket, chunkSize, fieldCount);
      }
    });
    retinaWriteChunkedSheet_(spreadsheet, sheetName, schema, nextRevision, stateToSave, chunkSize, fieldCount);
    SpreadsheetApp.flush();
    return { ok: true, revision: nextRevision, estimate: estimate };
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
    if (data.previousPurchaseId) {
      var prev = (state.previousPurchases || []).find(function(row) { return row.id === data.previousPurchaseId; });
      if (!prev) throw Error('Uploaded purchase row not found.');
      if (prev.checkedInAt || state.batches.some(function(batch) { return batch.id === prev.id && batch.purchaseReceipt; })) {
        return {received:0};
      }
      if (!String(prev.sku || '').trim()) throw Error('Link a Retina SKU to this purchase row before check-in.');
      var cleanStr = function(v) { return String(v == null ? '' : v).trim(); };
      var receivedDate = cleanStr(data.received) || prev.received || prev.invoiceDate || Utilities.formatDate(new Date(), 'Asia/Kolkata', 'yyyy-MM-dd');
      var postedPrev = retinaReceivePurchaseRows_(state, [{
        id: prev.id,
        sku: prev.sku,
        description: prev.description || prev.sku,
        supplier: prev.supplier || '',
        invoice: prev.invoice || '',
        invoiceDate: prev.invoiceDate || '',
        po: prev.po || '',
        attachment: prev.attachment || '',
        received: receivedDate,
        qty: data.qty || prev.qty,
        cost: prev.cost == null ? '' : String(Math.round(Number(prev.cost) * 100) / 100),
        room: data.room,
        shelf: data.shelf,
        condition: data.condition || prev.condition || 'New',
        lot: data.lot || prev.lot || '',
        checkedBy: input.email
      }]);
      prev.checkedInAt = new Date().toISOString();
      prev.checkedInBy = input.email;
      prev.checkedInLocation = cleanStr(data.room) + ' · ' + cleanStr(data.shelf);
      retinaRefreshPurchaseRequestStatuses_(state);
      return postedPrev;
    }
    var receipt = pending.find(function(row) { return row.id === data.id; });
    if (!receipt) {
      if (state.batches.some(function(batch) { return batch.id === data.id && batch.purchaseReceipt; })) return {received:0};
      throw Error('This purchase is not awaiting check-in.');
    }
    var posted = retinaReceivePurchaseRows_(state,[Object.assign({},receipt,{room:data.room,shelf:data.shelf})]);
    state.pendingPurchaseReceipts = pending.filter(function(row) { return row.id !== data.id; });
    retinaRefreshPurchaseRequestStatuses_(state);
    return posted;
  }
  if (input.action === 'fgCheckIn') return retinaFgCheckIn_(state, data, input.email);
  if (input.action === 'invoiceGenerate') return retinaInvoiceGenerate_(state, data, input.email);
  if (input.action === 'invoiceFollowUp') return retinaInvoiceFollowUp_(state, data, input.email);
  if (input.action === 'pickupUpdate') return retinaPickupUpdate_(state, data, input.email);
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
      issuedInvoice.issuedBy = input.email;
    }
    retinaMaybeCreatePickupRequest_(state, issuedInvoice, input.email);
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
    var pickup = (state.pickups || []).find(function(row) { return row.readyDispatchId === order.id && row.status === 'Pickup Requested'; });
    if (pickup) {
      pickup.status = 'Picked Up';
      pickup.pickedUpAt = now.toISOString();
      pickup.pickedUpBy = input.email;
      pickup.transporter = transport;
      pickup.recipient = recipient;
      pickup.dispatchId = dispatchId;
      (pickup.history = pickup.history || []).push({at:now.toISOString(),by:input.email,type:'Picked Up',note:transport + ' · ' + recipient});
    }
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
    invoice.payments.push({reference:paymentRef,cents:data.cents,method:data.method === 'Cash' ? 'Cash' : 'Bank',receivedAt:new Date().toISOString(),recordedBy:input.email});
    retinaMaybeCreatePickupRequest_(state, invoice, input.email);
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
    fresh.forEach(function(row) {
      if (!row.po) return;
      var matchedPo = (state.purchaseOrders || []).find(function(order) { return order.ref === row.po; });
      if (!matchedPo || !Array.isArray(matchedPo.prRefs)) return;
      (state.productionPurchaseRequests || []).forEach(function(pr) {
        if (matchedPo.prRefs.indexOf(pr.ref) !== -1 && pr.status !== 'Material Available') {
          pr.status = 'Awaiting Warehouse Check-in';
        }
      });
    });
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
    if (Array.isArray(existing.prRefs) && existing.prRefs.length) {
      (state.productionPurchaseRequests || []).forEach(function(pr) {
        if (existing.prRefs.indexOf(pr.ref) !== -1) pr.status = 'PO Released';
      });
    }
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
  var prRefs = Array.isArray(data.prRefs) ? data.prRefs.map(clean).filter(Boolean).slice(0,50)
    : (existing && Array.isArray(existing.prRefs) ? existing.prRefs : []);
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
  Object.assign(order,{supplier:supplier,currency:currency,delivery:delivery,note:note,lines:lines,requestId:requestId,prRefs:prRefs});
  if(request) { request.orderId=id; request.orderRef=order.ref; request.status='PO draft'; }
  if (prRefs.length) {
    (state.productionPurchaseRequests || []).forEach(function(pr) {
      if (prRefs.indexOf(pr.ref) !== -1) {
        pr.poId = id;
        pr.poRef = order.ref;
        pr.status = 'PO Draft';
      }
    });
  }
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
  var clean = function(value) { return String(value == null ? '' : value).trim(); };
  var ids = Array.isArray(data && data.ids) ? data.ids.map(clean).filter(Boolean).slice(0, 500) : [];
  if (!ids.length && data && data.id) ids = [clean(data.id)];
  if (!ids.length) throw Error('Select at least one uploaded purchase row to remove.');
  var list = state.previousPurchases || [];
  var removeSet = new Set(ids);
  if (data && data.generalOnly) {
    var blocked = list.some(function(row) { return removeSet.has(row.id) && row.kind !== 'General'; });
    if (blocked) throw Error('Accounts can only remove general purchase records.');
  }
  var before = list.length;
  state.previousPurchases = list.filter(function(row) { return !removeSet.has(row.id); });
  return { deleted: before - state.previousPurchases.length, ids: ids };
}

function retinaRefreshPurchaseRequestStatuses_(state) {
  var available = new Map();
  (state.batches || []).forEach(function(batch) {
    if (batch.left > 0 && batch.condition !== 'Damaged') {
      var k = String(batch.ingredient || '').trim().toUpperCase();
      available.set(k, (available.get(k) || 0) + Number(batch.left || 0));
    }
  });
  (state.productionPurchaseRequests || []).forEach(function(pr) {
    var covered = (pr.lines || []).every(function(line) {
      var k = String(line.sku || '').trim().toUpperCase();
      return (available.get(k) || 0) >= Number(line.qty || 0) - 0.000001;
    });
    if (covered) pr.status = 'Material Available';
  });
}

function retinaGstTotals_(items, mode) {
  var groups = {};
  (items || []).forEach(function(item) {
    var key = item.hsn || 'HSN pending';
    groups[key] = (groups[key] || 0) + Math.round(Number(item.cents || 0) * Number(item.count || 0));
  });
  var rates = mode === 'local' ? [9, 9] : [18];
  var subtotal = 0, taxTotal = 0;
  Object.keys(groups).forEach(function(key) {
    var taxable = groups[key];
    subtotal += taxable;
    rates.forEach(function(rate) { taxTotal += Math.round(taxable * rate / 100); });
  });
  return { subtotal:subtotal, total:subtotal + taxTotal };
}

function retinaFgCheckIn_(state, data, email) {
  var inbox = state.warehouseFgInbox || [];
  var item = inbox.find(function(row) { return row.id === data.id; });
  if (!item) {
    var existing = (state.readyDispatches || []).find(function(row) { return row.id === data.id; });
    if (existing) return existing;
    throw Error('Finished goods handover is not awaiting Warehouse check-in.');
  }
  var clean = function(value) { return String(value == null ? '' : value).trim(); };
  var rack = clean(data.rack), crate = clean(data.crate);
  var packages = Number(data.packages || 1);
  if (!rack || rack.length > 120 || !crate || crate.length > 120 ||
      !Number.isSafeInteger(packages) || packages < 1 || packages > 100000) {
    throw Error('Enter FG Rack No., Crate / Carton No., and package count.');
  }
  var now = new Date().toISOString();
  var ready = Object.assign({}, item, {
    fgRack: rack,
    fgCrate: crate,
    fgPackages: packages,
    fgCheckedInBy: email,
    fgCheckedInAt: now,
    dispatchDetails: {
      rack: rack,
      crate: crate,
      packages: packages,
      recipient: clean(data.recipient).slice(0,120),
      transport: clean(data.transport).slice(0,120),
      challan: '',
      preparedAt: now
    }
  });
  state.readyDispatches = (state.readyDispatches || []).concat([ready]);
  state.warehouseFgInbox = inbox.filter(function(row) { return row.id !== data.id; });
  var sheet = (state.productionSheets || []).find(function(row) { return row.id === ready.productionSheetId; });
  if (sheet) {
    sheet.status = 'Ready for dispatch';
    sheet.fgCheckedInAt = now;
  }
  return ready;
}

function retinaInvoiceGenerate_(state, data, email) {
  var readyId = String(data && (data.readyId || data.id) || '').trim();
  var order = (state.readyDispatches || []).find(function(row) { return row.id === readyId; });
  if (!order) throw Error('Select a Ready for Dispatch order first.');
  state.invoices = state.invoices || [];
  if (order.invoiceId) {
    var existingInv = state.invoices.find(function(inv) { return inv.id === order.invoiceId; });
    if (existingInv) return existingInv;
  }
  if (order.jobType === 'Mock-up') throw Error('Mock-up orders use a Delivery Challan instead of a Tax Invoice.');
  var sheet = (state.productionSheets || []).find(function(row) { return row.id === order.productionSheetId; });
  var estimate = (state.estimates || []).find(function(row) { return row.id === (sheet && sheet.estimateId || order.estimateId); });
  var issued = estimate && (estimate.versions || []).find(function(v) { return v.revision === (sheet ? sheet.estimateRevision : estimate.payment && estimate.payment.revision); });
  if (!estimate || !estimate.payment || !issued || !issued.gstMode) {
    throw Error('An issued sales order with advance payment and GST treatment is required to generate an invoice.');
  }
  var items = (order.lines || []).map(function(line) {
    var sourceMatch = issued.items.find(function(item) {
      return item.sku === line.code && (item.circuit || '') === (line.circuit || '');
    }) || issued.items.find(function(item) { return item.sku === line.code; });
    var hsn = String(line.hsn || (sourceMatch && sourceMatch.hsn) || '').trim();
    if (!hsn) throw Error('Every finished line needs an HSN from the issued estimate.');
    return Object.assign({}, line, {
      hsn: hsn,
      unit: line.unit || (sourceMatch && sourceMatch.unit) || 'pcs',
      cents: Math.round(Number(line.price || 0) * 100)
    });
  });
  var tax = retinaGstTotals_(items, issued.gstMode);
  var alreadyApplied = state.invoices.filter(function(inv) { return inv.estimateId === estimate.id; })
    .reduce(function(sum, inv) { return sum + (inv.advanceCents || 0); }, 0);
  var invId = 'INV-' + order.id.toUpperCase();
  var clean = function(value, max) { return String(value == null ? '' : value).trim().slice(0, max || 250); };
  var invoice = {
    id: invId,
    project: order.table,
    estimateId: estimate.id,
    issuedFromRevision: issued.revision,
    salesOrderRef: estimate.salesOrder && estimate.salesOrder.ref || order.jobReference || '',
    gstMode: issued.gstMode,
    subtotalCents: tax.subtotal,
    totalCents: tax.total,
    advanceCents: Math.min(tax.total, Math.max(0, estimate.payment.cents - alreadyApplied)),
    customerName: clean(data.customerName || order.table, 160),
    customerGstin: clean(data.customerGstin, 30).toUpperCase(),
    billingAddress: clean(data.billingAddress, 400),
    shippingAddress: clean(data.shippingAddress, 400),
    note: clean(data.note, 250),
    status: 'Draft',
    generatedBy: email,
    createdAt: new Date().toISOString(),
    lines: items,
    payments: [],
    followUps: []
  };
  order.invoiceId = invId;
  state.invoices.push(invoice);
  return invoice;
}

function retinaInvoiceFollowUp_(state, data, email) {
  var invoice = (state.invoices || []).find(function(row) { return row.id === data.id; });
  if (!invoice) throw Error('Invoice not found.');
  var note = String(data.note || '').trim().slice(0, 500);
  if (!note) throw Error('Enter a payment follow-up note.');
  var channel = ['Phone','WhatsApp','Email','In person','Other'].indexOf(data.channel) !== -1 ? data.channel : 'Phone';
  var nextDate = String(data.nextDate || '').trim();
  if (nextDate && !/^\d{4}-\d{2}-\d{2}$/.test(nextDate)) throw Error('Enter a valid next follow-up date.');
  invoice.followUps = invoice.followUps || [];
  invoice.followUps.push({
    id: Utilities.getUuid(),
    at: new Date().toISOString(),
    by: email,
    channel: channel,
    nextDate: nextDate,
    note: note
  });
  return invoice;
}

function retinaMaybeCreatePickupRequest_(state, invoice, email) {
  if (!invoice || invoice.status !== 'Issued' || !Number.isSafeInteger(invoice.totalCents)) return null;
  var received = (invoice.payments || []).reduce(function(sum, p) { return sum + p.cents; }, invoice.advanceCents || 0);
  if (received < invoice.totalCents) return null;
  var order = (state.readyDispatches || []).find(function(row) { return row.invoiceId === invoice.id; });
  if (!order) return null;
  state.pickups = state.pickups || [];
  var existing = state.pickups.find(function(p) { return p.invoiceId === invoice.id || p.readyDispatchId === order.id; });
  if (existing) return existing;
  var seq = (state.pickupSequence || state.pickups.length) + 1;
  state.pickupSequence = seq;
  var now = new Date().toISOString();
  var pickup = {
    id: Utilities.getUuid(),
    ref: 'PKP-' + String(seq).padStart(4, '0'),
    readyDispatchId: order.id,
    productionSheetId: order.productionSheetId || '',
    invoiceId: invoice.id,
    salesOrderRef: invoice.salesOrderRef || order.jobReference || '',
    project: order.table,
    rack: (order.dispatchDetails && order.dispatchDetails.rack) || order.fgRack || '',
    crate: (order.dispatchDetails && order.dispatchDetails.crate) || order.fgCrate || '',
    packages: (order.dispatchDetails && order.dispatchDetails.packages) || order.fgPackages || 1,
    shippingAddress: invoice.shippingAddress || invoice.billingAddress || '',
    lines: order.lines || [],
    status: 'Pickup Requested',
    requestedAt: now,
    requestedBy: email,
    history: [{ at: now, by: email, type: 'Pickup Requested', note: 'Auto-generated upon issued & paid invoice ' + invoice.id }]
  };
  order.pickupRef = pickup.ref;
  state.pickups.push(pickup);
  try {
    var notify = PropertiesService.getScriptProperties().getProperty('RETINA_LOGISTICS_NOTIFY_EMAIL');
    if (notify) {
      MailApp.sendEmail(notify, 'Retina Pickup Request ' + pickup.ref + ' · ' + pickup.project,
        'Pickup Request: ' + pickup.ref + '\nInvoice: ' + invoice.id + '\nProject: ' + pickup.project +
        '\nRack/Crate: ' + pickup.rack + ' / ' + pickup.crate + ' (' + pickup.packages + ' pkg)');
    }
  } catch (ignore) {}
  return pickup;
}

function retinaPickupUpdate_(state, data, email) {
  state.pickups = state.pickups || [];
  var pickup = state.pickups.find(function(p) { return p.id === data.id; });
  if (!pickup) throw Error('Pickup request not found.');
  var clean = function(value, max) { return String(value == null ? '' : value).trim().slice(0, max || 160); };
  var now = new Date();
  var nowIso = now.toISOString();
  var nextStatus = clean(data.status, 40);
  if (nextStatus === 'Picked Up') {
    if (pickup.status !== 'Pickup Requested') throw Error('This pickup has already been collected.');
    var transporter = clean(data.transporter, 120);
    var trackingRef = clean(data.trackingRef, 120);
    var recipient = clean(data.recipient, 120);
    if (!transporter || !recipient) throw Error('Enter the transporter / vehicle and handover recipient.');
    pickup.status = 'Picked Up';
    pickup.transporter = transporter;
    pickup.trackingRef = trackingRef;
    pickup.recipient = recipient;
    pickup.pickedUpAt = nowIso;
    pickup.pickedUpBy = email;
    (pickup.history = pickup.history || []).push({ at: nowIso, by: email, type: 'Picked Up', note: transporter + (trackingRef ? ' · ' + trackingRef : '') + ' · ' + recipient });
    var order = (state.readyDispatches || []).find(function(row) { return row.id === pickup.readyDispatchId; });
    if (order) {
      state.sales = state.sales || [];
      var dispatchId = 'DISP-' + String(state.sales.length + 1).padStart(4, '0');
      var dispatch = Object.assign({}, order, {
        id: dispatchId,
        readyId: order.id,
        date: Utilities.formatDate(now, 'Asia/Kolkata', 'yyyy-MM-dd'),
        ref: pickup.invoiceId,
        method: 'Invoice',
        recipient: recipient,
        transport: transporter + (trackingRef ? ' · ' + trackingRef : ''),
        pickupRef: pickup.ref,
        dispatchedBy: email,
        dispatchedAt: nowIso
      });
      state.sales.push(dispatch);
      state.readyDispatches = state.readyDispatches.filter(function(row) { return row.id !== order.id; });
      pickup.dispatchId = dispatchId;
      var sheet = (state.productionSheets || []).find(function(row) { return row.id === order.productionSheetId; });
      if (sheet) { sheet.status = 'Dispatched'; sheet.dispatchRef = pickup.invoiceId; }
      var invoice = (state.invoices || []).find(function(row) { return row.id === pickup.invoiceId; });
      if (invoice) { invoice.dispatchId = dispatchId; invoice.dispatchRef = pickup.invoiceId; }
    }
    return pickup;
  }
  if (nextStatus === 'Delivered') {
    if (pickup.status !== 'Picked Up') throw Error('Mark the shipment as Picked Up before confirming delivery.');
    var receivedBy = clean(data.receivedBy, 120);
    var podUrl = clean(data.podUrl, 2048);
    if (!receivedBy) throw Error('Enter the name of the person who received delivery.');
    if (podUrl && !/^https?:\/\/[^\s]+$/i.test(podUrl)) throw Error('Enter a valid HTTP/HTTPS POD link.');
    pickup.status = 'Delivered';
    pickup.receivedBy = receivedBy;
    pickup.podUrl = podUrl;
    pickup.deliveredAt = nowIso;
    pickup.deliveredBy = email;
    (pickup.history = pickup.history || []).push({ at: nowIso, by: email, type: 'Delivered', note: 'Received by ' + receivedBy });
    var sheetDelivered = (state.productionSheets || []).find(function(row) { return row.id === pickup.productionSheetId; });
    if (sheetDelivered) { sheetDelivered.status = 'Delivered'; sheetDelivered.deliveredAt = nowIso; }
    return pickup;
  }
  throw Error('Select a valid pickup status.');
}
