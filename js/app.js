import config from '../config.js';
import * as auth from './auth.js';
import * as store from './store.js';
import * as sync from './sync.js';
import { openLibrary, markOpened } from './library.js';
import { openEditor } from './editor.js';
import { openTextDoc } from './textdoc.js';
import { el, toast } from './util.js';

const root = document.getElementById('app');
let user = null;
let close = null;
let waiting = null;

function route() {
  close?.();
  waiting?.();
  close = waiting = null;
  if (!user) return;
  const [, docId, pageId] = location.hash.match(/^#doc\/([^/]+)\/?(.*)$/) ?? [];
  if (!docId) {
    close = openLibrary(root, user, leave);
    return;
  }
  const doc = store.get(docId);
  if (!doc) {
    root.replaceChildren(el('div', { class: 'login' }, el('p', {}, '문서를 불러오는 중입니다'),
      el('button', { onclick: () => { location.hash = ''; } }, '보관함')));
    waiting = store.onChange(() => { if (store.get(docId)) route(); });
  } else if (doc.trashed) location.hash = '';
  else {
    markOpened(docId);
    close = doc.type === 'text' ? openTextDoc(root, docId) : openEditor(root, docId, pageId);
  }
}

async function enter(next) {
  user = next;
  await store.open(next.email);
  navigator.storage?.persist?.();
  if (!next.local) sync.start();
  route();
}

function leave() {
  sync.stop();
  close?.();
  close = null;
  user = null;
  auth.signOut();
  history.replaceState(null, '', location.pathname);
  showLogin();
}

function showLogin() {
  const button = el('button', {
    class: 'primary',
    onclick: async () => {
      if (!auth.configured()) {
        await enter({ email: 'local', name: '체험 모드', local: true });
        return;
      }
      button.disabled = true;
      try {
        await enter(await auth.signIn());
      } catch (error) {
        toast(error.message);
        button.disabled = false;
      }
    }
  }, auth.configured() ? '가천대 Google 계정으로 로그인' : '체험 모드로 시작');
  root.replaceChildren(el('div', { class: 'login' },
    el('h1', {}, el('img', { src: 'icons/logo.png', alt: 'G-Note', class: 'login-logo' })),
    el('p', {}, auth.configured()
      ? `@${config.domain} 계정만 사용할 수 있습니다`
      : '구글 로그인이 아직 설정되지 않았습니다. 지금은 이 기기에만 저장됩니다'),
    button,
    el('small', {}, '가천대학교와 관련 없는 학생 제작 비공식 앱입니다')));
  if (auth.configured()) auth.loadGoogle().catch(() => {});
}

addEventListener('hashchange', route);
const saved = auth.profile();
if (auth.configured() && saved) enter(saved).catch((error) => toast(error.message));
else showLogin();

if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
