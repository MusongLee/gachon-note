import * as store from './store.js';
import * as model from './model.js';
import { exportDoc, pdfFile, pageCanvas } from './export.js';
import { el, ask, confirmDialog, pickFile, toast, debounce, uid, icon, dropdown, checklist, download } from './util.js';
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
  let picked = null;
  let shown = [];

  const parentOf = (f) => (f.parent && f.parent !== f.id && store.get(f.parent) ? f.parent : null);
  const childrenOf = (id) => store.all('folder', (f) => parentOf(f) === id).sort((a, b) => a.name.localeCompare(b.name, 'ko'));
  function chain(f) {
    const list = [];
    const seen = new Set();
    for (let cur = f; cur && !seen.has(cur.id); cur = parentOf(cur) && store.get(parentOf(cur))) {
      seen.add(cur.id);
      list.unshift(cur);
    }
    return list;
  }
  const pathName = (f) => chain(f).map((x) => x.name).join(' \u203a ');
  const byPath = () => store.all('folder').map((f) => ({ f, path: pathName(f) })).sort((a, b) => a.path.localeCompare(b.path, 'ko'));
  const descendants = (id) => {
    const out = new Set();
    const walk = (cur) => { for (const c of childrenOf(cur)) if (!out.has(c.id)) { out.add(c.id); walk(c.id); } };
    walk(id);
    return out;
  };
  const goTo = (id) => { Object.assign(state, id ? { section: 'folder', folder: id } : { section: 'all', folder: null }); picked = null; render(); };

  const stopSelecting = () => { picked = null; render(); };
  const chosen = () => shown.filter((d) => picked?.has(d.id));

  async function moveChosen(e) {
    const folder = await dropdown(e.currentTarget, [
      { label: 'No folder', value: 'none' },
      ...byPath().map(({ f, path }) => ({ label: path, value: f.id }))
    ]);
    if (!folder) return;
    await store.put(chosen().map((d) => ({ ...d, folder: folder === 'none' ? null : folder })));
    stopSelecting();
  }

  async function filesOf(docs) {
    toast(docs.length > 1 ? `Preparing ${docs.length} files` : 'Preparing');
    const files = [];
    for (const doc of docs) files.push(await pdfFile(doc.id));
    return files;
  }

  async function shareChosen() {
    const docs = chosen();
    if (!docs.length) return;
    try {
      const files = await filesOf(docs);
      if (!navigator.canShare?.({ files })) {
        toast('Sharing is not available here. Use Save');
        return;
      }
      await navigator.share({ files }).catch(async (error) => {
        if (error.name === 'AbortError') throw error;
        if (await confirmDialog(`Share ${files.length} file${files.length > 1 ? 's' : ''}?`, 'Share')) await navigator.share({ files });
      });
      stopSelecting();
    } catch (error) {
      if (error.name !== 'AbortError') toast('Share failed. Try again after sync finishes');
    }
  }

  async function saveChosen() {
    const docs = chosen();
    if (!docs.length) return;
    try {
      for (const file of await filesOf(docs)) {
        download(file, file.name);
        await new Promise((resolve) => setTimeout(resolve, 400));
      }
      stopSelecting();
    } catch (error) {
      console.warn(error);
      toast('Save failed. Try again after sync finishes');
    }
  }

  async function trashChosen() {
    const docs = chosen();
    if (!docs.length) return;
    await store.put(docs.map((d) => ({ ...d, trashed: Date.now() })));
    toast(`Moved ${docs.length} to Trash`);
    stopSelecting();
  }

  async function restoreChosen() {
    const docs = chosen();
    if (!docs.length) return;
    await store.put(docs.map((d) => ({ ...d, trashed: 0 })));
    stopSelecting();
  }

  async function destroyChosen() {
    const docs = chosen();
    if (!docs.length || !await confirmDialog(`Permanently delete ${docs.length} item${docs.length > 1 ? 's' : ''}? This cannot be undone`)) return;
    for (const doc of docs) await model.destroyDoc(doc.id);
    stopSelecting();
  }

  async function addFromAll() {
    const folder = store.get(state.folder);
    const names = new Map(store.all('folder').map((f) => [f.id, pathName(f)]));
    const rows = store.all('doc', (d) => !d.trashed && d.folder !== folder.id)
      .sort((a, b) => a.title.localeCompare(b.title, 'ko', { numeric: true }))
      .map((d) => ({ id: d.id, label: d.title, note: d.folder ? `In ${names.get(d.folder) ?? 'another folder'}` : '' }));
    if (!rows.length) {
      toast('Nothing to add');
      return;
    }
    const ids = await checklist(`Add to ${folder.name}`, rows, 'Add');
    if (!ids?.length) return;
    await store.put(ids.map((id) => ({ ...store.get(id), folder: folder.id })));
    toast(`Added ${ids.length} to ${folder.name}`);
  }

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
    if (name) await store.put([{ id: uid(), kind: 'folder', name, parent: state.section === 'folder' ? state.folder : null }]);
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
      { label: 'Rename', value: 'rename', icon: 'rename' },
      { label: doc.fav ? 'Remove from Favorites' : 'Add to Favorites', value: 'fav', icon: 'favorite' },
      { label: 'Move to', value: 'move', icon: 'folder' },
      { label: 'Duplicate', value: 'copy', icon: 'copy' },
      { label: 'Export as PDF', value: 'export', icon: 'download' },
      { label: 'Move to Trash', value: 'trash', danger: true, icon: 'trash' }
    ]);
    if (action === 'rename') {
      const title = await ask('Rename', doc.title);
      if (title) await store.patch(doc.id, { title });
    } else if (action === 'fav') await store.patch(doc.id, { fav: !doc.fav });
    else if (action === 'move') {
      const folder = await dropdown(box, [
        { label: 'No folder', value: 'none', checked: !doc.folder },
        ...byPath().map(({ f, path }) => ({ label: path, value: f.id, checked: doc.folder === f.id }))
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

  async function folderMenu(folder, anchor) {
    const inside = state.folder === folder.id;
    const action = await dropdown(anchor, [
      ...(inside ? [{ label: 'Add from My Files', value: 'add', icon: 'add' }] : []),
      { label: 'Rename', value: 'rename', icon: 'rename' },
      { label: 'Move to', value: 'move', icon: 'folder' },
      { label: 'Delete folder', value: 'delete', danger: true, icon: 'trash' }]);
    if (action === 'add') await addFromAll();
    else if (action === 'move') {
      const blocked = descendants(folder.id);
      blocked.add(folder.id);
      const parent = await dropdown(anchor, [
        { label: 'My Files', value: 'none', checked: !parentOf(folder) },
        ...byPath().filter(({ f }) => !blocked.has(f.id)).map(({ f, path }) => ({ label: path, value: f.id, checked: parentOf(folder) === f.id }))
      ]);
      if (parent) await store.patch(folder.id, { parent: parent === 'none' ? null : parent });
    }
    else if (action === 'rename') {
      const name = await ask('Folder name', folder.name);
      if (name) await store.patch(folder.id, { name });
    } else if (action === 'delete' && await confirmDialog('Delete this folder? Its contents move up one level')) {
      const up = parentOf(folder);
      await store.put([
        ...store.all('doc', (d) => d.folder === folder.id).map((d) => ({ ...d, folder: up })),
        ...childrenOf(folder.id).map((f) => ({ ...f, parent: up }))
      ]);
      if (inside) {
        state.section = up ? 'folder' : 'all';
        state.folder = up;
      }
      await store.remove([folder.id]);
    }
  }

  function matches(doc, query) {
    if (doc.title.toLowerCase().includes(query) || doc.text?.toLowerCase().includes(query)) return true;
    return store.all('page', (p) => p.doc === doc.id).some((p) => p.text?.toLowerCase().includes(query))
      || store.all('item', (i) => i.doc === doc.id && i.type === 'text').some((i) => i.text.toLowerCase().includes(query));
  }

  const covers = new Map();
  const BADGES = {
    notebook: '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="#fff" stroke-width="1.4" stroke-linejoin="round" stroke-linecap="round"><path d="M4 1.8h5.2L12 4.6v9.6H4z"/><path d="M9 1.8v3h3"/><path d="M6 8.2h4M6 10.6h4"/></svg>',
    whiteboard: '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="#fff" stroke-width="1.4" stroke-linejoin="round" stroke-linecap="round"><rect x="2" y="2.8" width="12" height="8.4" rx="1.2"/><path d="M4.6 8.6l1.8-2.2 1.6 1.4 2.2-2.6"/><path d="M6 14h4M8 11.2V14"/></svg>'
  };

  function cover(doc) {
    const box = el('div', { class: `cover ${doc.type}` });
    if (doc.type === 'text') {
      box.append(el('p', {}, doc.text.slice(0, 160)));
      return box;
    }
    const wrap = el('span', { class: 'page' });
    box.append(wrap);
    const badge = el('span', { class: 'badge', title: TYPES[doc.type] });
    badge.innerHTML = BADGES[doc.type] ?? '';
    const show = (node) => wrap.replaceChildren(node, badge);
    const page = model.pagesOf(doc.id)[0];
    if (!page) return box;
    const items = model.itemsOf(page.id);
    const key = `${page.id}:${page.u}:${items.length}:${items.reduce((m, i) => Math.max(m, i.u), 0)}`;
    if (covers.has(key)) show(covers.get(key));
    else {
      drawCover(page, items).then((node) => {
        covers.set(key, node);
        show(node);
      }).catch(() => {});
    }
    return box;
  }

  function fitTitle(node, full) {
    node.textContent = full;
    const max = parseFloat(getComputedStyle(node).lineHeight) * 2 + 1;
    if (node.scrollHeight <= max || full.length < 12) return;
    const tail = full.slice(-6);
    let lo = 0;
    let hi = full.length - 6;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      node.textContent = `${full.slice(0, mid)}\u2026${tail}`;
      if (node.scrollHeight <= max) lo = mid;
      else hi = mid - 1;
    }
    node.textContent = `${full.slice(0, lo)}\u2026${tail}`;
  }

  const fitTitles = () => {
    for (const node of grid.querySelectorAll('.name')) fitTitle(node, node.dataset.full);
  };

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
    const folders = childrenOf(null);
    const link = (name, label, section, folder = null) => el('button', {
      class: state.section === section && state.folder === folder ? 'on' : '',
      onclick: () => { Object.assign(state, { section, folder }); picked = null; render(); }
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
      return !d.folder || !store.get(d.folder);
    }).sort(order).slice(0, recent ? 20 : Infinity);

    shown = docs;
    if (picked) for (const id of [...picked]) if (!docs.some((d) => d.id === id)) picked.delete(id);
    const folder = state.folder && store.get(state.folder);
    const trash = state.section === 'trash';
    const toggle = (id) => {
      if (!picked.delete(id)) picked.add(id);
      render();
    };
    if (picked) {
      const count = picked.size;
      const act = (label, onclick, extra = '') => el('button', { class: `act ${extra}`, disabled: !count, onclick }, label);
      heading.replaceChildren(
        el('button', { class: 'bare cancel', 'aria-label': 'Cancel selection', title: 'Cancel selection', onclick: stopSelecting }, '\u00d7'),
        el('label', { class: 'all' },
          el('input', {
            type: 'checkbox', checked: docs.length > 0 && count === docs.length, disabled: !docs.length,
            onchange: (e) => { picked = e.target.checked ? new Set(docs.map((d) => d.id)) : new Set(); render(); }
          }), 'All'),
        el('span', { class: 'count' }, `${count} selected`),
        el('span', { class: 'spacer' }),
        ...(trash
          ? [act('Restore', restoreChosen), act('Delete', destroyChosen, 'danger')]
          : [act('Move to', moveChosen), act('Share', shareChosen), act('Save', saveChosen), act('Delete', trashChosen, 'danger')]));
      heading.classList.add('selecting');
    } else {
      heading.classList.remove('selecting');
      heading.replaceChildren(
        ...(folder && !query ? [null, ...chain(folder).slice(0, -1)].map((c) => el('button', { class: 'bare crumb', onclick: () => goTo(c?.id ?? null) }, c ? c.name : 'My Files', el('span', {}, '\u203a'))) : []),
        query ? 'Search results' : folder ? folder.name : TITLES[state.section] ?? TITLES.all,
        folder && !query ? el('button', { onclick: (e) => folderMenu(folder, e.currentTarget) }, 'Folder options') : '',
        el('span', { class: 'spacer' }),
        (state.section === 'all' || state.section === 'folder') && !query ? el('button', { class: 'labelled', onclick: newFolder }, icon('folder'), 'New Folder') : '',
        docs.length ? el('button', { class: 'labelled', onclick: () => { picked = new Set(); render(); } }, 'Select') : '',
        recent ? '' : el('button', { class: 'labelled sort', onclick: sortMenu }, icon('sort'), SORTS[sort]));
    }

    const folderCards = (state.section === 'all' || state.section === 'folder') && !query && !picked ? childrenOf(state.section === 'folder' ? state.folder : null).map((f) => {
      const count = store.all('doc', (d) => d.folder === f.id && !d.trashed).length + childrenOf(f.id).length;
      return el('article', { class: 'card folder-card' },
        el('button', { class: 'open', onclick: () => goTo(f.id) },
          el('div', { class: 'cover' }, el('span', { class: 'page' }, icon(count ? 'folder-docs' : 'folder'))),
          el('strong', { class: 'name', title: f.name, 'data-full': f.name }, f.name)),
        el('div', { class: 'meta' },
          el('span', {}, `${count} item${count === 1 ? '' : 's'}`),
          el('button', { class: 'bare more', 'aria-label': 'More', title: 'More', onclick: (e) => folderMenu(f, e.currentTarget) }, icon('more'))));
    }) : [];
    grid.replaceChildren(...folderCards, ...(docs.length || folderCards.length ? docs.map((doc) => el('article', { class: `card${picked?.has(doc.id) ? ' picked' : ''}` },
      el('button', {
        class: 'open',
        'aria-pressed': picked ? String(picked.has(doc.id)) : undefined,
        onclick: (e) => (picked ? toggle(doc.id) : doc.trashed ? docMenu(doc, e.currentTarget) : open(doc.id))
      }, cover(doc), el('strong', { class: 'name', title: doc.title, 'data-full': doc.title }, doc.title)),
      picked ? el('span', { class: 'check' }) : '',
      el('div', { class: 'meta' },
        el('span', {}, `${new Date(doc.createdAt).toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' })}${doc.fav ? ' · Favorite' : ''}`),
        picked ? '' : el('button', { class: 'bare more', 'aria-label': 'More', title: 'More', onclick: (e) => docMenu(doc, e.currentTarget) }, icon('more'))))) : [el('p', { class: 'muted' }, 'No documents')]));
    requestAnimationFrame(fitTitles);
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

  new ResizeObserver(debounce(fitTitles, 120)).observe(grid);
  const refresh = debounce(() => { if (!abort.signal.aborted) render(); }, 150);
  const unsubscribe = store.onChange(refresh);
  render();

  return () => {
    abort.abort();
    unsubscribe();
  };
}
