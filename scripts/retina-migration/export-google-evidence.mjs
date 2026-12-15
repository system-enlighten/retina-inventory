import { GoogleAuth } from 'google-auth-library';
import { main, readJson, saveJson, stop } from './common.mjs';

async function get(client, url, description) {
  try { return (await client.request({ url,method:'GET',timeout:30000 })).data; }
  catch (error) { stop(description + ' could not be read (HTTP ' + (error.response?.status || 'unknown') + ').'); }
}

main(async ([kind,input,output,...extra]) => {
  if (!['script','drive'].includes(kind) || !input || !output || extra.length) {
    stop('Usage: node export-google-evidence.mjs <script|drive> <private-request.json> <new-private-output.json>');
  }
  const request = await readJson(input);
  if (kind === 'script') {
    if (!/^[\w-]+$/.test(request.scriptId || '') || !Array.isArray(request.versionNumbers)
      || !request.versionNumbers.length || request.versionNumbers.some(n => !Number.isSafeInteger(n) || n < 1)) {
      stop('Provide the Apps Script project ID and exact positive deployment version numbers.');
    }
    const client = await new GoogleAuth({ scopes: ['https://www.googleapis.com/auth/script.projects.readonly'] }).getClient();
    const root = 'https://script.googleapis.com/v1/projects/' + encodeURIComponent(request.scriptId);
    const versions = [];
    for (const number of new Set(request.versionNumbers)) {
      const metadata = await get(client, root + '/versions/' + number, 'Version metadata');
      const source = await get(client, root + '/content?versionNumber=' + number, 'Versioned script source');
      versions.push({ metadata, files:source.files });
    }
    await saveJson(output, { format:'retina-script-evidence-v1', versions });
  } else {
    if (!Array.isArray(request.fileIds) || request.fileIds.some(id => !/^[\w-]+$/.test(id))) {
      stop('Provide a fileIds array containing Drive file or folder IDs.');
    }
    const client = await new GoogleAuth({ scopes: ['https://www.googleapis.com/auth/drive.metadata.readonly'] }).getClient();
    const files = [];
    for (const id of new Set(request.fileIds)) {
      const fields = 'id,name,mimeType,size,md5Checksum,createdTime,modifiedTime,webViewLink,driveId,parents,trashed,owners(displayName,emailAddress),capabilities';
      const root = 'https://www.googleapis.com/drive/v3/files/' + encodeURIComponent(id);
      const file = await get(client, root + '?' + new URLSearchParams({ fields,supportsAllDrives:'true' }), 'Drive metadata');
      let pageToken;
      file.permissions = [];
      do {
        const query = new URLSearchParams({
          fields:'nextPageToken,permissions(id,type,role,domain,emailAddress,allowFileDiscovery,permissionDetails)',
          supportsAllDrives:'true',
        });
        if (pageToken) query.set('pageToken',pageToken);
        const page = await get(client, root + '/permissions?' + query, 'Drive permission metadata');
        file.permissions.push(...(page.permissions || []));
        pageToken = page.nextPageToken;
      } while (pageToken);
      files.push(file);
    }
    await saveJson(output, { format:'retina-drive-evidence-v1', files });
  }
  console.log('Private Google evidence export written.');
});
