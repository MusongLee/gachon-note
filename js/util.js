export const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 9);

export const icon = (name) => el('img', { src: `icons/ui/${name}.png`, alt: '', class: 'icon', draggable: 'false' });

export function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
    else if (k === 'class') node.className = v;
    else if (k in node && typeof v !== 'string') node[k] = v;
    else node.setAttribute(k, v === true ? '' : v);
  }
  node.append(...children.flat().filter((c) => c !== null && c !== undefined && c !== false));
  return node;
}

export function debounce(fn, ms) {
  let t;
  return (...args) => {
    clearTimeout(t);
    t = setTimeout(() => fn(...args), ms);
  };
}

export function toast(message) {
  const node = el('div', { class: 'toast' }, message);
  document.body.append(node);
  setTimeout(() => node.remove(), 3200);
}

function openDialog(title, body, actions) {
  return new Promise((resolve) => {
    const dialog = el('dialog', { class: 'dialog' });
    const close = (value) => {
      dialog.close();
      dialog.remove();
      resolve(value);
    };
    dialog.append(
      el('h3', {}, title),
      body ?? '',
      el('div', { class: 'dialog-actions' }, actions.map((a) =>
        el('button', { class: a.class, onclick: () => close(a.value()) }, a.label)))
    );
    dialog.addEventListener('cancel', (e) => { e.preventDefault(); close(null); });
    document.body.append(dialog);
    dialog.showModal();
  });
}

export function ask(title, value = '') {
  const input = el('input', { type: 'text', value });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.isComposing) input.closest('dialog').querySelector('.primary').click();
  });
  return openDialog(title, input, [
    { label: 'Cancel', value: () => null },
    { label: 'OK', class: 'primary', value: () => input.value.trim() || null }
  ]);
}

export const confirmDialog = (title, okLabel = 'Delete') => openDialog(title, null, [
  { label: 'Cancel', value: () => false },
  { label: okLabel, class: 'primary', value: () => true }
]);

export const choose = (title, options) => openDialog(title, null, [
  ...options.map((o) => ({ label: o.label, value: () => o.value })),
  { label: 'Cancel', value: () => null }
]);

export function download(blob, name) {
  const url = URL.createObjectURL(blob);
  const a = el('a', { href: url, download: name.replace(/[\\/:*?"<>|]/g, '_') });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}

export function pickFile(accept, multiple = false) {
  return new Promise((resolve) => {
    const input = el('input', { type: 'file', accept, multiple, hidden: true });
    input.addEventListener('change', () => { resolve([...input.files]); input.remove(); });
    input.addEventListener('cancel', () => { resolve([]); input.remove(); });
    document.body.append(input);
    input.click();
  });
}
