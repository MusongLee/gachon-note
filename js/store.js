import { uid } from './util.js';

let db;
const records = new Map();
const listeners = new Set();

const wrap = (req) => new Promise((resolve, reject) => {
  req.onsuccess = () => resolve(req.result);
  req.onerror = () => reject(req.error);
});
const done = (tx) => new Promise((resolve, reject) => {
  tx.oncomplete = () => resolve();
  tx.onerror = tx.onabort = () => reject(tx.error);
});
const os = (name, mode = 'readonly') => db.transaction(name, mode).objectStore(name);

export async function open(account) {
  const req = indexedDB.open(`gachon-note:${account}`, 1);
  req.onupgradeneeded = () => {
    for (const name of ['records', 'blobs']) req.result.createObjectStore(name, { keyPath: 'id' });
    req.result.createObjectStore('outbox');
    req.result.createObjectStore('meta');
  };
  db = await wrap(req);
  records.clear();
  for (const r of await wrap(os('records').getAll())) records.set(r.id, r);
}

export function wipe(account) {
  db?.close();
  db = null;
  records.clear();
  return new Promise((resolve) => {
    const req = indexedDB.deleteDatabase(`gachon-note:${account}`);
    req.onsuccess = req.onerror = req.onblocked = () => resolve();
  });
}

export const get = (id) => {
  const r = records.get(id);
  return r && !r.del ? r : null;
};
export const all = (kind, filter = () => true) =>
  [...records.values()].filter((r) => r.kind === kind && !r.del && filter(r));
export const everything = () => [...records.values()];

export function onChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
const emit = (changed, remote) => listeners.forEach((fn) => fn(changed, remote));

export function put(list) {
  const stamped = list.map((r) => {
    const prev = records.get(r.id);
    return { ...r, u: Math.max(Date.now(), (prev?.u ?? 0) + 1) };
  });
  for (const r of stamped) records.set(r.id, r);
  const tx = db.transaction(['records', 'outbox'], 'readwrite');
  for (const r of stamped) {
    tx.objectStore('records').put(r);
    tx.objectStore('outbox').put(r.u, r.id);
  }
  emit(stamped, false);
  return done(tx);
}

export const patch = (id, fields) => put([{ ...records.get(id), ...fields }]);
export const remove = (ids) => put(ids.filter((id) => records.has(id))
  .map((id) => ({ id, kind: records.get(id).kind, del: true })));

export async function merge(list) {
  const changed = list.filter((r) => !records.has(r.id) || r.u > records.get(r.id).u);
  if (!changed.length) return;
  const tx = db.transaction('records', 'readwrite');
  for (const r of changed) {
    records.set(r.id, r);
    tx.objectStore('records').put(r);
  }
  await done(tx);
  emit(changed, true);
}

export async function pending() {
  const ids = await wrap(os('outbox').getAllKeys());
  return ids.map((id) => records.get(id)).filter(Boolean);
}

export async function clearPending(sent) {
  const tx = db.transaction('outbox', 'readwrite');
  const box = tx.objectStore('outbox');
  for (const r of sent) {
    const req = box.get(r.id);
    req.onsuccess = () => { if (req.result <= r.u) box.delete(r.id); };
  }
  await done(tx);
}

export async function addBlob(blob, id = uid(), uploaded = false) {
  await wrap(os('blobs', 'readwrite').put({ id, blob, uploaded }));
  return id;
}
export const localBlob = (id) => wrap(os('blobs').get(id));
export const blobEntries = () => wrap(os('blobs').getAll());
export const deleteBlob = (id) => wrap(os('blobs', 'readwrite').delete(id));

export const getMeta = (key) => wrap(os('meta').get(key));
export const setMeta = (key, value) => wrap(os('meta', 'readwrite').put(value, key));
export const deleteMeta = (key) => wrap(os('meta', 'readwrite').delete(key));
export const metaList = (prefix) => wrap(os('meta').getAll(IDBKeyRange.bound(prefix, `${prefix}\uffff`)));
