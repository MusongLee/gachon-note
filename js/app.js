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
    root.replaceChildren(el('div', { class: 'login' }, el('p', {}, 'Loading the document'),
      el('button', { onclick: () => { location.hash = ''; } }, 'My Files')));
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
        await enter({ email: 'local', name: 'Trial mode', local: true });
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
  }, auth.configured() ? 'Sign in with your Gachon Google account' : 'Start in trial mode');
  root.replaceChildren(el('div', { class: 'login' },
    el('h1', {}, el('img', { src: 'icons/logo.png', alt: 'G-Note', class: 'login-logo' })),
    el('p', {}, auth.configured()
      ? `Only @${config.domain} accounts can be used`
      : 'Google sign-in is not set up yet. Notes are saved on this device only'),
    button,
    el('small', {}, 'Unofficial student-made app, not affiliated with Gachon University')));
  if (auth.configured()) auth.loadGoogle().catch(() => {});
}

addEventListener('hashchange', route);
const saved = auth.profile();
if (auth.configured() && saved) enter(saved).catch((error) => toast(error.message));
else showLogin();

document.documentElement.classList.toggle('standalone', navigator.standalone === true);
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
