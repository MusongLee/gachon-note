import * as store from './store.js';
import { exportDoc } from './export.js';
import { el, debounce, toast, download, icon } from './util.js';
import { syncBadge } from './status.js';
import { tabStrip } from './tabs.js';

export function openTextDoc(root, docId) {
  const abort = new AbortController();
  let dirty = false;
  const title = el('span', { class: 'doc-title' }, store.get(docId).title);
  const area = el('textarea', { class: 'textdoc', placeholder: 'Start typing' });
  const tabs = tabStrip(docId);
  area.value = store.get(docId).text;

  const flush = () => {
    if (!dirty) return;
    dirty = false;
    if (store.get(docId)) store.patch(docId, { text: area.value });
  };
  const later = debounce(flush, 800);
  area.addEventListener('input', () => { dirty = true; later(); });
  addEventListener('pagehide', flush, { signal: abort.signal });

  root.replaceChildren(el('div', { class: 'editor' },
    el('header', { class: 'bar' },
      el('button', { class: 'bare', 'aria-label': 'My Files', title: 'My Files', onclick: () => { location.hash = ''; } }, icon('back')),
      title,
      syncBadge(abort.signal),
      el('span', { class: 'spacer' }),
      el('button', { onclick: () => { flush(); download(new Blob([area.value], { type: 'text/plain' }), `${title.textContent}.txt`); } }, 'TXT'),
      el('button', { onclick: () => { flush(); exportDoc(docId).catch(() => toast('Export failed')); } }, 'PDF')),
    tabs.node,
    area));

  const unsubscribe = store.onChange((_, remote) => {
    const doc = store.get(docId);
    if (!doc || doc.trashed) { location.hash = ''; return; }
    title.textContent = doc.title;
    tabs.render();
    if (remote && !dirty && area.value !== doc.text) {
      const { selectionStart, selectionEnd } = area;
      area.value = doc.text;
      area.setSelectionRange(selectionStart, selectionEnd);
    }
  });

  return () => {
    flush();
    abort.abort();
    unsubscribe();
  };
}
