import { el } from './util.js';

function place(stage, node, [x, y]) {
  stage.append(node);
  const left = Math.max(8, Math.min(stage.clientWidth - node.offsetWidth - 8, x - node.offsetWidth / 2));
  const below = y + 22;
  const top = y < stage.clientHeight * 0.45 ? Math.min(below, stage.clientHeight - node.offsetHeight - 8) : 8;
  node.style.left = `${left}px`;
  node.style.top = `${Math.max(8, top)}px`;
}

export function memoPopup(stage, anchor, text, { save, remove, closed }) {
  const area = el('textarea', { placeholder: 'Write a note', 'aria-label': 'Note' });
  area.value = text;
  let open = true;
  const close = (keep = true) => {
    if (!open) return;
    open = false;
    node.remove();
    closed();
    if (keep) save(area.value.trimEnd());
  };
  const node = el('div', { class: 'note memo-note' }, area, el('div', { class: 'note-actions' },
    el('button', { class: 'danger', onclick: () => { close(false); remove(); } }, 'Delete'),
    el('button', { class: 'primary', onclick: () => close() }, 'Done')));
  place(stage, node, anchor);
  if (!text) area.focus();
  return { close };
}

async function viaGoogle(text, target) {
  const query = new URLSearchParams({ client: 'gtx', sl: 'auto', tl: target, dt: 't', q: text });
  const response = await fetch(`https://translate.googleapis.com/translate_a/single?${query}`, { referrerPolicy: 'no-referrer' });
  if (!response.ok) throw new Error('Translation failed');
  const data = await response.json();
  return data?.[0]?.map((part) => part?.[0] ?? '').join('').trim();
}

async function viaMyMemory(text, target) {
  const query = new URLSearchParams({ q: text.slice(0, 480), langpair: `Autodetect|${target}` });
  const response = await fetch(`https://api.mymemory.translated.net/get?${query}`, { referrerPolicy: 'no-referrer' });
  if (!response.ok) throw new Error('Translation failed');
  const data = await response.json();
  return String(data?.responseData?.translatedText ?? '').trim();
}

export async function translateText(text, target) {
  for (const service of [viaGoogle, viaMyMemory]) {
    try {
      const out = await service(text, target);
      if (out) return out;
    } catch {}
  }
  throw new Error('Translation failed');
}

export function translatePopup(stage, anchor, { text, target, fallback }, { closed }) {
  const result = el('p', { class: 'translation' }, 'Translating');
  const open = el('button', { onclick: () => { close(); fallback(); } }, 'Open in Google Translate');
  const original = el('p', { class: 'original' }, text.length > 120 ? `${text.slice(0, 120)}\u2026` : text);
  let alive = true;
  const close = () => {
    if (!alive) return;
    alive = false;
    node.remove();
    closed();
  };
  const node = el('div', { class: 'note translate-note' }, original, result, el('div', { class: 'note-actions' }, open, el('button', { class: 'primary', onclick: close }, 'Done')));
  place(stage, node, anchor);
  translateText(text, target).then((out) => {
    if (!alive) return;
    result.textContent = out;
    place(stage, node, anchor);
  }, () => {
    if (!alive) return;
    result.textContent = 'Could not translate here';
    result.classList.add('failed');
  });
  return { close };
}

export function webAddress(value) {
  const text = value.trim();
  if (!text || (/^[a-z][a-z0-9+.-]*:/i.test(text) && !/^https?:/i.test(text))) return null;
  try {
    const url = new URL(/^https?:/i.test(text) ? text : `https://${text}`);
    return url.hostname.includes('.') ? url.href : null;
  } catch {
    return null;
  }
}

export function linkPopup(stage, anchor, { number, url, count }, { save, remove, closed }) {
  const page = el('input', { type: 'text', inputmode: 'numeric', placeholder: `Page number (1-${count})`, 'aria-label': 'Link page number', value: number ? String(number) : '' });
  const address = el('input', { type: 'text', inputmode: 'url', placeholder: 'or web address', 'aria-label': 'Link web address', value: url ?? '', autocapitalize: 'off', autocorrect: 'off' });
  const error = el('p', { class: 'note-error', hidden: true });
  const close = () => {
    node.remove();
    closed();
  };
  const submit = (e) => {
    e.preventDefault();
    let value;
    if (address.value.trim()) value = { url: webAddress(address.value) };
    else value = { number: Number(page.value.trim()) };
    if (value.url || (Number.isInteger(value.number) && value.number >= 1 && value.number <= count)) {
      close();
      save(value);
    } else {
      error.textContent = address.value.trim() ? 'Enter a web address like example.com' : `Enter a page from 1 to ${count}`;
      error.hidden = false;
    }
  };
  const node = el('form', { class: 'note link-note', onsubmit: submit }, page, address, error, el('div', { class: 'note-actions' },
    remove && el('button', { type: 'button', class: 'danger', onclick: () => { close(); remove(); } }, 'Delete'),
    el('button', { type: 'button', onclick: close }, 'Cancel'),
    el('button', { type: 'submit', class: 'primary' }, 'Save')));
  place(stage, node, anchor);
  return { close };
}
