import { token, dropToken } from './auth.js';

const API = 'https://www.googleapis.com/drive/v3/files';
const UPLOAD = 'https://www.googleapis.com/upload/drive/v3/files';
const FOLDER_TYPE = 'application/vnd.google-apps.folder';

export class AuthError extends Error {}

async function call(url, options = {}) {
  const t = token();
  if (!t) throw new AuthError('Your sign-in has expired');
  const res = await fetch(url, { ...options, headers: { ...options.headers, Authorization: `Bearer ${t}` } });
  if (res.status === 401) {
    dropToken();
    throw new AuthError('Your sign-in has expired');
  }
  if (!res.ok) throw new Error(`Drive ${res.status}`);
  return res;
}

export async function list(q) {
  const files = [];
  let pageToken = '';
  do {
    const params = new URLSearchParams({
      q: `${q} and trashed = false`,
      fields: 'nextPageToken,files(id,name,createdTime)',
      orderBy: 'createdTime',
      pageSize: '1000',
      ...(pageToken && { pageToken })
    });
    const data = await call(`${API}?${params}`).then((r) => r.json());
    files.push(...data.files);
    pageToken = data.nextPageToken;
  } while (pageToken);
  return files;
}

let folderId;
export const resetFolder = () => { folderId = null; };
async function folder() {
  if (folderId) return folderId;
  const found = await list(`name = 'GachonNote' and mimeType = '${FOLDER_TYPE}'`);
  folderId = found[0]?.id ?? (await call(API, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'GachonNote', mimeType: FOLDER_TYPE })
  }).then((r) => r.json())).id;
  return folderId;
}

export async function upload(name, blob) {
  const type = blob.type || 'application/octet-stream';
  const start = await call(`${UPLOAD}?uploadType=resumable`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Upload-Content-Type': type },
    body: JSON.stringify({ name, parents: [await folder()] })
  });
  const res = await call(start.headers.get('Location'), {
    method: 'PUT',
    headers: { 'Content-Type': type },
    body: blob
  });
  return (await res.json()).id;
}

export const content = (id) => call(`${API}/${id}?alt=media`);

export const trash = (id) => call(`${API}/${id}`, {
  method: 'PATCH',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ trashed: true })
});
