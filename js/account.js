import * as sync from './sync.js';
import { el, icon, toast, confirmDialog } from './util.js';

const PENCIL = 'gn.pencilOnly';
const FEEDBACK = 'https://github.com/gc-note/gc-note.github.io/issues/new';

export const pencilOnly = () => localStorage.getItem(PENCIL) === '1';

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
  const menu = el('div', { class: 'menu account-menu' },
    el('button', { disabled: true }, 'Handwriting Correction', el('small', {}, 'Coming soon')),
    el('label', { class: 'switch-row' }, el('span', {}, 'Apple Pencil Only', el('small', {}, 'Fingers only scroll and zoom')),
      el('input', { type: 'checkbox', role: 'switch', checked: pencilOnly(), onchange: (e) => localStorage.setItem(PENCIL, e.target.checked ? '1' : '') })),
    el('button', { disabled: Boolean(user.local), onclick: then(clearCache) }, 'Clear Local Cache'),
    el('a', { href: FEEDBACK, target: '_blank', rel: 'noopener noreferrer', onclick: () => setTimeout(close) }, 'Report a Bug or Suggest a Feature'),
    el('button', { class: 'danger', onclick: then(onSignOut) }, user.local ? 'Exit Trial Mode' : 'Sign Out'));
  const layer = el('div', { class: 'menu-layer', onclick: (e) => { if (e.target === layer) close(); } }, menu);
  document.body.append(layer);
  const box = anchor.getBoundingClientRect();
  menu.style.top = `${Math.max(8, box.top - menu.offsetHeight - 8)}px`;
  menu.style.left = `${Math.max(8, Math.min(innerWidth - menu.offsetWidth - 8, box.left - 20))}px`;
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
