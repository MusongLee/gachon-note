import * as store from './store.js';
import { queuePurge } from './sync.js';
import * as pdf from './pdf.js';
import { uid } from './util.js';

export const A4 = { w: 595, h: 842 };

export const pagesOf = (docId) => store.all('page', (p) => p.doc === docId).sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));
export const itemsOf = (pageId) => store.all('item', (i) => i.page === pageId).sort((a, b) => a.z - b.z || a.id.localeCompare(b.id));
export const recordingsOf = (docId) => store.all('rec', (r) => r.doc === docId).sort((a, b) => a.start - b.start);

export const newPage = (doc, order, extra = {}) => ({
  id: uid(), kind: 'page', doc, order, ...A4, template: 'blank', color: '#ffffff', bg: null, ...extra
});

export async function createDoc(type, title, folder = null) {
  const doc = { id: uid(), kind: 'doc', type, title, folder, fav: false, trashed: 0, createdAt: Date.now(), text: '' };
  const records = [doc];
  if (type === 'notebook') records.push(newPage(doc.id, 1));
  if (type === 'whiteboard') records.push(newPage(doc.id, 1, { infinite: true }));
  await store.put(records);
  return doc;
}

export async function pdfPages(file, docId, firstOrder, step = 1) {
  const data = new Uint8Array(await file.arrayBuffer());
  const source = await pdf.openData(data);
  const blob = await store.addBlob(new Blob([file], { type: 'application/pdf' }));
  const pages = [];
  for (let n = 1; n <= source.numPages; n++) {
    const page = await source.getPage(n);
    const { width, height } = page.getViewport({ scale: 1 });
    const text = (await page.getTextContent()).items.map((i) => i.str).join(' ').slice(0, 5000);
    pages.push(newPage(docId, firstOrder + (n - 1) * step, { w: width, h: height, template: 'blank', bg: { blob, n }, text }));
  }
  await source.destroy();
  return pages;
}

export async function importPdf(file, folder = null) {
  const id = uid();
  const pages = await pdfPages(file, id, 1);
  await store.put([
    { id, kind: 'doc', type: 'notebook', title: file.name.replace(/\.pdf$/i, ''), folder, fav: false, trashed: 0, createdAt: Date.now(), text: '' },
    ...pages
  ]);
  return id;
}

export async function duplicateDoc(docId) {
  const source = store.get(docId);
  const id = uid();
  const records = [{ ...source, id, title: `${source.title} copy`, createdAt: Date.now() }];
  const recordings = new Map();
  for (const rec of recordingsOf(docId)) {
    recordings.set(rec.id, uid());
    records.push({ ...rec, id: recordings.get(rec.id), doc: id });
  }
  const pageIds = new Map(pagesOf(docId).map((p) => [p.id, uid()]));
  for (const page of pagesOf(docId)) {
    const pageId = pageIds.get(page.id);
    records.push({ ...page, id: pageId, doc: id });
    for (const item of itemsOf(page.id)) {
      records.push({ ...item, id: uid(), doc: id, page: pageId, ...(item.rec && { rec: recordings.get(item.rec) ?? item.rec }), ...(item.to && { to: pageIds.get(item.to) ?? item.to }) });
    }
  }
  await store.put(records);
}

export async function destroyDoc(docId) {
  const records = [
    store.get(docId),
    ...pagesOf(docId),
    ...store.all('item', (i) => i.doc === docId),
    ...recordingsOf(docId)
  ];
  const blobs = new Set(records.map((r) => r.bg?.blob ?? r.blob).filter(Boolean));
  await store.remove(records.map((r) => r.id));
  for (const r of [...store.all('page'), ...store.all('item'), ...store.all('rec')]) blobs.delete(r.bg?.blob ?? r.blob);
  for (const id of blobs) await store.deleteBlob(id);
  await queuePurge([...blobs]);
}
