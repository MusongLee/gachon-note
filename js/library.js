import * as store from './store.js';
import * as model from './model.js';
import { exportDoc, pageCanvas } from './export.js';
import { el, ask, confirmDialog, choose, pickFile, toast, debounce, uid, icon } from './util.js';
import { syncBadge } from './status.js';

const TYPES = { notebook: '노트북', whiteboard: '화이트보드', text: '텍스트 문서' };
const state = { section: 'all', folder: null, query: '' };

export function openLibrary(root, user, onSignOut) {
  const abort = new AbortController();
  const grid = el('div', { class: 'grid' });
  const nav = el('nav', { class: 'side' });
  const heading = el('h2');
  const search = el('input', {
    type: 'search', placeholder: '제목, 글상자, PDF 본문 검색', value: state.query,
    oninput: (e) => { state.query = e.target.value; render(); }
  });

  const open = (id) => { location.hash = `doc/${id}`; };

  async function create(type) {
    const title = await ask(`새 ${TYPES[type]} 이름`, `새 ${TYPES[type]}`);
    if (title) open((await model.createDoc(type, title, state.folder)).id);
  }

  async function importFiles() {
    for (const file of await pickFile('application/pdf', true)) {
      toast(`${file.name} 가져오는 중`);
      try {
        await model.importPdf(file, state.folder);
      } catch (error) {
        console.warn(error);
        toast(`${file.name}: 열 수 없는 PDF입니다`);
      }
    }
  }

  async function newFolder() {
    const name = await ask('새 폴더 이름');
    if (name) await store.put([{ id: uid(), kind: 'folder', name }]);
  }

  async function docMenu(doc) {
    if (doc.trashed) {
      const action = await choose(doc.title, [{ label: '복원', value: 'restore' }, { label: '영구 삭제', value: 'destroy' }]);
      if (action === 'restore') await store.patch(doc.id, { trashed: 0 });
      if (action === 'destroy' && await confirmDialog(`"${doc.title}"을 영구 삭제할까요? 되돌릴 수 없습니다`)) await model.destroyDoc(doc.id);
      return;
    }
    const action = await choose(doc.title, [
      { label: '이름 변경', value: 'rename' },
      { label: doc.fav ? '즐겨찾기 해제' : '즐겨찾기', value: 'fav' },
      { label: '폴더 이동', value: 'move' },
      { label: '복제', value: 'copy' },
      { label: 'PDF 내보내기', value: 'export' },
      { label: '휴지통으로', value: 'trash' }
    ]);
    if (action === 'rename') {
      const title = await ask('이름 변경', doc.title);
      if (title) await store.patch(doc.id, { title });
    } else if (action === 'fav') await store.patch(doc.id, { fav: !doc.fav });
    else if (action === 'move') {
      const folder = await choose('이동할 폴더', [
        { label: '폴더 없음', value: 'none' },
        ...store.all('folder').map((f) => ({ label: f.name, value: f.id }))
      ]);
      if (folder) await store.patch(doc.id, { folder: folder === 'none' ? null : folder });
    } else if (action === 'copy') await model.duplicateDoc(doc.id);
    else if (action === 'export') await exportDoc(doc.id).catch(() => toast('내보내지 못했습니다'));
    else if (action === 'trash') await store.patch(doc.id, { trashed: Date.now() });
  }

  async function folderMenu() {
    const folder = store.get(state.folder);
    const action = await choose(folder.name, [{ label: '이름 변경', value: 'rename' }, { label: '폴더 삭제', value: 'delete' }]);
    if (action === 'rename') {
      const name = await ask('폴더 이름', folder.name);
      if (name) await store.patch(folder.id, { name });
    } else if (action === 'delete' && await confirmDialog('폴더를 삭제할까요? 안의 문서는 남습니다')) {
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
      pageCanvas(page, 0.35).then(({ canvas }) => {
        covers.set(key, canvas);
        box.replaceChildren(canvas);
      }).catch(() => {});
    }
    return box;
  }

  function render() {
    const folders = store.all('folder').sort((a, b) => a.name.localeCompare(b.name, 'ko'));
    const link = (label, section, folder = null) => el('button', {
      class: state.section === section && state.folder === folder ? 'on' : '',
      onclick: () => { Object.assign(state, { section, folder }); render(); }
    }, label);
    nav.replaceChildren(
      link('전체 문서', 'all'),
      link([icon('favorite'), '즐겨찾기'], 'fav'),
      link('휴지통', 'trash'),
      el('hr'),
      ...folders.map((f) => link(f.name, 'folder', f.id)),
      el('button', { class: 'ghost', onclick: newFolder }, '새 폴더'));

    const query = state.query.trim().toLowerCase();
    const docs = store.all('doc', (d) => {
      if (state.section === 'trash') return d.trashed && (!query || matches(d, query));
      if (d.trashed) return false;
      if (query) return matches(d, query);
      if (state.section === 'fav') return d.fav;
      if (state.section === 'folder') return d.folder === state.folder;
      return true;
    }).sort((a, b) => b.createdAt - a.createdAt);

    const folder = state.folder && store.get(state.folder);
    heading.replaceChildren(
      query ? '검색 결과' : folder ? folder.name : { all: '전체 문서', fav: '즐겨찾기', trash: '휴지통' }[state.section] ?? '전체 문서',
      folder && !query ? el('button', { onclick: folderMenu }, '폴더 관리') : '');

    grid.replaceChildren(...(docs.length ? docs.map((doc) => el('article', { class: 'card' },
      el('button', { class: 'open', onclick: () => (doc.trashed ? docMenu(doc) : open(doc.id)) }, cover(doc), el('strong', {}, doc.title)),
      el('div', { class: 'meta' },
        el('span', {}, `${TYPES[doc.type]}${doc.fav ? ' · 즐겨찾기' : ''}`),
        el('button', { onclick: () => docMenu(doc) }, '더보기')))) : [el('p', { class: 'muted' }, '문서가 없습니다')]));
  }

  root.replaceChildren(el('div', { class: 'library' },
    el('header', { class: 'bar' },
      el('strong', { class: 'brand' }, '가천노트'),
      search,
      syncBadge(abort.signal),
      el('span', { class: 'spacer' }),
      el('span', { class: 'muted' }, user.name),
      el('button', { onclick: onSignOut }, user.local ? '나가기' : '로그아웃')),
    el('div', { class: 'bar sub' },
      el('button', { onclick: () => create('notebook') }, icon('new'), '새 노트북'),
      el('button', { onclick: importFiles }, 'PDF 가져오기'),
      el('button', { onclick: () => create('whiteboard') }, '새 화이트보드'),
      el('button', { onclick: () => create('text') }, '새 텍스트 문서')),
    el('div', { class: 'body' }, nav, el('main', {}, heading, grid))));

  const refresh = debounce(() => { if (!abort.signal.aborted) render(); }, 150);
  const unsubscribe = store.onChange(refresh);
  render();

  return () => {
    abort.abort();
    unsubscribe();
  };
}
