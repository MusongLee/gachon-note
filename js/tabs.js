import * as store from './store.js';
import { el } from './util.js';

const KEY = 'gn.tabs';
const pages = new Map();

const alive = (id) => Boolean(store.get(id)) && !store.get(id).trashed;
const list = () => JSON.parse(localStorage.getItem(KEY) || '[]');
const save = (ids) => localStorage.setItem(KEY, JSON.stringify(ids));

export const rememberPage = (docId, pageId) => pages.set(docId, pageId);
const go = (id) => { location.hash = id ? `doc/${id}${pages.has(id) ? `/${pages.get(id)}` : ''}` : ''; };

export function tabStrip(current) {
  const strip = el('nav', { class: 'doc-tabs' });
  if (!list().includes(current)) save([...list(), current]);

  const close = (id) => {
    const open = list().filter(alive);
    const at = open.indexOf(id);
    const rest = open.filter((other) => other !== id);
    save(list().filter((other) => other !== id));
    if (id === current) go(rest[Math.min(at, rest.length - 1)]);
    else render();
  };

  function render() {
    strip.replaceChildren(...list().filter(alive).map((id) => {
      const { title } = store.get(id);
      return el('div', { class: `doc-tab${id === current ? ' on' : ''}` },
        el('button', { class: 'name', onclick: () => { if (id !== current) go(id); } }, title),
        el('button', { class: 'close', 'aria-label': `Close ${title}`, onclick: () => close(id) }, '×'));
    }));
    strip.querySelector('.on')?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  }

  render();
  return { node: strip, render };
}
