import * as store from './store.js';
import * as model from './model.js';
import { exportDoc, pageCanvas } from './export.js';
import { el, ask, confirmDialog, pickFile, toast, debounce, uid, icon, dropdown } from './util.js';
import { syncBadge } from './status.js';
import { accountBar } from './account.js';

const TYPES = { notebook: 'PDF', whiteboard: 'Whiteboard', text: 'Text' };
const SORTS = { created: 'Date Created', name: 'Name', opened: 'Last Opened' };
const TITLES = { all: 'My Files', recent: 'Recent Files', fav: 'Favorites', trash: 'Trash' };
const state = { section: 'all', folder: null, query: '' };
const expanded = new Set();

const openedTimes = () => JSON.parse(localStorage.getItem('gn.opened') || '{}');
export const markOpened = (id) => localStorage.setItem('gn.opened', JSON.stringify({ ...openedTimes(), [id]: Date.now() }));

export function openLibrary(root, user, onSignOut) {
  const abort = new AbortController();
  const grid = el('div', { class: 'grid' });
  const nav = el('nav', { class: 'side' });
  const account = accountBar(user, onSignOut);
  const heading = el('h2');
  const search = el('input', {
    type: 'search', placeholder: 'Search titles, text boxes and PDF text', value: state.query,
    oninput: (e) => { state.query = e.target.value; render(); }
  });

  const open = (id) => { location.hash = `doc/${id}`; };

  async function create(type) {
    const title = await ask(`New ${TYPES[type]}`, `New ${TYPES[type]}`);
    if (title) open((await model.createDoc(type, title, state.folder)).id);
  }

  async function importFiles() {
    for (const file of await pickFile('application/pdf', true)) {
      toast(`Importing ${file.name}`);
      try {
        await model.importPdf(file, state.folder);
      } catch (error) {
        console.warn(error);
        toast(`${file.name} could not be opened`);
      }
    }
  }

  async function newFolder() {
    const name = await ask('New folder');
    if (name) await store.put([{ id: uid(), kind: 'folder', name }]);
  }

  async function docMenu(doc, anchor) {
    const box = anchor.getBoundingClientRect();
    if (doc.trashed) {
      const action = await dropdown(box, [{ label: 'Restore', value: 'restore' }, { label: 'Delete permanently', value: 'destroy', danger: true }]);
      if (action === 'restore') await store.patch(doc.id, { trashed: 0 });
      if (action === 'destroy' && await confirmDialog(`Permanently delete "${doc.title}"? This cannot be undone`)) await model.destroyDoc(doc.id);
      return;
    }
    const action = await dropdown(box, [
      { label: 'Rename', value: 'rename' },
      { label: doc.fav ? 'Remove from Favorites' : 'Add to Favorites', value: 'fav' },
      { label: 'Move to folder', value: 'move' },
      { label: 'Duplicate', value: 'copy' },
      { label: 'Export as PDF', value: 'export' },
      { label: 'Move to Trash', value: 'trash', danger: true }
    ]);
    if (action === 'rename') {
      const title = await ask('Rename', doc.title);
      if (title) await store.patch(doc.id, { title });
    } else if (action === 'fav') await store.patch(doc.id, { fav: !doc.fav });
    else if (action === 'move') {
      const folder = await dropdown(box, [
        { label: 'No folder', value: 'none', checked: !doc.folder },
        ...store.all('folder').map((f) => ({ label: f.name, value: f.id, checked: doc.folder === f.id }))
      ]);
      if (folder) await store.patch(doc.id, { folder: folder === 'none' ? null : folder });
    } else if (action === 'copy') await model.duplicateDoc(doc.id);
    else if (action === 'export') await exportDoc(doc.id).catch(() => toast('Export failed'));
    else if (action === 'trash') await store.patch(doc.id, { trashed: Date.now() });
  }

  async function sortMenu(e) {
    const current = localStorage.getItem('gn.sort') || 'created';
    const sort = await dropdown(e.currentTarget, Object.entries(SORTS).map(([value, label]) => ({ value, label, checked: value === current })));
    if (!sort) return;
    localStorage.setItem('gn.sort', sort);
    render();
  }

  async function folderMenu(e) {
    const folder = store.get(state.folder);
    const action = await dropdown(e.currentTarget, [{ label: 'Rename', value: 'rename' }, { label: 'Delete folder', value: 'delete', danger: true }]);
    if (action === 'rename') {
      const name = await ask('Folder name', folder.name);
      if (name) await store.patch(folder.id, { name });
    } else if (action === 'delete' && await confirmDialog('Delete this folder? Its documents are kept')) {
      await store.put(store.all('doc', (d) => d.folder === folder.id).map((d) => ({ ...d, folder: null })));
      state.section = 'all';
      state.folder = null;
      await store.remove([folder.id]);
    }
  }

  function matches(doc, query) {
    if (doc.title.toLowerCase().includes(query) || doc.text?.toLowerCase().includes(query)) return true;
    return store.all('page', (p) => p.doc === doc.id).some((p) => p.text?.toLowerCase().includes(query))
      || store.all('item', (i) => i.doc === doc.id && i.type === 'text').some((i) => i.text.toLowerCase().includes(query));
  }

  const covers = new Map();
  function cover(doc) {
    const box = el('div', { class: `cover ${doc.type}` });
    if (doc.type === 'text') {
      box.append(el('p', {}, doc.text.slice(0, 160)));
      return box;
    }
    const page = model.pagesOf(doc.id)[0];
    if (!page) return box;
    const items = model.itemsOf(page.id);
    const key = `${page.id}:${page.u}:${items.length}:${items.reduce((m, i) => Math.max(m, i.u), 0)}`;
    if (covers.has(key)) box.append(covers.get(key));
    else {
      drawCover(page, items).then((node) => {
        covers.set(key, node);
        box.replaceChildren(node);
      }).catch(() => {});
    }
    return box;
  }

  async function drawCover(page, items) {
    const needed = [page.bg?.blob, ...items.map((i) => i.type === 'image' && i.blob)].filter(Boolean);
    const local = await Promise.all(needed.map(store.localBlob));
    if (local.some((entry) => !entry)) {
      const saved = await store.getMeta(`cover:${page.id}`);
      if (saved) return el('img', { src: saved, alt: '' });
    }
    const { canvas } = await pageCanvas(page, 0.35);
    if (needed.length) store.setMeta(`cover:${page.id}`, canvas.toDataURL('image/jpeg', 0.8)).catch(() => {});
    return canvas;
  }

  function render() {
    const folders = store.all('folder').sort((a, b) => a.name.localeCompare(b.name, 'ko'));
    const link = (name, label, section, folder = null) => el('button', {
      class: state.section === section && state.folder === folder ? 'on' : '',
      onclick: () => { Object.assign(state, { section, folder }); render(); }
    }, icon(name), el('span', {}, label));
    const folderRow = (f) => {
      const inside = store.all('doc', (d) => d.folder === f.id && !d.trashed).sort((a, b) => a.title.localeCompare(b.title, 'ko'));
      const shown = inside.length > 0 && expanded.has(f.id);
      const label = shown ? 'Collapse' : 'Expand';
      return el('div', { class: 'folder' },
        el('div', { class: 'folder-row' },
          link(inside.length ? 'folder-docs' : 'folder', f.name, 'folder', f.id),
          inside.length ? el('button', {
            class: 'chevron', 'aria-label': label, title: label, 'aria-expanded': String(shown),
            onclick: () => {
              if (!expanded.delete(f.id)) expanded.add(f.id);
              render();
            }
          }, icon(shown ? 'collapse' : 'expand')) : null),
        shown ? el('div', { class: 'folder-docs' }, inside.map((d) => el('button', { onclick: () => open(d.id) }, d.title))) : null);
    };
    nav.replaceChildren(
      link('archive', TITLES.all, 'all'),
      link('recent', TITLES.recent, 'recent'),
      link('favorite', TITLES.fav, 'fav'),
      link('trash', TITLES.trash, 'trash'),
      el('hr'),
      el('div', { class: 'side-head' },
        el('span', {}, 'Folders'),
        el('button', { class: 'chevron', 'aria-label': 'New folder', title: 'New folder', onclick: newFolder }, icon('add'))),
      ...folders.map(folderRow),
      account);

    const query = state.query.trim().toLowerCase();
    const opened = openedTimes();
    const recent = !query && state.section === 'recent';
    const sort = recent ? 'opened' : localStorage.getItem('gn.sort') || 'created';
    const order = {
      created: (a, b) => b.createdAt - a.createdAt,
      name: (a, b) => a.title.localeCompare(b.title, 'ko', { numeric: true }),
      opened: (a, b) => (opened[b.id] ?? 0) - (opened[a.id] ?? 0) || b.createdAt - a.createdAt
    }[sort];
    const docs = store.all('doc', (d) => {
      if (state.section === 'trash') return d.trashed && (!query || matches(d, query));
      if (d.trashed) return false;
      if (query) return matches(d, query);
      if (state.section === 'fav') return d.fav;
      if (state.section === 'folder') return d.folder === state.folder;
      if (state.section === 'recent') return opened[d.id] > 0;
      return true;
    }).sort(order).slice(0, recent ? 20 : Infinity);

    const folder = state.folder && store.get(state.folder);
    heading.replaceChildren(
      query ? 'Search results' : folder ? folder.name : TITLES[state.section] ?? TITLES.all,
      folder && !query ? el('button', { onclick: folderMenu }, 'Folder options') : '',
      el('span', { class: 'spacer' }),
      recent ? '' : el('button', { class: 'labelled sort', onclick: sortMenu }, icon('sort'), SORTS[sort]));

    grid.replaceChildren(...(docs.length ? docs.map((doc) => el('article', { class: 'card' },
      el('button', { class: 'open', onclick: (e) => (doc.trashed ? docMenu(doc, e.currentTarget) : open(doc.id)) }, cover(doc), el('strong', {}, doc.title)),
      el('div', { class: 'meta' },
        el('span', {}, `${TYPES[doc.type]}${doc.fav ? ' · Favorite' : ''}`),
        el('button', { class: 'bare', 'aria-label': 'More', title: 'More', onclick: (e) => docMenu(doc, e.currentTarget) }, icon('more'))))) : [el('p', { class: 'muted' }, 'No documents')]));
  }

  root.replaceChildren(el('div', { class: 'library' },
    el('header', { class: 'bar' },
      el('img', { class: 'brand', src: 'icons/logo.png', alt: 'G-Note' }),
      search,
      syncBadge(abort.signal)),
    el('div', { class: 'bar sub' },
      el('button', { class: 'primary', onclick: () => create('notebook') }, icon('new'), 'New PDF'),
      el('button', { onclick: importFiles }, icon('import'), 'Import PDF'),
      el('button', { onclick: () => create('whiteboard') }, icon('add'), 'New Whiteboard')),
    el('div', { class: 'body' }, nav, el('main', {}, heading, grid))));

  const refresh = debounce(() => { if (!abort.signal.aborted) render(); }, 150);
  const unsubscribe = store.onChange(refresh);
  render();

  return () => {
    abort.abort();
    unsubscribe();
  };
}
