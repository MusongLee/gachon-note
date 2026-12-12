import * as sync from './sync.js';
import * as store from './store.js';
import { el, icon, toast, confirmDialog, openDialog } from './util.js';

const PENCIL = 'gn.pencilOnly';
const FEEDBACK = 'https://open.kakao.com/o/sRBVtF0i';

export const pencilOnly = () => localStorage.getItem(PENCIL) === '1';

export const pencilSwitch = () => el('label', { class: 'switch-row' }, el('span', {}, 'Apple Pencil Only', el('small', {}, 'Fingers only scroll and zoom')),
  el('input', { type: 'checkbox', role: 'switch', checked: pencilOnly(), onchange: (e) => localStorage.setItem(PENCIL, e.target.checked ? '1' : '') }));

async function clearCache() {
  const ok = await confirmDialog('Clear downloaded files from this device? Google Drive is not touched. Opening them again needs internet', 'Clear');
  if (!ok) return;
  try {
    const { bytes, count, kept } = await sync.freeSpace();
    const freed = count ? `Cleared ${(bytes / 1048576).toFixed(1)} MB` : 'Nothing to clear';
    toast(kept ? `${freed}. Kept ${kept} not on Drive yet` : freed);
  } catch (error) {
    console.warn(error);
    toast(error.message);
  }
}

async function signOutFlow(user, onSignOut) {
  if (user.local) return onSignOut(false);
  const waiting = (await store.pending()).length + (await store.blobEntries()).filter((b) => !b.uploaded).length;
  const choice = await openDialog('Sign out?', el('p', { class: 'dialog-note' },
    'Your notes stay in Google Drive. Erasing also removes the notes, PDFs and recordings stored on this device. Use it on a shared computer.',
    waiting ? el('strong', {}, ` ${waiting} item${waiting === 1 ? ' has' : 's have'} not synced yet and would be lost.`) : ''), [
    { label: 'Cancel', value: () => null },
    { label: 'Sign Out', class: 'primary', value: () => 'keep' },
    { label: 'Sign Out & Erase', class: 'danger', value: () => 'erase' }
  ]);
  if (choice) onSignOut(choice === 'erase');
}

const copyFeedback = () => navigator.clipboard.writeText(FEEDBACK).then(
  () => toast('링크가 복사되었습니다'),
  () => toast(FEEDBACK));

function openMenu(anchor, user, onSignOut) {
  const abort = new AbortController();
  const close = () => {
    abort.abort();
    layer.remove();
  };
  const then = (action) => () => {
    close();
    action();
  };
  const place = () => {
    const box = anchor.getBoundingClientRect();
    menu.style.top = `${Math.max(8, box.top - menu.offsetHeight - 8)}px`;
    menu.style.left = `${Math.max(8, Math.min(innerWidth - menu.offsetWidth - 8, box.left - 20))}px`;
  };
  const contact = el('div', { class: 'contact', hidden: true },
    el('a', { href: FEEDBACK, target: '_blank', rel: 'noopener noreferrer', onclick: () => setTimeout(close) }, 'Open Chat'),
    el('button', { onclick: then(copyFeedback) }, 'Copy Link'));
  const menu = el('div', { class: 'menu account-menu' },
    el('button', { disabled: Boolean(user.local), onclick: then(clearCache) }, 'Clear Local Cache'),
    el('button', {
      'aria-expanded': 'false',
      onclick: (e) => {
        contact.hidden = !contact.hidden;
        e.currentTarget.setAttribute('aria-expanded', String(!contact.hidden));
        place();
      }
    }, 'Bug Report & Contact', el('small', {}, 'KakaoTalk Open Chat')),
    contact,
    el('button', { class: 'danger', onclick: then(() => signOutFlow(user, onSignOut)) }, user.local ? 'Exit Trial Mode' : 'Sign Out'));
  const layer = el('div', { class: 'menu-layer', onclick: (e) => { if (e.target === layer) close(); } }, menu);
  document.body.append(layer);
  place();
  addEventListener('keydown', (e) => { if (e.key === 'Escape') close(); }, { signal: abort.signal });
  addEventListener('hashchange', close, { signal: abort.signal });
  addEventListener('resize', close, { signal: abort.signal });
}

export function accountBar(user, onSignOut) {
  const initial = el('span', { class: 'avatar' }, [...user.name.trim()][0] ?? '?');
  const photo = user.picture ? el('img', { class: 'avatar', src: user.picture, alt: '', referrerpolicy: 'no-referrer', onerror: (e) => e.target.replaceWith(initial) }) : initial;
  return el('div', { class: 'account' },
    photo,
    el('span', { class: 'account-name', title: user.email }, user.name),
    el('button', { class: 'chevron', 'aria-label': 'Account settings', title: 'Account settings', onclick: (e) => openMenu(e.currentTarget, user, onSignOut) }, icon('settings')));
}
