import * as auth from './auth.js';
import * as store from './store.js';
import * as sync from './sync.js';
import { openLibrary, markOpened } from './library.js';
import { openEditor } from './editor.js';
import { openTextDoc } from './textdoc.js';
import { el, toast } from './util.js';
import { recoverRecordings } from './audio.js';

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
    localStorage.removeItem('gn.last');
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
    localStorage.setItem('gn.last', docId);
    close = doc.type === 'text' ? openTextDoc(root, docId) : openEditor(root, docId, pageId);
  }
}

async function enter(next) {
  user = next;
  await store.open(next.email);
  navigator.storage?.persist?.();
  if (next.local) localStorage.setItem('gn.trial', '1');
  else sync.start();
  if (!next.local) {
    auth.completeProfile().then((full) => {
      if (!full?.picture || user !== next || next.picture) return;
      user = full;
      if (!location.hash) route();
    }).catch(() => {});
  }
  const last = localStorage.getItem('gn.last');
  if (!location.hash && last && store.get(last) && !store.get(last).trashed) history.replaceState(null, '', `#doc/${last}`);
  route();
  recoverRecordings().then((count) => { if (count) toast('An interrupted recording was recovered'); }).catch(() => {});
}

async function leave(erase = false) {
  const email = user?.email;
  sync.stop();
  close?.();
  close = null;
  user = null;
  if (erase && email) {
    await store.wipe(email);
    for (const key of Object.keys(localStorage)) if (/^gn\.(opened|tabs|view:)/.test(key)) localStorage.removeItem(key);
  }
  auth.signOut();
  localStorage.removeItem('gn.trial');
  localStorage.removeItem('gn.last');
  history.replaceState(null, '', location.pathname);
  showLogin();
}

function showLogin() {
  const google = auth.configured();
  const button = el('button', {
    class: google ? 'google' : 'primary',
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
  }, google ? [el('img', { src: 'icons/google-g.svg', alt: '' }), el('span', {}, 'Sign in with Google')] : 'Start in trial mode');
  root.replaceChildren(el('div', { class: 'login' },
    el('h1', {}, el('img', { src: 'icons/logo.png', alt: 'G-Note', class: 'login-logo' })),
    el('p', {}, auth.configured()
      ? 'Your notes are saved in your own Google Drive'
      : 'Google sign-in is not set up yet. Notes are saved on this device only'),
    button,
    el('small', {}, 'Unofficial student-made app, not affiliated with Gachon University'),
    el('small', { class: 'legal' }, el('a', { href: 'privacy.html', target: '_blank', rel: 'noopener' }, 'Privacy Policy'), ' / ', el('a', { href: 'terms.html', target: '_blank', rel: 'noopener' }, 'Terms of Service'))));
  if (auth.configured()) auth.loadGoogle().catch(() => {});
}

addEventListener('hashchange', route);
const saved = auth.profile();
if (auth.configured() && saved) enter(saved).catch((error) => toast(error.message));
else if (!auth.configured() && localStorage.getItem('gn.trial')) enter({ email: 'local', name: 'Trial mode', local: true }).catch((error) => toast(error.message));
else showLogin();

document.documentElement.classList.toggle('standalone', navigator.standalone === true);
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
