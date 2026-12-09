import { el, icon } from './util.js';

const KEY = 'gn.display';

export const display = {
  flow: 'vertical',
  fit: 'width',
  theme: 'original',
  brightness: 100,
  awake: false,
  ...JSON.parse(localStorage.getItem(KEY) || '{}')
};

export function displayPopup(anchor, onChange) {
  const abort = new AbortController();
  const close = () => {
    abort.abort();
    layer.remove();
  };
  const set = (key, value) => {
    display[key] = value;
    localStorage.setItem(KEY, JSON.stringify(display));
    onChange(key);
  };
  const choices = (key, list) => el('div', { class: 'choices' }, list.map(([value, label, name]) => el('button', {
    class: display[key] === value ? 'on' : '',
    'data-value': value,
    onclick: (e) => {
      set(key, value);
      for (const button of e.currentTarget.parentNode.children) button.classList.toggle('on', button.dataset.value === value);
    }
  }, name && icon(name), el('span', {}, label))));
  const awake = el('input', { type: 'checkbox', role: 'switch', checked: display.awake, disabled: !navigator.wakeLock, onchange: (e) => set('awake', e.target.checked) });
  const panel = el('div', { class: 'view-settings', role: 'dialog', 'aria-label': 'View Settings' },
    el('h3', {}, 'View Settings'),
    choices('flow', [['vertical', 'Vertical Scroll', 'view-vertical'], ['horizontal', 'Horizontal Scroll', 'view-horizontal'], ['two', 'Two pages', 'view-two']]),
    choices('fit', [['width', 'Fit Width', 'fit-width'], ['page', 'Fit Page', 'fit-page']]),
    el('div', { class: 'brightness' }, icon('bright-low'),
      el('input', { type: 'range', min: '35', max: '100', value: String(display.brightness), 'aria-label': 'Brightness', oninput: (e) => set('brightness', Number(e.target.value)) }),
      icon('bright-high')),
    choices('theme', [['original', 'Original'], ['warm', 'Warm'], ['dark', 'Dark']]),
    el('label', { class: 'switch-row' }, el('span', {}, 'Keep iPad Awake'), awake));
  const layer = el('div', { class: 'menu-layer', onclick: (e) => { if (e.target === layer) close(); } }, panel);
  document.body.append(layer);
  const box = anchor.getBoundingClientRect();
  panel.style.top = `${box.bottom + 6}px`;
  panel.style.left = `${Math.max(8, Math.min(innerWidth - panel.offsetWidth - 8, box.right - panel.offsetWidth))}px`;
  addEventListener('keydown', (e) => { if (e.key === 'Escape') close(); }, { signal: abort.signal });
  addEventListener('hashchange', close, { signal: abort.signal });
}
