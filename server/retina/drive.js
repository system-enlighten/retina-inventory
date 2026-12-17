import { Readable } from 'node:stream';
import { JWT, OAuth2Client } from 'google-auth-library';
import { google } from 'googleapis';
import { createHash } from 'node:crypto';
import { digest,HttpError,schema,transaction } from './database.js';

const mimeTypes={pdf:'application/pdf',png:'image/png',jpg:'image/jpeg',jpeg:'image/jpeg',webp:'image/webp',ies:'text/plain',ldt:'text/plain'};
function correctType(buffer,extension) {
  if (extension==='pdf') return buffer.subarray(0,5).toString()==='%PDF-';
  if (extension==='png') return buffer.subarray(0,8).toString('hex')==='89504e470d0a1a0a';
  if (extension==='jpg'||extension==='jpeg') return buffer.subarray(0,3).toString('hex')==='ffd8ff';
  if (extension==='webp') return buffer.subarray(0,4).toString()==='RIFF' && buffer.subarray(8,12).toString()==='WEBP';
  try {
    const text=new TextDecoder('utf-8',{fatal:true}).decode(buffer);
    return !/[\x00-\x08\x0B\x0C\x0E-\x1F]/.test(text);
  } catch { return false; }
}

const driveScope='https://www.googleapis.com/auth/drive.file';
const folderMime='application/vnd.google-apps.folder';

export function stagingDriveAuth(env=process.env) {
  if (env.VERCEL_ENV==='production') throw new HttpError(503,'Product document storage is not configured.');
  const mode=env.RETINA_STAGING_DRIVE_MODE || 'service-account';
  if (mode==='workspace-oauth') {
    const {RETINA_STAGING_DRIVE_OAUTH_CLIENT_ID:clientId,RETINA_STAGING_DRIVE_OAUTH_CLIENT_SECRET:clientSecret,
      RETINA_STAGING_DRIVE_OAUTH_REFRESH_TOKEN:refreshToken}=env;
    if (!clientId || !clientSecret || !refreshToken) throw new HttpError(503,'Workspace Drive authorization is incomplete.');
    const auth=new OAuth2Client({clientId,clientSecret});
    auth.setCredentials({refresh_token:refreshToken});
    return auth;
  }
  const {RETINA_STAGING_DRIVE_SERVICE_ACCOUNT_EMAIL:email,RETINA_STAGING_DRIVE_PRIVATE_KEY:key}=env;
  if (mode!=='service-account' || !email || !key) throw new HttpError(503,'Product document storage is not configured.');
  return new JWT({email,key:key.replace(/\\n/g,'\n'),scopes:[driveScope]});
}

export async function verifyPrivateWorkspaceFolder(drive,folder) {
  try {
    const {data:file}=await drive.files.get({fileId:folder,supportsAllDrives:true,
      fields:'id,mimeType,trashed,ownedByMe,driveId,capabilities(canAddChildren,canShare)'});
    if (file.id!==folder || file.mimeType!==folderMime || file.trashed || !file.ownedByMe || file.driveId ||
        !file.capabilities?.canAddChildren || !file.capabilities?.canShare) {
      throw new HttpError(503,'Workspace Drive requires a writable folder owned by the staging account.');
    }
    let pageToken;
    let foundOwner=false;
    do {
      const {data}=await drive.permissions.list({fileId:folder,supportsAllDrives:true,pageToken,
        fields:'nextPageToken,permissions(type,role,deleted)'});
      for (const permission of data.permissions || []) {
        if (permission.deleted) continue;
        if (permission.type!=='user') throw new HttpError(503,'Workspace Drive requires a private folder shared with individual users.');
        foundOwner ||= permission.role==='owner';
      }
      pageToken=data.nextPageToken;
    } while (pageToken);
    if (!foundOwner) throw new HttpError(503,'Workspace Drive folder permissions could not be verified.');
  } catch (error) {
    if (error instanceof HttpError) throw error;
    throw new HttpError(503,'Workspace Drive folder permissions could not be verified.');
  }
}

export async function uploadDrive(db,{action,name,encoded,employeeId,key},adapter) {
  const filename=String(name || '').replace(/[\/\\]/g,'_').slice(0,180);
  const extension=filename.split('.').at(-1)?.toLowerCase();
  const contentType=Object.hasOwn(mimeTypes,extension) && mimeTypes[extension];
  if (action==='servicePhotoUpload'&&!['jpg','jpeg','png','webp'].includes(extension)) throw new HttpError(400,'Choose a JPG, PNG or WebP photo.');
  if (!contentType || typeof encoded!=='string' || encoded.length>4000000 || !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) {
    throw new HttpError(400,'Select a supported product document up to 3 MB.');
  }
  const buffer=Buffer.from(encoded,'base64');
  if (!buffer.length || buffer.length>3000000 || buffer.toString('base64')!==encoded || !correctType(buffer,extension)) {
    throw new HttpError(400,'Document bytes do not match the type or size limit.');
  }
  const folder=adapter?.folder || process.env.RETINA_STAGING_DRIVE_FOLDER_ID;
  if (!folder) throw new HttpError(503,'Product document storage is not configured. Use an existing document link.');
  const checksum=createHash('sha256').update(buffer).digest('hex');
  const fingerprint=digest([filename,checksum]);
  const uploadKey=digest([folder,employeeId,action,key || fingerprint]);
  let stored=(await db.query(`SELECT fingerprint,drive_file_id,link FROM ${schema}.api_drive_uploads WHERE upload_key=$1`,[uploadKey])).rows[0];
  let drive;
  const client=()=>drive ||= adapter?.drive || google.drive({version:'v3',auth:stagingDriveAuth()});
  if (!stored?.link && (adapter?.verifyPrivateFolder || (!adapter?.drive && process.env.RETINA_STAGING_DRIVE_MODE==='workspace-oauth'))) {
    await verifyPrivateWorkspaceFolder(client(),folder);
  }
  if (!stored) {
    const fileId=(await client().files.generateIds({count:1,space:'drive'})).data.ids?.[0];
    if (!fileId) throw new HttpError(502,'Drive could not reserve an upload identifier.');
    const storedResult=await db.query(`INSERT INTO ${schema}.api_drive_uploads AS current(upload_key,fingerprint,drive_file_id)
      VALUES($1,$2,$3) ON CONFLICT(upload_key) DO UPDATE SET upload_key=excluded.upload_key
      RETURNING fingerprint,drive_file_id,link`,[uploadKey,fingerprint,fileId]);
    stored=storedResult.rows[0];
  }
  if (stored.fingerprint!==fingerprint) throw new HttpError(409,'Upload reference was used for a different file.');
  if (stored.link) return {ok:true,url:stored.link};
  const fileId=stored.drive_file_id;
  let file;
  const fields='id,name,webViewLink,mimeType,size,md5Checksum,parents,appProperties,trashed';
  try {
    file=(await client().files.create({supportsAllDrives:true,fields,
      requestBody:{id:fileId,name:filename,parents:[folder],appProperties:{retinaUpload:uploadKey}},
      media:{mimeType:contentType,body:Readable.from([buffer])}})).data;
  } catch (error) {
    if (Number(error.code || error.response?.status)!==409) throw new HttpError(502,'Drive upload failed. Retry the same document.');
    file=await client().files.get({fileId,supportsAllDrives:true,fields}).then(result=>result.data)
      .catch(()=>{throw new HttpError(502,'Existing Drive upload could not be verified.');});
  }
  if (file.id!==fileId || file.appProperties?.retinaUpload!==uploadKey || file.trashed || !file.parents?.includes(folder)) {
    throw new HttpError(409,'The existing Drive file does not match this upload.');
  }
  const link=file.webViewLink || 'https://drive.google.com/file/d/'+fileId+'/view';
  await transaction(db,async tx=>{
    await tx.query(`INSERT INTO ${schema}.attachments(id,drive_file_id,original_url,name,mime_type,byte_size,checksum,uploaded_at)
      VALUES($1,$2,$3,$4,$5,$6,$7,now()) ON CONFLICT(drive_file_id) DO NOTHING`,
    ['drive:'+fileId,fileId,link,filename,contentType,buffer.length,file.md5Checksum || checksum]);
    await tx.query(`UPDATE ${schema}.api_drive_uploads SET link=$2 WHERE upload_key=$1`,[uploadKey,link]);
  });
  return {ok:true,url:link};
}
