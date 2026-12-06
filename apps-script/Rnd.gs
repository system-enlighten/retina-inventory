/**
 * Retina R&D Vault & Product Onboarding sync helpers.
 * Stores confidential R&D projects, teams, and hashed member credentials in a
 * separate chunked worksheet ('Retina R&D Vault') completely isolated from the
 * main Manufacturing Operations register.
 */

function retinaRd_(input) {
  var sheetName = 'Retina R&D Vault';
  var schema = 'RETINA_RND_V1';
  var chunkSize = 40000;
  var chunkCount = 30;
  var fieldCount = 3 + chunkCount;

  if (input.action === 'rdSyncProductIntake') {
    return retinaRdSyncProductIntake_(input);
  }

  var lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    var spreadsheet = getSpreadsheet_();
    var existing = retinaReadChunkedSheet_(spreadsheet, sheetName, schema, fieldCount);
    var revision = existing ? existing.revision : 0;
    var current = existing && existing.data && typeof existing.data === 'object'
      ? existing.data
      : { members: [], teams: [], projects: [] };
    if (!Array.isArray(current.members)) current.members = [];
    if (!Array.isArray(current.teams)) current.teams = [];
    if (!Array.isArray(current.projects)) current.projects = [];

    if (input.action === 'rdLoadVault') {
      return { ok: true, revision: revision, data: current };
    }

    if (input.action === 'rdSaveVault') {
      if (!Number.isSafeInteger(input.revision) || input.revision < 0) {
        throw Error('Invalid R&D vault revision.');
      }
      if (input.revision !== revision) {
        return { ok: false, conflict: true, error: 'R&D vault changed. Reload and retry.' };
      }
      var nextData = input.data;
      if (!nextData || typeof nextData !== 'object' ||
          !Array.isArray(nextData.members) || !Array.isArray(nextData.teams) || !Array.isArray(nextData.projects)) {
        throw Error('Invalid R&D vault payload.');
      }
      var nextRevision = revision + 1;
      retinaWriteChunkedSheet_(spreadsheet, sheetName, schema, nextRevision, {
        members: nextData.members,
        teams: nextData.teams,
        projects: nextData.projects
      }, chunkSize, fieldCount);
      SpreadsheetApp.flush();
      return { ok: true, revision: nextRevision };
    }

    throw Error('Unsupported R&D action: ' + input.action);
  } finally {
    lock.releaseLock();
  }
}

/**
 * Atomically updates a single Product Onboarding record (productIntakes) inside
 * Retina Production Register without overwriting manufacturing production tables.
 */
function retinaRdSyncProductIntake_(input) {
  var sheetName = 'Retina Production Register';
  var schema = 'RETINA_PRODUCTION_V1';
  var chunkSize = 40000;
  var chunkCount = 30;
  var fieldCount = 3 + chunkCount;

  var lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    var spreadsheet = getSpreadsheet_();
    var existing = retinaReadChunkedSheet_(spreadsheet, sheetName, schema, fieldCount);
    if (!existing || !existing.data) {
      throw Error('Production register is not initialized yet.');
    }
    var state = existing.data;
    state.productIntakes = Array.isArray(state.productIntakes) ? state.productIntakes : [];
    state.menu = Array.isArray(state.menu) ? state.menu : [];

    var intake = input.intake;
    if (!intake || typeof intake !== 'object' || !intake.id) {
      throw Error('Invalid product onboarding record.');
    }
    var idx = state.productIntakes.findIndex(function(p) { return p && p.id === intake.id; });
    if (input.remove === true) {
      if (idx !== -1) state.productIntakes.splice(idx, 1);
    } else if (idx === -1) {
      state.productIntakes.push(intake);
    } else {
      state.productIntakes[idx] = intake;
    }

    if (Array.isArray(input.publishedMenuItems) && input.publishedMenuItems.length) {
      input.publishedMenuItems.forEach(function(item) {
        if (!item || !item.code) return;
        var dup = state.menu.some(function(row) {
          return String(row.code || '').toUpperCase() === String(item.code).toUpperCase();
        });
        if (!dup) state.menu.push(item);
      });
    }

    var nextRevision = existing.revision + 1;
    retinaWriteChunkedSheet_(spreadsheet, sheetName, schema, nextRevision, state, chunkSize, fieldCount);
    SpreadsheetApp.flush();
    return { ok: true, revision: nextRevision, productIntakes: state.productIntakes };
  } finally {
    lock.releaseLock();
  }
}
