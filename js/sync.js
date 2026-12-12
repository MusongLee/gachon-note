import * as store from './store.js';
import * as drive from './drive.js';
import { token, configured, stale, renew } from './auth.js';

const OVERLAP = 120000;
const CHUNK = 1500000;
let timer;
let running = false;
let again = false;
let active = false;
let status = 'local';
let quietUntil = 0;
let lastRenew = 0;
let heldSince = 0;
const statusListeners = new Set();

export const getStatus = () => status;
export function onStatus(fn) {
  statusListeners.add(fn);
  fn(status);
  return () => statusListeners.delete(fn);
}
function setStatus(next) {
  if (next === status) return;
  status = next;
  statusListeners.forEach((fn) => fn(status));
}

export function start() {
  if (!configured()) return;
  active = true;
  drive.resetFolder();
  schedule(0);
}
export function stop() {
  active = false;
  clearTimeout(timer);
  setStatus('local');
}
export const poke = () => schedule(400);
export function hold(ms = 1200) {
  quietUntil = Date.now() + ms;
}

function schedule(ms) {
  if (!active) return;
  if (running) { again = true; return; }
  clearTimeout(timer);
  timer = setTimeout(tick, ms);
}

store.onChange((_, remote) => { if (!remote) poke(); });
addEventListener('online', () => schedule(0));
document.addEventListener('visibilitychange', () => { if (!document.hidden) schedule(0); });

async function tick() {
  if (Date.now() < quietUntil) {
    heldSince ||= Date.now();
    if (Date.now() - heldSince < 15000) {
      schedule(quietUntil - Date.now() + 50);
      return;
    }
  }
  heldSince = 0;
  running = true;
  again = false;
  let delay = 2500;
  try {
    if (navigator.onLine && configured() && stale() && Date.now() - lastRenew > 60000) {
      lastRenew = Date.now();
      await Promise.race([renew(), new Promise((_, no) => setTimeout(no, 8000))]).catch(() => {});
    }
    if (!navigator.onLine) setStatus('offline');
    else if (!token()) setStatus('expired');
    else {
      let failure;
      for (const step of [pushBlobs, pushRecords, pull, purge]) {
        try {
          await step();
        } catch (error) {
          if (error instanceof drive.AuthError) throw error;
          console.warn(error);
          failure ??= error;
        }
      }
      if (failure || blobFailedAt.size) {
        setStatus('error');
        delay = 8000;
      } else setStatus((await store.pending()).length ? 'syncing' : 'synced');
    }
  } catch (error) {
    console.warn(error);
    setStatus(error instanceof drive.AuthError ? 'expired' : 'error');
    delay = 8000;
  }
  running = false;
  schedule(again ? 400 : document.hidden ? 20000 : delay);
}

const blobFailedAt = new Map();

async function pushBlobs() {
  let failure;
  for (const entry of await store.blobEntries()) {
    if (entry.uploaded || Date.now() - (blobFailedAt.get(entry.id) ?? 0) < 60000) continue;
    setStatus('syncing');
    const name = `gnblob-${entry.id}`;
    try {
      if (!(await drive.list(`name = '${name}'`)).length) await drive.upload(name, entry.blob);
      await store.addBlob(entry.blob, entry.id, true);
      blobFailedAt.delete(entry.id);
    } catch (error) {
      if (error instanceof drive.AuthError) throw error;
      blobFailedAt.set(entry.id, Date.now());
      failure ??= error;
    }
  }
  if (failure) throw failure;
}

function chunks(records) {
  const out = [[]];
  let size = 0;
  for (const r of records) {
    const length = JSON.stringify(r).length;
    if (size + length > CHUNK && out.at(-1).length) { out.push([]); size = 0; }
    out.at(-1).push(r);
    size += length;
  }
  return out.filter((c) => c.length);
}

const opName = () => `gnop-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.json`;
const opBlob = (records) => new Blob([JSON.stringify(records)], { type: 'application/json' });

async function pushRecords() {
  for (const part of chunks(await store.pending())) {
    setStatus('syncing');
    const id = await drive.upload(opName(), opBlob(part));
    const seen = (await store.getMeta('seen')) ?? {};
    seen[id] = Date.now();
    await store.setMeta('seen', seen);
    await store.clearPending(part);
  }
}

async function pull() {
  const cursor = (await store.getMeta('cursor')) ?? 0;
  const seen = (await store.getMeta('seen')) ?? {};
  let q = "name contains 'gnop-'";
  if (cursor) q += ` and createdTime > '${new Date(cursor - OVERLAP).toISOString()}'`;
  const files = await drive.list(q);
  const fresh = files.filter((f) => !seen[f.id]);
  for (let i = 0; i < fresh.length; i += 6) {
    const batch = fresh.slice(i, i + 6);
    const parts = await Promise.all(batch.map((f) => drive.content(f.id).then((r) => r.json())));
    for (const part of parts) await store.merge(part);
  }
  if (!files.length) return;
  const newest = Math.max(cursor, ...files.map((f) => Date.parse(f.createdTime)));
  for (const f of fresh) seen[f.id] = Date.parse(f.createdTime);
  for (const [id, time] of Object.entries(seen)) if (time < newest - OVERLAP * 2) delete seen[id];
  await store.setMeta('seen', seen);
  await store.setMeta('cursor', newest);
  if (!cursor && files.length > 200) await compact(files);
}

async function compact(files) {
  for (const part of chunks(store.everything())) await drive.upload(opName(), opBlob(part));
  for (const f of files) await drive.trash(f.id);
}

export async function queuePurge(blobIds) {
  const queue = (await store.getMeta('purge')) ?? [];
  await store.setMeta('purge', [...queue, ...blobIds]);
  poke();
}

async function purge() {
  const queue = (await store.getMeta('purge')) ?? [];
  if (!queue.length) return;
  for (const id of queue) {
    for (const f of await drive.list(`name = 'gnblob-${id}'`)) await drive.trash(f.id);
  }
  await store.setMeta('purge', []);
}

export async function freeSpace() {
  if (!active || !navigator.onLine || !token()) throw new Error('Connect to Google Drive first');
  const stored = new Set((await drive.list("name contains 'gnblob-'")).map((f) => f.name));
  const result = { bytes: 0, count: 0, kept: 0 };
  for (const entry of await store.blobEntries()) {
    if (entry.uploaded && stored.has(`gnblob-${entry.id}`)) {
      await store.deleteBlob(entry.id);
      result.bytes += entry.blob.size;
      result.count++;
    } else result.kept++;
  }
  return result;
}

const inflight = new Map();
export function getBlob(id) {
  if (!inflight.has(id)) {
    inflight.set(id, (async () => {
      const local = await store.localBlob(id);
      if (local) return local.blob;
      if (!active) throw new Error('The file is not on this device');
      const [file] = await drive.list(`name = 'gnblob-${id}'`);
      if (!file) throw new Error('The file has not been uploaded yet');
      const blob = await drive.content(file.id).then((r) => r.blob());
      await store.addBlob(blob, id, true);
      return blob;
    })().finally(() => inflight.delete(id)));
  }
  return inflight.get(id);
}
