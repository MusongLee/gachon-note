import * as store from './store.js';
import * as sync from './sync.js';
import * as pdf from './pdf.js';
import { pagesOf, itemsOf, recordingsOf, newPage, pdfPages } from './model.js';
import { drawItem, drawStroke, drawTemplate, textHeight, linkWidth, MARK_COLORS, FONT, TAPE_SOLIDS, TAPE_PATTERNS, tapeSwatch } from './render.js';
import { cropSquare } from './cropper.js';
import { display, displayPopup } from './display.js';
import { memoPopup, linkPopup, translatePopup, webAddress } from './popups.js';
import { search } from './search.js';
import { pencilOnly, pencilSwitch } from './account.js';
import { HOLD, recognize, snapEnabled, snapSwitch } from './shapesnap.js';
import { smoothStroke, smoothingControl } from './smooth.js';
import { bounds, hits, densify, dist, transform, cluster } from './geometry.js';
import { createRecorder, createPlayer } from './audio.js';
import { exportDoc, exportImage, pageCanvas } from './export.js';
import { el, uid, toast, confirmDialog, pickFile, debounce, icon, tinted, dropdown, popover, download } from './util.js';
import { syncBadge } from './status.js';
import { configured, stale, renew } from './auth.js';
import * as pdftext from './pdftext.js';
import { tabStrip, rememberPage } from './tabs.js';

const TOOLS = [['pen', 'Pen'], ['hl', 'Highlighter'], ['eraser', 'Eraser'], ['shape', 'Shapes'], ['text', 'Text Box'], ['tape', 'Masking Tape']];
const PEN_COLORS = ['#111827', '#dc2626', '#2563eb', '#9333ea', '#16a34a'];
const HL_COLORS = ['#facc15', '#f472b6', '#a3e635', '#38bdf8', '#fb923c'];
const TINTED = { pen: 'color', hl: 'hlColor', 'mark-hl': 'markColor', tape: 'tape' };
const PAGE_GAP = 18;
const MARGIN = 12;
const FIT_GAP = 28;
const GROUP_GAP = 12;
const ERASERS = [[6, 'Small', 12], [12, 'Medium', 20], [24, 'Large', 30]];
const AUDIO = { size: 36, min: 24, max: 72 };
const MARKS = [['mark-hl', 'Highlight text'], ['mark-ul', 'Underline text'], ['mark-st', 'Strikethrough text']];
const MEMO = 23;
const MARKER_COLORS = HL_COLORS;
const LINK_HEIGHT = 22;
const FIXED = ['image', 'audio', 'mark', 'memo', 'link'];
const sessions = new Map();
let mode = 'annotate';
const stored = JSON.parse(localStorage.getItem('gn.prefs') || '{}');
const prefs = {
  tool: 'pen',
  color: '#111827',
  hlColor: '#facc15',
  size: 2,
  penSize: 2,
  pressure: true,
  hlSize: 2,
  hlOpacity: 0.25,
  eraserSize: 12,
  shape: 'line',
  eraser: 'partial',
  finger: false,
  markColor: MARKER_COLORS[0],
  recent: {},
  tape: TAPE_SOLIDS[0],
  tapeSize: 18,
  ...stored,
  ...(stored.version !== 2 && { eraser: 'partial', version: 2 })
};
if (prefs.markColor === '#e5ff00') prefs.markColor = MARKER_COLORS[0];
const recentOf = (key, colors) => {
  const color = prefs.recent?.[key] ?? prefs[key];
  return colors.includes(color) ? null : color;
};
if (![...TOOLS, ...MARKS].some(([id]) => id === prefs.tool)) prefs.tool = null;
if (!ERASERS.some(([size]) => size === prefs.eraserSize)) prefs.eraserSize = 12;
const savePrefs = () => localStorage.setItem('gn.prefs', JSON.stringify(prefs));
addEventListener('gn:leave-tab', () => {
  prefs.tool = null;
  savePrefs();
});
let clipboard = [];
let pageClip = null;

export function openEditor(root, docId, startPage) {
  const abort = new AbortController();
  const { signal } = abort;
  const view = { s: 1, x: 0, y: 0 };
  const pointers = new Map();
  const session = sessions.get(docId) ?? { undo: [], redo: [] };
  sessions.set(docId, session);
  const { undo: undoStack, redo: redoStack } = session;
  let page = pagesOf(docId).find((p) => p.id === (startPage || session.page)) ?? pagesOf(docId)[0];
  let chipTimer = 0;
  let jumping = false;
  let scrubbing = false;
  let focused = false;
  let words = null;
  let pressTimer = 0;
  let holdTimer = 0;
  let placing = null;
  let note = null;
  let found = null;
  let tapped = null;
  let replaying = false;
  let right = null;
  let searches = 0;
  let unit = { w: 0, h: 0 };
  let scrollerTimer = 0;
  let backTimer = 0;
  let wake = null;
  let waking = false;
  let source = null;
  let gesture = null;
  let selection = new Set();
  let selectionPage = null;
  let preview = null;
  let layout = [];
  let content = { w: 0, h: 0 };
  let index = null;
  let size = { w: 0, h: 0 };
  let momentum = 0;
  let buttonPointer = '';
  let popOpen = false;
  let tapeDeleting = false;
  const revealed = new Set();
  let rendering = false;
  let renderTimer = 0;
  const backgrounds = new Map();
  const details = new Map();
  let detailTimer = 0;
  let detailing = false;
  let penUntil = 0;
  let textEditor = null;
  let recorder = null;
  let startingRecorder = false;
  let playback = null;
  let panel = null;
  let frame = 0;
  let liveFrame = 0;
  let spaceDown = false;

  const base = el('canvas', { class: 'layer' });
  const live = el('canvas', { class: 'layer' });
  const photos = el('canvas', { class: 'photos' });
  const stage = el('div', { class: 'stage' }, base, photos, live);
  const side = el('aside', { class: 'side', hidden: true });
  const pageChip = el('button', { class: 'page-chip', onclick: openJump });
  const jumper = el('form', { class: 'jumper', hidden: true, onsubmit: jump },
    el('input', { type: 'text', inputmode: 'numeric', pattern: '[0-9]*', placeholder: 'Page number', 'aria-label': 'Page number' }),
    el('button', { type: 'submit' }, 'Go'));
  const options = el('div', { class: 'options' });
  const pop = el('div', { class: 'pop', hidden: true });
  const dot = el('button', { class: 'dot', 'aria-label': 'Tool settings', onclick: () => { popOpen = !popOpen; renderOptions(); } });
  const isBoard = store.get(docId).type === 'whiteboard';
  if (isBoard && MARKS.some(([id]) => id === prefs.tool)) prefs.tool = null;
  const toolButton = ([id, label]) => el('button', {
    'data-tool': id,
    'aria-label': label,
    title: label,
    onpointerdown: (e) => { buttonPointer = e.pointerType; },
    onclick: () => setTool(id)
  }, TINTED[id] ? tinted(id) : icon(id));
  const placeButton = (kind, label) => el('button', { class: 'iconic', 'data-place': kind, 'aria-label': label, title: label, onclick: () => setPlacing(kind) }, icon(kind));
  const iconButton = (name, label, onclick) => el('button', { class: 'iconic', 'aria-label': label, title: label, onclick }, icon(name));
  const toolbar = el('div', { class: 'tools' },
    TOOLS.map(toolButton),
    el('span', { class: 'divider' }),
    isBoard ? null : MARKS.map(toolButton),
    placeButton('memo', 'Memo'),
    iconButton('photo', 'Photo', addImage));
  const recordButton = iconButton('record', 'Record', toggleRecording);
  const redoButton = iconButton('redo', 'Redo', () => history(redoStack, undoStack, 'after'));
  let undoHold = 0;
  let undoHeld = false;
  const undoButton = el('button', {
    class: 'iconic', 'aria-label': 'Undo', title: 'Undo',
    onpointerdown: () => {
      undoHeld = false;
      clearTimeout(undoHold);
      undoHold = setTimeout(() => {
        undoHeld = true;
        const close = popover(undoButton, 'history-menu',
          el('button', { disabled: !undoStack.length, onclick: () => { close(); history(undoStack, redoStack, 'before'); } }, icon('undo'), 'Undo'),
          el('button', { disabled: !redoStack.length, onclick: () => { close(); history(redoStack, undoStack, 'after'); } }, icon('redo'), 'Redo'));
      }, 450);
    },
    onpointerup: () => clearTimeout(undoHold),
    onpointerleave: () => clearTimeout(undoHold),
    oncontextmenu: (e) => e.preventDefault(),
    onclick: () => {
      if (!undoHeld) history(undoStack, redoStack, 'before');
      undoHeld = false;
    }
  }, icon('undo'));
  const bare = (name, label, onclick) => el('button', { class: 'bare', 'aria-label': label, title: label, onclick }, icon(name));
  const pageTools = el('div', { class: 'tools' },
    iconButton('page-add', 'Add Page', addMenu),
    iconButton('page-delete', 'Delete Page', deletePage),
    isBoard ? null : placeButton('link', 'Link'),
    iconButton('more', 'More page options', pageMenu));
  const pills = el('div', { class: 'pills' }, [['annotate', 'Annotate'], ['page', 'Page']]
    .filter(([id]) => id === 'annotate' || !isBoard)
    .map(([id, label]) => el('button', { 'data-mode': id, onclick: () => setMode(id) }, label)));
  let bookmarkHold = 0;
  let bookmarkHeld = false;
  const bookmarkButton = el('button', {
    class: 'bare', 'aria-label': 'Bookmark', title: 'Bookmark',
    onpointerdown: () => {
      bookmarkHeld = false;
      clearTimeout(bookmarkHold);
      bookmarkHold = setTimeout(() => { bookmarkHeld = true; toggleRight('bookmarks'); }, 450);
    },
    onpointerup: () => clearTimeout(bookmarkHold),
    onpointerleave: () => clearTimeout(bookmarkHold),
    oncontextmenu: (e) => e.preventDefault(),
    onclick: () => {
      if (!bookmarkHeld && page) commit([{ ...page, bookmark: !page.bookmark }]);
      bookmarkHeld = false;
    }
  }, icon('bookmark'));
  const moreButton = bare('more', 'More', (e) => moreMenu(e.currentTarget));
  const extras = el('div', { class: 'extras' },
    isBoard ? null : [
      bare('search', 'Search', () => toggleRight('search')),
      bookmarkButton,
      el('button', { class: 'bare list-button', 'aria-label': 'Bookmark list', title: 'Bookmark list', onclick: () => toggleRight('bookmarks') }, '▾'),
      bare('text-size', 'View Settings', (e) => displayPopup(e.currentTarget, applyDisplay))],
    moreButton);
  const lead = el('div', { class: 'lead' },
    bare('back', 'My Files', () => { location.hash = ''; }),
    isBoard ? null : bare('pages', 'Page Thumbnails', () => togglePanel('pages')),
    syncBadge(signal));
  const modes = el('div', { class: 'bar modes' }, lead, pills, extras);
  const tabs = tabStrip(docId);

  root.replaceChildren(el('div', { class: 'editor' },
    modes,
    el('div', { class: 'bar sub tool-bar' }, toolbar, pageTools,
      el('div', { class: 'fixed' }, recordButton, el('span', { class: 'divider' }), undoButton)),
    tabs.node,
    el('div', { class: 'body' }, side, stage, el('aside', { class: 'side right', hidden: true })),
    el('div', { class: 'dimmer' })
  ));
  const editor = root.firstChild;
  const rightSide = editor.querySelector('.side.right');
  const dimmer = editor.querySelector('.dimmer');
  const seekRange = el('input', { type: 'range', min: 0, step: 0.1, 'aria-label': 'Playback position' });
  const seekTime = el('span', {});
  const seekBar = el('div', { class: 'seek', hidden: true }, seekRange, seekTime);
  const handles = [0, 1].map((side) => el('div', { class: `grip ${side ? 'end' : 'start'}`, hidden: true }));
  const WORD_ACTIONS = [
    ['Copy', 'copy', copyWords],
    ['Note', 'memo', noteWords],
    ['Highlight', 'menu-hl', () => markWords('mark-hl')],
    ['Underline', 'menu-ul', () => markWords('mark-ul')],
    ['Strikeout', 'menu-st', () => markWords('mark-st')]
  ];
  const copyBar = el('div', { class: 'copy-bar', hidden: true });
  let wordList = false;
  function renderWordMenu(list) {
    wordList = list;
    copyBar.classList.toggle('list', list);
    if (!list) {
      copyBar.replaceChildren(
        ...WORD_ACTIONS.map(([label, , action]) => el('button', { onclick: action }, label)),
        el('button', { class: 'more-words', 'aria-label': 'More', title: 'More', onclick: () => { renderWordMenu(true); placeWords(); } }, '›'));
      return;
    }
    const row = ([label, name, action]) => el('button', { onclick: action }, icon(name), el('span', {}, label));
    const colors = el('div', { class: 'marker-colors' }, [...MARKER_COLORS, recentOf('markColor', MARKER_COLORS)].filter(Boolean).map((color) => el('button', {
      class: `swatch${prefs.markColor === color ? ' on' : ''}`,
      style: `background:${color}`,
      'aria-label': `Highlight in ${color}`,
      onclick: () => { prefs.markColor = color; savePrefs(); markWords('mark-hl'); }
    })));
    const rows = WORD_ACTIONS.map(row);
    rows.splice(3, 0, colors);
    copyBar.replaceChildren(...rows, row(['Translate', 'translate', translateWords]));
  }
  renderWordMenu(false);
  const hint = el('div', { class: 'hint', hidden: true });
  const scroller = el('div', { class: 'scroller', role: 'scrollbar', 'aria-label': 'Scroll' }, icon('scroll-handle'));
  const backButton = el('button', { class: 'go-back', hidden: true });
  stage.append(options, pop, seekBar, ...handles, copyBar, hint, scroller, backButton, pageChip, jumper);
  let grab = null;
  scroller.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    scroller.setPointerCapture(e.pointerId);
    stopMomentum();
    finishText();
    const bar = scrollTrack();
    if (!bar) return;
    grab = { id: e.pointerId, offset: (bar.axis === 'x' ? local(e).x : local(e).y) - bar.at };
    flashScroller();
  });
  scroller.addEventListener('pointermove', (e) => {
    const bar = grab?.id === e.pointerId && scrollTrack();
    if (!bar) return;
    const at = (bar.axis === 'x' ? local(e).x : local(e).y) - grab.offset;
    view[bar.axis] = MARGIN - Math.max(0, Math.min(1, (at - 8) / bar.track)) * bar.range;
    moved();
  });
  for (const type of ['pointerup', 'pointercancel']) {
    scroller.addEventListener(type, () => { grab = null; flashScroller(); });
  }
  handles.forEach((handle, side) => {
    handle.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      handle.setPointerCapture(e.pointerId);
      const at = local(e);
      const end = gripPoint(side);
      words.drag = { id: e.pointerId, side, dx: end[0] - at.x, dy: end[1] - at.y };
      draw();
    });
    handle.addEventListener('pointermove', (e) => {
      if (words?.drag?.id !== e.pointerId) return;
      const slot = slotOf(words.page);
      const at = local(e);
      const x = (at.x + words.drag.dx - view.x) / view.s - slot.x;
      const y = (at.y + words.drag.dy - view.y) / view.s - slot.y;
      const index = pdftext.charAt(words.chars, x, y);
      if (words.drag.side) words.to = Math.max(words.from + 1, index + 1);
      else words.from = Math.min(words.to - 1, index);
      draw();
    });
    for (const type of ['pointerup', 'pointercancel']) {
      handle.addEventListener(type, () => {
        if (words) words.drag = null;
        draw();
      });
    }
  });

  function gripPoint(side) {
    const slot = slotOf(words.page);
    const c = words.chars[side ? words.to - 1 : words.from];
    return [view.x + (slot.x + (side ? c.x1 : c.x0)) * view.s, view.y + (slot.y + (c.y0 + c.y1) / 2) * view.s];
  }

  function clearWords() {
    if (!words) return;
    words = null;
    draw();
  }

  function placeWords() {
    const slot = words && slotOf(words.page);
    if (!slot) words = null;
    handles.forEach((handle) => { handle.hidden = !words; });
    copyBar.hidden = !words || Boolean(words.drag);
    if (wordList && copyBar.hidden) renderWordMenu(false);
    if (!words) return;
    const list = pdftext.rects(words.chars, words.from, words.to);
    handles.forEach((handle, side) => {
      const r = side ? list.at(-1) : list[0];
      handle.style.left = `${view.x + (slot.x + (side ? r.x1 : r.x0)) * view.s}px`;
      handle.style.top = `${view.y + (slot.y + r.y0) * view.s}px`;
      handle.style.height = `${(r.y1 - r.y0) * view.s}px`;
    });
    if (copyBar.hidden) return;
    const top = view.y + (slot.y + list[0].y0) * view.s;
    const bottom = view.y + (slot.y + list.at(-1).y1) * view.s;
    const middle = view.x + (slot.x + (list[0].x0 + list[0].x1) / 2) * view.s;
    const half = copyBar.offsetWidth / 2;
    copyBar.style.left = `${Math.max(8 + half, Math.min(stage.clientWidth - half - 8, middle))}px`;
    const above = top - copyBar.offsetHeight - 14;
    copyBar.style.top = `${Math.max(8, Math.min(stage.clientHeight - copyBar.offsetHeight - 8, above >= 8 ? above : bottom + 26))}px`;
  }

  function markItem(pageId, chars, from, to, tool) {
    const rects = pdftext.rects(chars, from, to).map((r) => [r.x0, r.y0, r.x1, r.y1].map(round));
    const style = tool.slice(5);
    return rects.length ? newItem({ type: 'mark', style, rects, ...(style === 'hl' && { color: prefs.markColor }) }, pageId) : null;
  }

  function addMark(pageId, chars, from, to, tool) {
    const item = markItem(pageId, chars, from, to, tool);
    if (item) commit([item]);
  }

  function noteWords() {
    if (!words) return;
    const mark = markItem(words.page, words.chars, words.from, words.to, 'mark-hl');
    if (!mark) return;
    const [, top, , bottom] = mark.rects[0];
    const middle = (top + bottom) / 2;
    const row = words.chars.filter((c) => c.ch.trim() && c.y0 < middle && c.y1 > middle);
    const edge = Math.min(mark.rects[0][0], ...row.map((c) => c.x0));
    const side = Math.max(14, Math.min(MEMO, edge - 4));
    const { h } = slotOf(words.page).page;
    const x = Math.max(2, edge - side - 4);
    let y = Math.max(0, Math.min(h - side, middle - side / 2));
    const memos = items(words.page).filter((i) => i.type === 'memo');
    while (memos.some((m) => Math.abs(m.x - x) < side && Math.abs(m.y - y) < side) && y + side * 2 <= h) y += side + 1;
    commit([mark, newItem({ type: 'memo', x: round(x), y: round(y), w: round(side), h: round(side), text: '' }, words.page)]);
    clearWords();
  }

  function translateWords() {
    if (!words) return;
    const text = pdftext.textOf(words.chars, words.from, words.to).slice(0, 1500);
    const korean = (text.match(/[가-힣]/g)?.length ?? 0) > text.replace(/\s/g, '').length * 0.3;
    const target = korean ? 'en' : 'ko';
    const slot = slotOf(words.page);
    const [first] = pdftext.rects(words.chars, words.from, words.to);
    clearWords();
    if (!slot || !first) return;
    closeNote();
    const query = new URLSearchParams({ sl: 'auto', tl: target, text, op: 'translate' });
    note = translatePopup(stage, anchorOf(slot, (first.x0 + first.x1) / 2, first.y1 + 2), {
      text, target, fallback: () => window.open(`https://translate.google.com/?${query}`, '_blank', 'noopener')
    }, { closed: () => { note = null; } });
  }

  function markWords(tool) {
    if (!words) return;
    addMark(words.page, words.chars, words.from, words.to, tool);
    clearWords();
  }

  function markRange(g, chars) {
    const word = pdftext.wordAt(chars, g.a[0], g.a[1], 10 / view.s);
    if (!word) return null;
    if (!g.dragged) return word;
    const end = pdftext.charAt(chars, g.b[0], g.b[1]);
    if (g.held) return [Math.min(word[0], end), Math.max(word[1], end + 1)];
    const start = pdftext.charAt(chars, g.a[0], g.a[1]);
    return [Math.min(start, end), Math.max(start, end) + 1];
  }

  function startMark(e) {
    const point = toWorld(e);
    const slot = slotAt(point);
    if (!slot?.page.bg) return false;
    const a = [point[0] - slot.x, point[1] - slot.y];
    const chars = pdftext.ready(slot.page.bg.blob, slot.page.bg.n);
    if (chars && !pdftext.wordAt(chars, a[0], a[1], 10 / view.s)) return false;
    const text = pdftext.pageText(slot.page.bg.blob, slot.page.bg.n).catch(() => null);
    const g = { type: 'mark', id: e.pointerId, slot, a, b: a, from: local(e), tool: prefs.tool, chars, text, held: false, dragged: false };
    gesture = g;
    text.then((loaded) => { g.chars = loaded; drawLive(); });
    pressTimer = setTimeout(() => {
      if (gesture !== g || g.dragged) return;
      g.held = true;
      drawLive();
    }, 450);
    return true;
  }

  async function finishMark(g) {
    if (!g.held && !g.dragged) return;
    const chars = g.chars ?? await g.text;
    const range = chars && !signal.aborted && markRange(g, chars);
    if (range) addMark(g.slot.page.id, chars, range[0], range[1], g.tool);
  }

  async function holdMark(e) {
    const held = gesture;
    const point = toWorld(e);
    const slot = slotAt(point);
    const tool = prefs.tool;
    if (!slot?.page.bg) return;
    const chars = await pdftext.pageText(slot.page.bg.blob, slot.page.bg.n).catch(() => null);
    if (!chars || signal.aborted || prefs.tool !== tool || (gesture && gesture !== held) || held.moved) return;
    const range = pdftext.wordAt(chars, point[0] - slot.x, point[1] - slot.y, 10 / view.s);
    if (!range) return;
    if (gesture) gesture = { type: 'hold', id: held.id };
    addMark(slot.page.id, chars, range[0], range[1], tool);
  }

  function preloadText() {
    if (!MARKS.some(([id]) => id === prefs.tool)) return;
    for (const { page: p } of visibleSlots()) if (p.bg) pdftext.pageText(p.bg.blob, p.bg.n).catch(() => {});
  }

  function setPlacing(kind) {
    finishText();
    closeNote();
    words = null;
    selection.clear();
    placing = placing === kind ? null : kind;
    if (placing) prefs.tool = null;
    popOpen = false;
    savePrefs();
    renderOptions();
    draw();
  }

  function closeNote() {
    note?.close();
    note = null;
  }

  const anchorOf = (slot, x, y) => [view.x + (slot.x + x) * view.s, view.y + (slot.y + y) * view.s];

  const badgeAt = (e) => {
    const point = toWorld(e);
    const slot = slotAt(point);
    if (!slot) return null;
    const item = [...items(slot.page.id)].reverse()
      .find((i) => (i.type === 'memo' || i.type === 'link') && hits(i, point[0] - slot.x, point[1] - slot.y, 5 / view.s));
    return item ? { slot, item } : null;
  };

  function openMemo(slot, item) {
    closeNote();
    note = memoPopup(stage, anchorOf(slot, item.x + item.w / 2, item.y + item.h / 2), item.text, {
      save: (text) => {
        const current = store.get(item.id);
        if (current && text !== current.text) commit([{ ...current, text }]);
      },
      remove: () => { if (store.get(item.id)) commit([tombstone(item.id)]); },
      closed: () => { note = null; }
    });
  }

  const pageNumber = (id) => pagesOf(docId).findIndex((p) => p.id === id) + 1;

  function linkLabel(item) {
    if (item.url) {
      const host = webAddress(item.url) ? new URL(item.url).hostname.replace(/^www\./, '') : '?';
      return `↗ ${host.length > 20 ? `${host.slice(0, 19)}…` : host}`;
    }
    return `↗ p.${pageNumber(item.to) || '?'}`;
  }

  function editLink(slot, x, y, item) {
    closeNote();
    const pages = pagesOf(docId);
    note = linkPopup(stage, anchorOf(slot, x, y), { number: item?.to && pageNumber(item.to), url: item?.url, count: pages.length }, {
      save: ({ number, url }) => {
        const target = { url: url ?? null, to: url ? null : pages[number - 1].id };
        const label = linkLabel(target);
        const w = linkWidth(label);
        const base = item ? store.get(item.id) : newItem({
          type: 'link', h: LINK_HEIGHT,
          x: round(isBoard ? x - w / 2 : Math.max(0, Math.min(slot.page.w - w, x - w / 2))),
          y: round(Math.max(0, Math.min(slot.page.h - LINK_HEIGHT, y - LINK_HEIGHT / 2)))
        }, slot.page.id);
        if (base) commit([{ ...base, ...target, w }]);
      },
      remove: item && (() => { if (store.get(item.id)) commit([tombstone(item.id)]); }),
      closed: () => { note = null; }
    });
  }

  function follow(item) {
    if (item.url) {
      if (webAddress(item.url)) window.open(item.url, '_blank', 'noopener,noreferrer');
      return;
    }
    const target = slotOf(item.to);
    if (!target) {
      toast('That page no longer exists');
      return;
    }
    const origin = slotOf(page.id);
    const from = { page: page.id, x: view.x + origin.x * view.s, y: view.y + origin.y * view.s, s: view.s };
    backButton.textContent = `Back to p.${pageNumber(from.page)}`;
    goTo(item.to);
    backButton.hidden = false;
    clearTimeout(backTimer);
    backTimer = setTimeout(() => { backButton.hidden = true; }, 3000);
    backButton.onclick = () => {
      backButton.hidden = true;
      const slot = slotOf(from.page);
      if (!slot) return;
      stopMomentum();
      view.s = from.s;
      view.x = from.x - slot.x * view.s;
      view.y = from.y - slot.y * view.s;
      setCurrent(slot.page);
      moved();
    };
  }

  function drop(g) {
    const kind = placing;
    placing = null;
    const [x, y] = g.point;
    if (kind === 'memo') {
      const fit = (v, max) => round(isBoard ? v - MEMO / 2 : Math.max(0, Math.min(max - MEMO, v - MEMO / 2)));
      commit([newItem({ type: 'memo', w: MEMO, h: MEMO, x: fit(x, g.slot.page.w), y: fit(y, g.slot.page.h), text: '' }, g.slot.page.id)]);
    } else if (kind === 'link') editLink(g.slot, x, y);
    renderOptions();
  }

  function toggleRight(name) {
    closeNote();
    right = right === name ? null : name;
    rightSide.hidden = !right;
    searches++;
    found = null;
    renderRight();
    draw();
  }

  const rightHead = (text) => el('div', { class: 'side-head' },
    el('span', {}, text),
    el('button', { class: 'bare', 'aria-label': `Close ${text}`, onclick: () => toggleRight(right) }, '×'));

  function renderRight() {
    if (right === 'bookmarks') {
      const marked = pagesOf(docId).flatMap((p, i) => (p.bookmark ? [[p, i + 1]] : []));
      rightSide.replaceChildren(rightHead('Bookmarks'),
        marked.length ? '' : el('p', { class: 'muted' }, 'No bookmarks'),
        ...marked.map(([p, number]) => el('div', { class: 'mark-row' },
          el('button', { onclick: () => goTo(p.id) }, `Page ${number}`),
          el('input', {
            type: 'text', 'aria-label': `Title for page ${number}`, value: p.bookmarkTitle ?? '',
            placeholder: (p.text ?? '').trim().slice(0, 28) || 'Add a title',
            onchange: (e) => store.patch(p.id, { bookmarkTitle: e.target.value.trim() })
          }))));
    } else if (right === 'search') {
      const status = el('p', { class: 'muted', hidden: true });
      const list = el('div', { class: 'results' });
      const input = el('input', { type: 'search', placeholder: 'Search in PDF', 'aria-label': 'Search in PDF', enterkeyhint: 'search' });
      input.addEventListener('input', debounce(() => runSearch(input.value.trim(), list, status), 250));
      rightSide.replaceChildren(rightHead('Search'), input, status, list);
      input.focus();
    } else rightSide.replaceChildren();
  }

  async function runSearch(query, list, status) {
    if (right !== 'search') return;
    const token = ++searches;
    const stale = () => token !== searches || signal.aborted;
    found = query ? { pages: new Map(), at: null } : null;
    list.replaceChildren();
    status.hidden = !query;
    status.textContent = 'Searching';
    draw();
    if (!query) return;
    await search(pagesOf(docId), query, (result) => {
      found.pages.set(result.page, result);
      const rows = result.snippets.map(([before, hit, after], index) => el('button', {
        class: 'snippet',
        onclick: (e) => pick(e.currentTarget, index)
      }, before, el('mark', {}, hit), after));
      const pick = (row, index) => {
        if (found.at?.page === result.page && found.at.index === index) return;
        found.at = { page: result.page, index };
        for (const other of list.querySelectorAll('.snippet')) other.classList.toggle('on', other === row);
        reveal(result, index);
      };
      list.append(el('button', { class: 'result-page', 'data-result': result.page, onclick: () => pick(rows[0], 0) },
        `Page ${result.number} (${result.ranges.length} match${result.ranges.length > 1 ? 'es' : ''})`), ...rows);
      draw();
    }, stale);
    if (stale()) return;
    status.textContent = 'No matches';
    status.hidden = list.childElementCount > 0;
  }

  function reveal(result, index) {
    const slot = slotOf(result.page);
    if (!slot) return;
    finishText();
    stopMomentum();
    const [r] = pdftext.rects(result.chars, ...result.ranges[index]);
    const left = view.x + (slot.x + r.x0) * view.s;
    const end = view.x + (slot.x + r.x1) * view.s;
    if (left < 0 || end > stage.clientWidth) view.x = stage.clientWidth / 2 - (slot.x + (r.x0 + r.x1) / 2) * view.s;
    view.y = stage.clientHeight * 0.35 - (slot.y + r.y0) * view.s;
    clamp();
    setCurrent(slot.page);
    showChip();
    draw();
    renderBackgrounds();
  }

  function updateBookmark() {
    const on = Boolean(page?.bookmark);
    bookmarkButton.replaceChildren(icon(on ? 'bookmark-on' : 'bookmark'));
    bookmarkButton.setAttribute('aria-pressed', String(on));
  }

  async function keepAwake() {
    if (!display.awake || isBoard) {
      wake?.release().catch(() => {});
      wake = null;
      return;
    }
    if (wake || waking || document.hidden || !navigator.wakeLock) return;
    waking = true;
    try {
      const lock = await navigator.wakeLock.request('screen');
      lock.addEventListener('release', () => { if (wake === lock) wake = null; });
      if (signal.aborted || !display.awake) await lock.release();
      else wake = lock;
    } catch (error) {
      console.warn(error);
      toast('Could not keep the screen on');
    }
    waking = false;
  }

  function applyDisplay(key) {
    if (!isBoard) {
      editor.dataset.theme = display.theme;
      dimmer.style.opacity = String((100 - display.brightness) / 100);
    }
    if (!key || key === 'awake') keepAwake();
    if (key === 'flow' || key === 'fit') {
      finishText();
      closeNote();
      stopMomentum();
      relayout();
      view.s = fitScale();
      view.x = (stage.clientWidth - unit.w * view.s) / 2;
      goTo(page.id);
    } else draw();
  }

  function scrollTrack() {
    if (isBoard || !layout.length) return null;
    const axis = display.flow === 'horizontal' ? 'x' : 'y';
    const space = axis === 'x' ? stage.clientWidth : stage.clientHeight;
    const length = (axis === 'x' ? content.w : content.h) * view.s + MARGIN * 2;
    const range = length - space;
    const track = space - 56 - (axis === 'x' ? 100 : 70);
    if (range < 8 || track < 40) return null;
    const at = 8 + Math.max(0, Math.min(1, (MARGIN - view[axis]) / range)) * track;
    return { axis, range, track, at };
  }

  function placeScroller() {
    const bar = scrollTrack();
    scroller.hidden = !bar;
    if (!bar) return;
    scroller.classList.toggle('flat', bar.axis === 'x');
    scroller.style.top = bar.axis === 'y' ? `${bar.at}px` : '';
    scroller.style.left = bar.axis === 'x' ? `${bar.at}px` : '';
  }

  function flashScroller() {
    scroller.classList.add('show');
    clearTimeout(scrollerTimer);
    if (!grab) scrollerTimer = setTimeout(() => scroller.classList.remove('show'), 1800);
  }

  async function selectWord(e) {
    const held = gesture;
    const point = toWorld(e);
    const slot = slotAt(point);
    if (!slot?.page.bg) return;
    const chars = await pdftext.pageText(slot.page.bg.blob, slot.page.bg.n).catch(() => null);
    if (!chars || signal.aborted || prefs.tool || (gesture && gesture !== held) || held.moved) return;
    const range = pdftext.wordAt(chars, point[0] - slot.x, point[1] - slot.y, 8 / view.s);
    if (!range) return;
    if (gesture) gesture = { type: 'hold', id: held.id };
    selection.clear();
    words = { page: slot.page.id, chars, from: range[0], to: range[1] };
    renderWordMenu(false);
    renderOptions();
    draw();
  }

  async function copyWords() {
    if (!words) return;
    const text = pdftext.textOf(words.chars, words.from, words.to);
    try {
      await navigator.clipboard.writeText(text);
      toast('Copied');
      clearWords();
    } catch {
      toast('Could not copy');
    }
  }
  seekRange.addEventListener('input', () => {
    scrubbing = true;
    seekTo(Number(seekRange.value));
  });
  seekRange.addEventListener('change', () => { scrubbing = false; });

  function soundSelected() {
    if (prefs.tool || selection.size !== 1) return null;
    const [item] = selected();
    return item?.type === 'audio' && store.get(item.rec) ? item : null;
  }

  function segmentsOf(item) {
    return chain(item.rec).map((id) => store.get(id));
  }

  function seekTo(seconds) {
    const item = soundSelected();
    if (!item) return;
    const list = segmentsOf(item);
    let rest = seconds;
    let at = 0;
    while (at < list.length - 1 && rest >= list[at].dur) rest -= list[at++].dur;
    seekTime.textContent = `${clock(seconds)} / ${clock(list.reduce((sum, r) => sum + r.dur, 0))}`;
    player.seek(list[at], rest).catch(() => toast('This recording cannot be played yet'));
  }

  function placeSeek() {
    const item = soundSelected();
    const slot = item && slotOf(selectionPage);
    const dragging = gesture && (gesture.type === 'move' || gesture.type === 'scale') && gesture.moved;
    const left = slot ? view.x + (slot.x + item.x + item.w / 2) * view.s : 0;
    const top = slot ? view.y + (slot.y + item.y) * view.s : 0;
    const bottom = slot ? top + item.h * view.s : 0;
    const off = !slot || dragging || bottom < 0 || top > stage.clientHeight;
    seekBar.hidden = off;
    if (off) return;
    const list = segmentsOf(item);
    const total = list.reduce((sum, r) => sum + r.dur, 0);
    const index = list.findIndex((r) => r.id === player.current?.id);
    const now = index < 0 ? 0 : list.slice(0, index).reduce((sum, r) => sum + r.dur, 0) + player.audio.currentTime;
    if (!scrubbing) {
      seekRange.max = total;
      seekRange.value = Math.min(total, now);
      seekTime.textContent = `${clock(Math.min(total, now))} / ${clock(total)}`;
    }
    const half = seekBar.offsetWidth / 2;
    const below = bottom + 14 + seekBar.offsetHeight < stage.clientHeight;
    seekBar.style.left = `${Math.max(8, Math.min(stage.clientWidth - seekBar.offsetWidth - 8, left - half))}px`;
    seekBar.style.top = `${below ? bottom + 14 : top - seekBar.offsetHeight - 14}px`;
  }

  function setMode(next) {
    mode = isBoard ? 'annotate' : next;
    popOpen = false;
    placing = null;
    closeNote();
    if (mode !== 'annotate') {
      finishText();
      prefs.tool = null;
      savePrefs();
    }
    for (const button of pills.children) button.classList.toggle('on', button.dataset.mode === mode);
    toolbar.hidden = mode !== 'annotate';
    pageTools.hidden = mode !== 'page';
    renderOptions();
  }

  function showChip() {
    if (isBoard || !page) return;
    const pages = pagesOf(docId);
    pageChip.textContent = `${pages.findIndex((p) => p.id === page.id) + 1} of ${pages.length}`;
    pageChip.classList.add('show');
    clearTimeout(chipTimer);
    chipTimer = setTimeout(() => pageChip.classList.remove('show'), 1800);
  }

  function openJump() {
    jumping = true;
    jumper.hidden = false;
    jumper.firstChild.value = '';
    jumper.firstChild.focus();
  }

  function closeJump() {
    if (!jumping) return;
    jumping = false;
    jumper.hidden = true;
    jumper.firstChild.blur();
  }

  function jump(e) {
    e.preventDefault();
    const target = pagesOf(docId)[Number(jumper.firstChild.value.trim()) - 1];
    if (!target) return;
    closeJump();
    stopMomentum();
    goTo(target.id);
  }

  function items(pageId) {
    if (!index) {
      index = new Map(pagesOf(docId).map((p) => [p.id, itemsOf(p.id)]));
    }
    return index.get(pageId) ?? [];
  }
  const selected = () => items(selectionPage).filter((i) => selection.has(i.id));
  const round = (n) => Math.round(n * 100) / 100;
  const local = (e) => {
    const rect = stage.getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top, type: e.pointerType };
  };
  const toWorld = (e) => {
    const at = local(e);
    return [(at.x - view.x) / view.s, (at.y - view.y) / view.s];
  };
  const toPage = (e, slot) => {
    const [x, y] = toWorld(e);
    return [x - slot.x, y - slot.y];
  };
  const slotOf = (pageId) => layout.find((slot) => slot.page.id === pageId);
  const slotAt = ([x, y]) => (isBoard ? layout[0]
    : layout.find((l) => x >= l.x && x <= l.x + l.page.w && y >= l.y && y <= l.y + l.page.h));

  const flow = () => (isBoard ? 'board' : display.flow);

  function relayout() {
    const pages = pagesOf(docId);
    const width = isBoard ? 0 : Math.max(0, ...pages.map((p) => p.w));
    const height = isBoard ? 0 : Math.max(0, ...pages.map((p) => p.h));
    unit = { w: width, h: height };
    if (flow() === 'horizontal') {
      let x = 0;
      layout = pages.map((p) => {
        const slot = { page: p, x, y: (height - p.h) / 2 };
        x += p.w + PAGE_GAP;
        return slot;
      });
      content = { w: Math.max(0, x - PAGE_GAP), h: height };
    } else if (flow() === 'two' && pages.length > 1) {
      let y = 0;
      layout = [];
      for (let i = 0; i < pages.length; i += 2) {
        const pair = pages.slice(i, i + 2);
        pair.forEach((p, side) => layout.push({ page: p, x: side ? width + PAGE_GAP : width - p.w, y }));
        y += Math.max(...pair.map((p) => p.h)) + PAGE_GAP;
      }
      content = { w: width * 2 + PAGE_GAP, h: y - PAGE_GAP };
      unit.w = content.w;
    } else {
      let y = 0;
      layout = pages.map((p) => {
        const slot = { page: p, x: isBoard ? 0 : (width - p.w) / 2, y: isBoard ? 0 : y };
        y += p.h + PAGE_GAP;
        return slot;
      });
      content = { w: width, h: Math.max(0, y - PAGE_GAP) };
    }
  }

  function clamp() {
    if (isBoard || !layout.length) return;
    const fitAxis = (value, length, space, center) => (length <= space - MARGIN * 2
      ? (center ? (space - length) / 2 : MARGIN)
      : Math.min(MARGIN, Math.max(space - length - MARGIN, value)));
    const single = layout.length === 1;
    view.x = fitAxis(view.x, content.w * view.s, stage.clientWidth, flow() !== 'horizontal' || single);
    view.y = fitAxis(view.y, content.h * view.s, stage.clientHeight, flow() === 'horizontal' || single);
  }

  function visibleSlots(extra = 0) {
    if (isBoard) return layout;
    const top = -view.y / view.s;
    const bottom = top + stage.clientHeight / view.s;
    const left = -view.x / view.s;
    const end = left + stage.clientWidth / view.s;
    const shown = layout.flatMap((l, i) => (l.y + l.page.h >= top && l.y <= bottom && l.x + l.page.w >= left && l.x <= end ? [i] : []));
    return shown.length ? layout.slice(Math.max(0, shown[0] - extra), shown.at(-1) + 1 + extra) : [];
  }

  function setCurrent(next) {
    if (!next || next.id === page?.id) return;
    page = next;
    markThumb();
    updateBookmark();
    saveLocation();
  }

  const saveLocation = debounce(() => {
    if (signal.aborted || !page) return;
    window.history.replaceState(null, '', `#doc/${docId}/${page.id}`);
    saveView();
  }, 600);

  function updateCurrent() {
    const top = -view.y / view.s;
    const bottom = top + stage.clientHeight / view.s;
    let best = null;
    let most = 0;
    const left = -view.x / view.s;
    const end = left + stage.clientWidth / view.s;
    for (const l of visibleSlots()) {
      const shown = Math.max(0, Math.min(bottom, l.y + l.page.h) - Math.max(top, l.y))
        * Math.max(0, Math.min(end, l.x + l.page.w) - Math.max(left, l.x)) / l.page.w;
      if (shown > most + 1) {
        most = shown;
        best = l.page;
      }
    }
    setCurrent(best);
  }

  function moved() {
    clamp();
    updateCurrent();
    showChip();
    flashScroller();
    closeNote();
    draw();
    renderBackgrounds();
    saveLocation();
  }

  function scrollBy(dx, dy) {
    view.x += dx;
    view.y += dy;
    moved();
  }

  function goTo(pageId) {
    const slot = slotOf(pageId);
    if (!slot) return;
    finishText();
    if (!isBoard) {
      const lead = (space, length) => (display.fit === 'page' ? Math.max(MARGIN, (space - length) / 2) : MARGIN);
      if (flow() === 'horizontal') view.x = Math.max(MARGIN, (stage.clientWidth - slot.page.w * view.s) / 2) - slot.x * view.s;
      else view.y = lead(stage.clientHeight, slot.page.h * view.s) - slot.y * view.s;
      clamp();
    }
    flashScroller();
    setCurrent(slot.page);
    showChip();
    draw();
    renderBackgrounds();
  }

  function onResize() {
    if (!stage.clientWidth || !stage.clientHeight) return;
    for (const canvas of [base, photos, live]) {
      canvas.width = stage.clientWidth * devicePixelRatio;
      canvas.height = stage.clientHeight * devicePixelRatio;
    }
    const first = !size.w;
    const ratio = first ? 1 : stage.clientWidth / size.w;
    size = { w: stage.clientWidth, h: stage.clientHeight };
    if (first) {
      if (!restoreView()) fit();
      return;
    }
    if (!isBoard && ratio !== 1) {
      const x = -view.x / view.s;
      const y = -view.y / view.s;
      view.s *= ratio;
      view.x = -x * view.s;
      view.y = -y * view.s;
    }
    clamp();
    draw();
    renderBackgrounds();
  }

  function saveView() {
    const slot = page && size.w && slotOf(page.id);
    if (!slot) return;
    localStorage.setItem(`gn.view:${docId}`, JSON.stringify({
      page: page.id, s: view.s, x: view.x + slot.x * view.s, y: view.y + slot.y * view.s, width: size.w
    }));
  }

  function restoreView() {
    const saved = JSON.parse(localStorage.getItem(`gn.view:${docId}`) || 'null');
    const slot = saved && (!startPage || startPage === saved.page) && slotOf(saved.page);
    if (!slot) return false;
    const ratio = isBoard ? 1 : stage.clientWidth / saved.width;
    view.s = saved.s * ratio;
    view.x = saved.x * ratio - slot.x * view.s;
    view.y = saved.y * ratio - slot.y * view.s;
    page = slot.page;
    moved();
    return true;
  }

  function fit() {
    if (!page) return;
    stopMomentum();
    if (isBoard) {
      const list = items(page.id);
      const b = list.length ? bounds(list) : { x: -300, y: -200, w: 600, h: 400 };
      view.s = Math.min(1.5, (stage.clientWidth - 60) / Math.max(b.w, 100), (stage.clientHeight - 60) / Math.max(b.h, 100));
      view.x = stage.clientWidth / 2 - (b.x + b.w / 2) * view.s;
      view.y = stage.clientHeight / 2 - (b.y + b.h / 2) * view.s;
      draw();
      return;
    }
    view.s = fitScale();
    goTo(page.id);
  }

  function fitScale() {
    const width = (stage.clientWidth - FIT_GAP * 2) / unit.w;
    return layout.length === 1 || display.fit === 'page' ? Math.min(width, (stage.clientHeight - FIT_GAP * 2) / unit.h) : width;
  }

  function snapToFit() {
    if (isBoard || !layout.length) return;
    const target = fitScale();
    const from = view.s;
    if (from < target * 0.85 || from > target * 1.18 || from === target) return;
    stopMomentum();
    const start = performance.now();
    const tick = () => {
      const k = Math.min(1, (performance.now() - start) / 180);
      const next = k === 1 ? target : from + (target - from) * k * (2 - k);
      zoomAt(stage.clientWidth / 2, stage.clientHeight / 2, next / view.s);
      momentum = k < 1 ? requestAnimationFrame(tick) : 0;
    };
    momentum = requestAnimationFrame(tick);
  }
  const snapSoon = debounce(() => { if (!signal.aborted) snapToFit(); }, 220);

  function zoomAt(cx, cy, factor) {
    finishText();
    const lowest = isBoard ? 0.1 : Math.min(0.4, (stage.clientWidth / unit.w) * 0.4);
    const next = Math.max(lowest, Math.min(8, view.s * factor));
    view.x = cx - ((cx - view.x) / view.s) * next;
    view.y = cy - ((cy - view.y) / view.s) * next;
    view.s = next;
    moved();
  }

  function renderBackgrounds() {
    renderTimer ||= setTimeout(drainBackgrounds, 120);
    preloadText();
    clearTimeout(detailTimer);
    detailTimer = setTimeout(sharpen, 220);
  }

  const baseScale = (p) => Math.max(1, Math.min(view.s * devicePixelRatio, Math.sqrt(6e6 / (p.w * p.h))));

  function dropDetail(id) {
    const entry = details.get(id);
    if (!entry) return;
    entry.canvas.width = 0;
    details.delete(id);
  }

  async function sharpen() {
    if (signal.aborted) return;
    if (detailing || gesture || momentum) {
      clearTimeout(detailTimer);
      detailTimer = setTimeout(sharpen, 220);
      return;
    }
    detailing = true;
    try {
      const scale = view.s * devicePixelRatio;
      const shown = visibleSlots().filter((l) => l.page.bg);
      for (const id of [...details.keys()]) if (!shown.some((l) => l.page.id === id)) dropDetail(id);
      for (const slot of shown) {
        const p = slot.page;
        if (scale <= baseScale(p) * 1.05) {
          dropDetail(p.id);
          continue;
        }
        const left = -view.x / view.s - slot.x;
        const top = -view.y / view.s - slot.y;
        const w = stage.clientWidth / view.s;
        const h = stage.clientHeight / view.s;
        const clip = (margin) => {
          const x = Math.max(0, left - w * margin);
          const y = Math.max(0, top - h * margin);
          return { x, y, w: Math.min(p.w, left + w * (1 + margin)) - x, h: Math.min(p.h, top + h * (1 + margin)) - y };
        };
        const seen = clip(0);
        if (seen.w <= 0 || seen.h <= 0) continue;
        const have = details.get(p.id);
        if (have && have.blob === p.bg.blob && have.n === p.bg.n && Math.abs(have.scale - scale) < scale * 0.02
          && have.x <= seen.x + 0.5 && have.y <= seen.y + 0.5 && have.x + have.w >= seen.x + seen.w - 0.5 && have.y + have.h >= seen.y + seen.h - 0.5) continue;
        const area = clip(0.12);
        const canvas = await pdf.renderRegion(p.bg.blob, p.bg.n, scale, area);
        if (signal.aborted) {
          canvas.width = 0;
          break;
        }
        dropDetail(p.id);
        details.set(p.id, { ...area, w: canvas.width / scale, h: canvas.height / scale, canvas, scale, blob: p.bg.blob, n: p.bg.n });
        draw();
      }
    } catch (error) {
      console.warn(error);
    }
    detailing = false;
  }

  async function drainBackgrounds() {
    renderTimer = 0;
    if (rendering || signal.aborted) return;
    rendering = true;
    try {
      for (;;) {
        const shown = visibleSlots();
        const wanted = [...shown, ...visibleSlots(1).filter((l) => !shown.includes(l))].filter((l) => l.page.bg);
        const target = wanted.map(({ page: p }) => {
          const scale = baseScale(p);
          const have = backgrounds.get(p.id);
          const stale = !have || have.blob !== p.bg.blob || have.n !== p.bg.n || Math.abs(have.scale - scale) > scale * 0.2;
          return stale ? { p, scale } : null;
        }).find(Boolean);
        for (const [id, entry] of backgrounds) {
          if (backgrounds.size <= 4) break;
          if (wanted.some((l) => l.page.id === id)) continue;
          entry.canvas.width = 0;
          backgrounds.delete(id);
          pdf.release(entry.blob, entry.n).catch(() => {});
        }
        if (!target || signal.aborted) break;
        const { p, scale } = target;
        const canvas = await pdf.renderPage(p.bg.blob, p.bg.n, scale);
        backgrounds.set(p.id, { canvas, scale, blob: p.bg.blob, n: p.bg.n });
        draw();
      }
    } catch (error) {
      console.warn(error);
      setTimeout(renderBackgrounds, 3000);
    }
    rendering = false;
  }

  function prepare(canvas) {
    const ctx = canvas.getContext('2d');
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    const d = devicePixelRatio;
    ctx.setTransform(view.s * d, 0, 0, view.s * d, view.x * d, view.y * d);
    return ctx;
  }

  function draw() {
    if (signal.aborted) return;
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(paint);
  }

  function paint() {
    const ctx = prepare(base);
    const area = { x: -view.x / view.s, y: -view.y / view.s, w: stage.clientWidth / view.s, h: stage.clientHeight / view.s };
    for (const slot of visibleSlots()) {
      const p = slot.page;
      ctx.save();
      ctx.translate(slot.x, slot.y);
      ctx.fillStyle = p.color;
      const warm = () => {
        if (isBoard || display.theme !== 'warm') return;
        ctx.save();
        ctx.globalCompositeOperation = 'multiply';
        ctx.fillStyle = '#f6e9c9';
        ctx.fillRect(0, 0, p.w, p.h);
        ctx.restore();
      };
      if (p.infinite) {
        ctx.fillRect(area.x, area.y, area.w, area.h);
        drawTemplate(ctx, p, area);
      } else {
        ctx.fillRect(0, 0, p.w, p.h);
        ctx.beginPath();
        ctx.rect(0, 0, p.w, p.h);
        ctx.clip();
        if (p.bg) {
          const entry = backgrounds.get(p.id);
          if (entry) ctx.drawImage(entry.canvas, 0, 0, p.w, p.h);
          const detail = details.get(p.id);
          if (detail && detail.blob === p.bg.blob && detail.n === p.bg.n) ctx.drawImage(detail.canvas, detail.x, detail.y, detail.w, detail.h);
        } else drawTemplate(ctx, p, { x: 0, y: 0, w: p.w, h: p.h });
        warm();
      }
      for (const item of items(p.id)) {
        if (textEditor?.id === item.id) continue;
        const shown = preview?.has(item.id) ? preview.get(item.id) : [item];
        const unheard = playback && item.t > playback.time && item.t <= playback.rec.start + playback.rec.dur * 1000;
        if (item.type === 'audio') ctx.globalAlpha = !prefs.tool && selection.has(item.id) ? 1 : 0.4;
        else ctx.globalAlpha = unheard ? 0.18 : 1;
        if (item.type === 'tape' && revealed.has(item.id)) ctx.globalAlpha *= 0.12;
        for (const part of shown) drawItem(ctx, part, draw, part.type === 'audio' && isPlaying(part), part.type === 'link' ? linkLabel(part) : undefined);
      }
      ctx.restore();
    }
    paintLive();
    placeWords();
    placeSeek();
    placeScroller();
    markPicked();
  }

  function markPicked() {
    if (panel !== 'recordings') return;
    const item = soundSelected();
    const ids = item ? chain(item.rec) : playback ? [playback.rec.id] : [];
    for (const row of side.querySelectorAll('.rec-row')) row.classList.toggle('picked', ids.includes(row.dataset.row));
  }

  function drawLive() {
    liveFrame ||= requestAnimationFrame(paintLive);
  }

  function paintPhotos() {
    const on = !isBoard && display.theme === 'dark';
    if (!on && photos.hidden) return [];
    const ctx = prepare(photos);
    photos.hidden = !on;
    if (!on) return [];
    const covered = [];
    const pending = gesture?.type === 'draw' || gesture?.type === 'shape' ? gesture : null;
    for (const slot of visibleSlots()) {
      const list = items(slot.page.id).flatMap((i) => (textEditor?.id === i.id ? [] : preview?.get(i.id) ?? [i]));
      if (pending?.slot.page.id === slot.page.id) list.push(pending.item);
      list.forEach((image, index) => {
        if (image.type !== 'image') return;
        ctx.save();
        ctx.translate(slot.x, slot.y);
        ctx.beginPath();
        ctx.rect(0, 0, slot.page.w, slot.page.h);
        ctx.clip();
        ctx.beginPath();
        ctx.rect(image.x, image.y, image.w, image.h);
        ctx.clip();
        for (const above of list.slice(index)) {
          ctx.globalAlpha = above.type === 'audio' ? 0.4 : above.type === 'tape' && revealed.has(above.id) ? 0.12 : 1;
          if (above === pending?.item && above.type === 'stroke') drawStroke(ctx, above, true);
          else drawItem(ctx, above, draw, false, above.type === 'link' ? linkLabel(above) : undefined);
        }
        ctx.restore();
        covered.push([slot.x + image.x, slot.y + image.y, image.w, image.h]);
      });
    }
    return covered;
  }

  function paintLive() {
    cancelAnimationFrame(liveFrame);
    liveFrame = 0;
    const covered = paintPhotos();
    const ctx = prepare(live);
    ctx.lineWidth = 1.2 / view.s;
    ctx.strokeStyle = '#2563eb';
    if (gesture?.type === 'draw' || gesture?.type === 'shape') {
      const { slot, item } = gesture;
      ctx.save();
      for (const [x, y, w, h] of covered) {
        ctx.beginPath();
        ctx.rect(-1e5, -1e5, 2e5, 2e5);
        ctx.rect(x, y, w, h);
        ctx.clip('evenodd');
      }
      ctx.translate(slot.x, slot.y);
      if (!isBoard) {
        ctx.beginPath();
        ctx.rect(0, 0, slot.page.w, slot.page.h);
        ctx.clip();
      }
      if (gesture.type === 'draw') drawStroke(ctx, item, true);
      else drawItem(ctx, item);
      ctx.restore();
    }
    if (gesture?.type === 'erase') {
      ctx.beginPath();
      ctx.arc(gesture.at[0], gesture.at[1], gesture.radius, 0, Math.PI * 2);
      ctx.stroke();
    }
    for (const slot of found ? visibleSlots() : []) {
      const result = found.pages.get(slot.page.id);
      result?.ranges.forEach((range, i) => {
        const current = found.at?.page === slot.page.id && found.at.index === i;
        ctx.fillStyle = current ? 'rgba(255, 183, 0, .6)' : 'rgba(255, 236, 61, .38)';
        for (const r of pdftext.rects(result.chars, ...range)) ctx.fillRect(slot.x + r.x0, slot.y + r.y0, r.x1 - r.x0, r.y1 - r.y0);
      });
    }
    if (gesture?.type === 'mark' && gesture.chars && (gesture.held || gesture.dragged)) {
      const range = markRange(gesture, gesture.chars);
      if (range) {
        ctx.fillStyle = gesture.tool === 'mark-hl' ? prefs.markColor : MARK_COLORS[gesture.tool.slice(5)];
        ctx.globalAlpha = 0.35;
        for (const r of pdftext.rects(gesture.chars, ...range)) ctx.fillRect(gesture.slot.x + r.x0, gesture.slot.y + r.y0, r.x1 - r.x0, r.y1 - r.y0);
        ctx.globalAlpha = 1;
      }
    }
    if (gesture?.type === 'badge' && gesture.armed) {
      const [shown] = preview?.get(gesture.item.id) ?? [gesture.item];
      ctx.strokeRect(gesture.slot.x + shown.x - 3, gesture.slot.y + shown.y - 3, shown.w + 6, shown.h + 6);
    }
    const marked = words && slotOf(words.page);
    if (marked) {
      ctx.fillStyle = 'rgba(22, 104, 217, .28)';
      for (const r of pdftext.rects(words.chars, words.from, words.to)) {
        ctx.fillRect(marked.x + r.x0, marked.y + r.y0, r.x1 - r.x0, r.y1 - r.y0);
      }
    }
    const slot = selection.size && slotOf(selectionPage);
    if (!slot) return;
    const list = selected().flatMap((i) => preview?.get(i.id) ?? [i]);
    if (!list.length) return;
    const b = bounds(list);
    ctx.translate(slot.x, slot.y);
    ctx.setLineDash([6 / view.s, 4 / view.s]);
    ctx.strokeRect(b.x, b.y, b.w, b.h);
    ctx.setLineDash([]);
    if (list.every((i) => i.type === 'mark')) return;
    ctx.fillStyle = '#2563eb';
    const handle = 12 / view.s;
    ctx.fillRect(b.x + b.w - handle / 2, b.y + b.h - handle / 2, handle, handle);
  }

  function commit(changes) {
    const before = changes.map((r) => structuredClone(store.get(r.id) ?? { id: r.id, kind: r.kind, del: true }));
    undoStack.push({ before, after: changes.map((r) => structuredClone(r)) });
    if (undoStack.length > 200) undoStack.shift();
    redoStack.length = 0;
    store.put(changes);
    updateHistoryButtons();
  }

  function history(from, to, side) {
    const entry = from.pop();
    if (!entry) return;
    to.push(entry);
    selection.clear();
    store.put(entry[side].map((r) => structuredClone(r)));
    const target = entry[side].find((r) => !r.del && (r.page || r.kind === 'page'));
    const at = target && (target.page ?? target.id);
    if (at && !visibleSlots().some((l) => l.page.id === at)) goTo(at);
    updateHistoryButtons();
    renderOptions();
  }

  function updateHistoryButtons() {
    undoButton.disabled = !undoStack.length;
    redoButton.disabled = !redoStack.length;
  }

  const newItem = (fields, pageId = page.id) => ({ id: uid(), kind: 'item', doc: docId, page: pageId, z: Date.now() + Math.random(), t: Date.now(), ...fields });
  const tombstone = (id) => ({ id, kind: 'item', del: true });

  function setTool(tool) {
    finishText();
    closeNote();
    if (words && MARKS.some(([id]) => id === tool)) {
      markWords(tool);
      return;
    }
    words = null;
    placing = null;
    if (prefs.tool === tool) prefs.tool = null;
    else {
      prefs.tool = tool;
      prefs.finger = buttonPointer === 'touch';
    }
    buttonPointer = '';
    popOpen = false;
    selection.clear();
    savePrefs();
    renderOptions();
    preloadText();
    draw();
  }

  const tapeSkins = () => store.all('tapeskin').sort((a, b) => a.t - b.t);
  function tapeSkin() {
    const photo = prefs.tape.startsWith('photo:') ? store.get(prefs.tape.slice(6)) : null;
    if (photo) return { blob: photo.blob };
    return { skin: prefs.tape.startsWith('photo:') ? TAPE_SOLIDS[0] : prefs.tape };
  }
  function tapePaint() {
    const { skin } = tapeSkin();
    if (!skin) return '#ffffff';
    return skin.startsWith('#') ? skin : `url(${tapeSwatch(skin, undefined, 48).toDataURL()}) center / cover`;
  }

  async function addTapePhoto() {
    const [file] = await pickFile('image/*');
    if (!file) return;
    const blob = await cropSquare(file);
    if (!blob) return;
    const id = uid();
    const blobId = await store.addBlob(blob);
    await store.put([{ id, kind: 'tapeskin', blob: blobId, t: Date.now() }]);
    prefs.tape = `photo:${id}`;
    savePrefs();
    renderOptions();
  }

  async function removeTapePhoto(skin) {
    if (!await confirmDialog('Delete this tape? Tapes already on pages stay')) return;
    await store.remove([skin.id]);
    if (prefs.tape === `photo:${skin.id}`) prefs.tape = TAPE_SOLIDS[0];
    if (!tapeSkins().length) tapeDeleting = false;
    savePrefs();
    renderOptions();
  }

  function tapeOptions() {
    const choose = (id) => { prefs.tape = id; savePrefs(); popOpen = false; renderOptions(); };
    const face = (skin, blob) => {
      const url = tapeSwatch(skin, blob, 56, () => renderOptions()).toDataURL();
      return `background:url(${url}) center / cover`;
    };
    const cell = (id, skin, blob, extra) => el('div', { class: 'tape-cell' },
      el('button', { class: `tape-swatch${prefs.tape === id ? ' on' : ''}`, style: face(skin, blob), 'aria-label': 'Tape', onclick: () => choose(id) }),
      extra ?? null);
    const photos = tapeSkins();
    return [
      el('div', { class: 'tape-head' },
        el('span', {}, 'Masking Tape'),
        photos.length ? el('button', {
          class: `bare tape-del${tapeDeleting ? ' on' : ''}`, 'aria-label': tapeDeleting ? 'Done' : 'Delete photo tapes', title: tapeDeleting ? 'Done' : 'Delete photo tapes',
          onclick: () => { tapeDeleting = !tapeDeleting; renderOptions(); }
        }, tapeDeleting ? 'Done' : icon('trash')) : null),
      el('div', { class: 'tape-grid' }, TAPE_SOLIDS.map((color) => cell(color, color))),
      el('div', { class: 'tape-grid' },
        TAPE_PATTERNS.map((name) => cell(name, name)),
        el('button', { class: 'tape-add', 'aria-label': 'Add photo tape', title: 'Add photo tape', onclick: addTapePhoto }, icon('add')),
        photos.map((skin) => cell(`photo:${skin.id}`, undefined, skin.blob, tapeDeleting
          ? el('button', { class: 'tape-x', 'aria-label': 'Delete this tape', onclick: () => removeTapePhoto(skin) }, '×') : null))),
      el('div', { class: 'row' }, slider('Width', 'tapeSize', 8, 48, 2))
    ];
  }

  function toggleTape(page, x, y) {
    const hit = [...items(page)].reverse().find((i) => i.type === 'tape' && hits(i, x, y, 0));
    if (!hit) return false;
    if (!revealed.delete(hit.id)) revealed.add(hit.id);
    draw();
    return true;
  }

  function swatches(key, colors = PEN_COLORS, picked) {
    const apply = (color) => {
      prefs[key] = color;
      if (!colors.includes(color)) (prefs.recent ||= {})[key] = color;
      picked?.();
      savePrefs();
      if (selection.size) commit(selected().filter((i) => i.type !== 'image' && i.type !== 'tape').map((i) => ({ ...i, color })));
      renderOptions();
    };
    return [
      ...[...colors, recentOf(key, colors)].filter(Boolean).map((color) => el('button', {
        class: `swatch${prefs[key] === color ? ' on' : ''}`,
        style: `background:${color}`,
        'aria-label': color,
        onclick: () => apply(color)
      })),
      el('label', { class: 'picker', title: 'Custom color' },
        el('input', { type: 'color', value: prefs[key], 'aria-label': 'Custom color', onchange: (e) => apply(e.target.value) }))
    ];
  }

  const slider = (label, key, min, max, step) => el('label', {}, label, el('input', {
    type: 'range', min: String(min), max: String(max), step: String(step), value: String(prefs[key]), 'aria-label': label,
    oninput: (e) => { prefs[key] = Number(e.target.value); savePrefs(); }
  }));

  const segments = (key, choices) => choices.map(([value, label]) => el('button', {
    class: prefs[key] === value ? 'on' : '',
    onclick: () => { prefs[key] = value; savePrefs(); renderOptions(); }
  }, label));

  function setFocus(next) {
    if (focused === next) return;
    focused = next;
    const from = stage.getBoundingClientRect();
    stage.closest('.editor').classList.toggle('focus', focused);
    const to = stage.getBoundingClientRect();
    closeJump();
    view.x += from.left - to.left;
    view.y += from.top - to.top;
    size = { w: stage.clientWidth, h: stage.clientHeight };
    onResize();
  }

  function renderOptions() {
    const { tool } = prefs;
    if (tool) setFocus(false);
    for (const button of toolbar.querySelectorAll('[data-tool]')) {
      const on = button.dataset.tool === tool;
      button.classList.toggle('on', on);
      button.setAttribute('aria-pressed', String(on));
      const key = TINTED[button.dataset.tool];
      if (key) button.firstChild.style.setProperty('--c', key === 'tape' ? tapePaint() : prefs[key]);
    }
    for (const button of editor.querySelectorAll('[data-place]')) {
      const on = button.dataset.place === placing;
      button.classList.toggle('on', on);
      button.setAttribute('aria-pressed', String(on));
    }
    hint.hidden = !placing;
    hint.textContent = `Tap where you want to insert ${placing === 'link' ? 'link' : 'note'}`;
    const dotted = tool === 'pen' || tool === 'hl' || tool === 'eraser' || tool === 'tape';
    const colorKey = tool === 'hl' ? 'hlColor' : 'color';
    if (dotted) {
      toolbar.querySelector(`[data-tool="${tool}"]`).after(dot);
      dot.style.background = tool === 'eraser' ? '#9ca3af' : tool === 'tape' ? tapePaint() : prefs[colorKey];
    } else dot.remove();
    pop.hidden = !(dotted && popOpen && mode === 'annotate');
    pop.classList.toggle('tape-pop', tool === 'tape');
    if (pop.hidden) tapeDeleting = false;
    if (!pop.hidden) {
      if (tool === 'tape') pop.replaceChildren(...tapeOptions());
      else if (tool === 'eraser') {
        pop.replaceChildren(
          el('div', { class: 'row' }, segments('eraser', [['object', 'Whole'], ['partial', 'Partial']])),
          prefs.eraser === 'object' ? '' : el('div', { class: 'row sizes' }, ERASERS.map(([value, label, width]) => el('button', {
            class: `size${prefs.eraserSize === value ? ' on' : ''}`,
            'aria-label': label,
            onclick: () => { prefs.eraserSize = value; savePrefs(); renderOptions(); }
          }, el('i', { style: `width:${width}px;height:${width}px` })))));
      } else {
        pop.replaceChildren(
          el('div', { class: 'row' }, swatches(colorKey, tool === 'hl' ? HL_COLORS : PEN_COLORS, () => { popOpen = false; })),
          el('div', { class: 'row' }, slider('Thickness', tool === 'pen' ? 'penSize' : 'hlSize', 0.5, 10, 0.5)),
          tool === 'pen'
            ? el('div', { class: 'row' }, el('span', {}, 'Tip sensitivity'), segments('pressure', [[false, 'Persistent'], [true, 'Variable']]))
            : el('div', { class: 'row' }, el('span', {}, 'Opacity'), segments('hlOpacity', [[0.25, '25%'], [0.5, '50%'], [0.75, '75%'], [1, '100%']])));
      }
      const area = stage.getBoundingClientRect();
      const anchor = dot.getBoundingClientRect();
      const left = anchor.left + anchor.width / 2 - area.left - pop.offsetWidth / 2;
      pop.style.left = `${Math.max(8, Math.min(area.width - pop.offsetWidth - 8, left))}px`;
    }
    const parts = [];
    const choosing = !tool && selection.size;
    const drawing = mode === 'annotate' && (tool === 'shape' || tool === 'text');
    const plain = choosing && selected().some((i) => i.type === 'audio' || i.type === 'mark');
    if (drawing || (choosing && !plain)) parts.push(swatches('color'));
    const highlights = choosing && selected().every((i) => i.type === 'mark' && i.style === 'hl');
    if (highlights || (mode === 'annotate' && tool === 'mark-hl')) parts.push(swatches('markColor', MARKER_COLORS));
    if (drawing) parts.push(slider('Thickness', 'size', 0.5, 10, 0.5));
    if (drawing && tool === 'shape') {
      parts.push(el('select', { onchange: (e) => { prefs.shape = e.target.value; savePrefs(); } },
        [['line', 'Line'], ['arrow', 'Arrow'], ['rect', 'Rectangle'], ['ellipse', 'Ellipse']].map(([value, label]) =>
          el('option', { value, selected: prefs.shape === value }, label))));
    }
    const moment = choosing && recordedMoment();
    if (moment) parts.push(el('button', { onclick: () => playFrom(moment) }, 'Play Recording'));
    if (replaying && playback) parts.push(el('button', { onclick: () => { replaying = false; player.audio.pause(); renderOptions(); } }, 'Pause Recording'));
    if (choosing) {
      if (!selected().every((i) => i.type === 'mark')) {
        parts.push(
          el('button', { onclick: copySelection }, 'Copy'),
          el('button', { onclick: duplicateSelection }, 'Duplicate'));
      }
      parts.push(el('button', { onclick: deleteSelection }, 'Delete'));
    }
    if (!tool && !placing && clipboard.length) parts.push(el('button', { onclick: paste }, 'Paste'));
    options.replaceChildren(...parts.flat());
    options.hidden = !options.childElementCount || Boolean(placing);
  }

  function select(list, pageId) {
    prefs.tool = null;
    savePrefs();
    selectionPage = pageId;
    selection = new Set(list.map((i) => i.id));
    renderOptions();
    draw();
  }

  function place(list, offset, pageId) {
    const group = uid();
    const copies = list.map((i) => ({
      ...transform(i, (x) => x + offset, (y) => y + offset, 1),
      ...identity(newItem({}, pageId)),
      ...(grouped(i) && { group })
    }));
    commit(copies);
    select(copies, pageId);
  }
  const identity = ({ id, doc, page: p, z, t }) => ({ id, doc, page: p, z, t });
  function copySelection() {
    clipboard = structuredClone(selected());
    toast('Copied');
    renderOptions();
  }
  const paste = () => clipboard.length && place(clipboard, 24, page.id);
  const duplicateSelection = () => selection.size && place(selected(), 18, selectionPage);
  function deleteSelection() {
    if (!selection.size) return;
    if (selected().some((i) => i.type === 'audio' && player.current && chain(i.rec).includes(player.current.id))) player.stop();
    commit([...selection].map(tombstone));
    selection.clear();
    renderOptions();
  }

  const solo = (i) => FIXED.includes(i.type);
  const grouped = (i) => !solo(i) && i.type !== 'tape';

  function tapSelect(point) {
    const slot = slotAt(point);
    const had = selection.size || words;
    words = null;
    selection.clear();
    if (slot) {
      const x = point[0] - slot.x;
      const y = point[1] - slot.y;
      const list = [...items(slot.page.id)].reverse();
      const audio = list.some((i) => i.type === 'audio' && hits(i, x, y, 4 / view.s));
      const top = !audio && list.find((i) => (i.type === 'tape' ? hits(i, x, y, 0) : !solo(i) && hits(i, x, y, 9 / view.s)));
      if (top?.type === 'tape') {
        if (!revealed.delete(top.id)) revealed.add(top.id);
        renderOptions();
        draw();
        return;
      }
      const hit = list.find((i) => i.type === 'audio' && hits(i, x, y, 4 / view.s))
        ?? list.find((i) => grouped(i) && hits(i, x, y, 9 / view.s))
        ?? list.find((i) => i.type === 'image' && hits(i, x, y, 0))
        ?? list.find((i) => i.type === 'mark' && hits(i, x, y, 3 / view.s));
      tapped = hit?.id;
      if (hit) {
        let group = [hit];
        if (grouped(hit) && hit.group) group = list.filter((i) => i.group === hit.group);
        else if (grouped(hit)) {
          const id = uid();
          group = cluster(list.filter((i) => grouped(i) && !i.group), hit, GROUP_GAP);
          store.put(group.map((i) => ({ ...i, group: id })));
        }
        selectionPage = slot.page.id;
        selection = new Set(group.map((i) => i.id));
      }
    }
    if (!had && !selection.size) setFocus(!focused);
    renderOptions();
    draw();
  }

  function startErase(point, e) {
    gesture = { type: 'erase', id: e.pointerId, at: point, radius: (prefs.eraser === 'object' ? 3 : prefs.eraserSize) / view.s };
    preview = new Map();
    erase(point);
  }

  function erase(point) {
    const { radius } = gesture;
    gesture.at = point;
    const slot = slotAt(point);
    const x = slot ? point[0] - slot.x : 0;
    const y = slot ? point[1] - slot.y : 0;
    for (const item of slot ? items(slot.page.id) : []) {
      const parts = preview.get(item.id) ?? [item];
      let changed = false;
      const next = parts.flatMap((part) => {
        if ((solo(part) && part.type !== 'mark') || part.type === 'text' || !hits(part, x, y, radius)) return [part];
        changed = true;
        if (prefs.eraser === 'object' || part.type === 'shape' || part.type === 'tape' || part.type === 'mark') return [];
        const segments = [[]];
        for (const p of densify(part.pts, Math.max(1, radius / 3))) {
          if (dist(p[0], p[1], x, y) <= radius + part.size / 2) segments.push([]);
          else segments.at(-1).push(p.map(round));
        }
        return segments.filter((s) => s.length > 1).map((pts) => ({ ...part, pts }));
      });
      if (changed) preview.set(item.id, next);
    }
    draw();
  }

  function finishErase() {
    const changes = [];
    for (const [id, parts] of preview) {
      if (!store.get(id)) continue;
      changes.push(tombstone(id));
      for (const part of parts) changes.push({ ...part, id: uid() });
    }
    preview = null;
    if (changes.length) commit(changes);
  }

  function grabSelection(e) {
    const slot = selection.size && slotOf(selectionPage);
    if (!slot || !selected().length || selected().every((i) => i.type === 'mark')) return false;
    const [x, y] = toPage(e, slot);
    const b = bounds(selected());
    const grip = soundSelected() ? Math.min(18 / view.s, b.w * 0.4) : 18 / view.s;
    const type = dist(x, y, b.x + b.w, b.y + b.h) < grip ? 'scale'
      : x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h ? 'move' : null;
    if (!type) return false;
    gesture = { type, id: e.pointerId, slot, from: [x, y], box: b, items: selected(), time: e.timeStamp, start: local(e), moved: false };
    return true;
  }

  function moveSelection(point) {
    const { box, from } = gesture;
    let apply;
    if (gesture.type === 'move') {
      const dx = point[0] - from[0];
      const dy = point[1] - from[1];
      apply = (i) => transform(i, (x) => round(x + dx), (y) => round(y + dy), 1);
    } else {
      let k = Math.max(0.1, dist(point[0], point[1], box.x, box.y) / Math.max(1, Math.hypot(box.w, box.h)));
      const [only] = gesture.items;
      if (gesture.items.length === 1 && only.type === 'audio') k = Math.max(AUDIO.min / only.w, Math.min(AUDIO.max / only.w, k));
      apply = (i) => transform(i, (x) => round(box.x + (x - box.x) * k), (y) => round(box.y + (y - box.y) * k), k);
    }
    preview = new Map(gesture.items.map((i) => [i.id, [apply(i)]]));
    draw();
  }

  function startText(slot, point) {
    const [x, y] = point;
    const existing = [...items(slot.page.id)].reverse().find((i) => i.type === 'text' && hits(i, x, y, 4));
    const item = existing ?? newItem({
      type: 'text', x: round(x), y: round(y), w: isBoard ? 260 : Math.max(80, Math.min(260, slot.page.w - x - 8)),
      h: 0, text: '', color: prefs.color, size: 10 + prefs.size * 3
    }, slot.page.id);
    const area = el('textarea', { class: 'text-input', rows: 1 });
    area.value = item.text;
    const widest = isBoard ? 260 : Math.max(80, Math.min(260, slot.page.w - item.x - 8));
    const fitWidth = () => fitText(area.value, item.size, Math.max(widest, item.w));
    const resize = () => {
      const w = fitWidth();
      area.style.width = `${w * view.s}px`;
      area.style.height = `${Math.max(textHeight(area.value, w, item.size), item.size * 1.35) * view.s}px`;
    };
    Object.assign(area.style, {
      left: `${view.x + (slot.x + item.x) * view.s}px`,
      top: `${view.y + (slot.y + item.y) * view.s}px`,
      font: `${item.size * view.s}px/1.35 ${FONT}`,
      color: item.color
    });
    resize();
    area.addEventListener('input', resize);
    area.addEventListener('blur', finishText);
    area.addEventListener('keydown', (e) => { if (e.key === 'Escape') finishText(); });
    stage.append(area);
    textEditor = { id: item.id, item, area, slot };
    area.focus();
    draw();
  }

  function fitText(text, size, max) {
    const ctx = document.createElement('canvas').getContext('2d');
    ctx.font = `${size}px ${FONT}`;
    const widest = Math.max(0, ...text.split('\n').map((line) => ctx.measureText(line).width));
    const pad = size * 0.8;
    return Math.min(max, Math.max(size * 1.6, Math.ceil(widest + pad)));
  }

  function finishText() {
    if (!textEditor) return;
    const { item, area, slot } = textEditor;
    textEditor = null;
    const text = area.value.trimEnd();
    area.remove();
    const w = fitText(text, item.size, Math.max(item.w, isBoard ? 260 : Math.max(80, Math.min(260, slot.page.w - item.x - 8))));
    if (text && text !== item.text) commit([{ ...item, text, w, h: textHeight(text, w, item.size) }]);
    else if (!text && store.get(item.id)) commit([tombstone(item.id)]);
    draw();
  }

  function startTool(e, tool) {
    const point = toWorld(e);
    if (tool === 'eraser') {
      startErase(point, e);
      return true;
    }
    const slot = slotAt(point);
    if (!slot) return false;
    const [x, y] = [point[0] - slot.x, point[1] - slot.y].map(round);
    if (tool === 'text') gesture = { type: 'tap', id: e.pointerId, slot, point: [x, y] };
    else if (tool === 'tape') {
      gesture = { type: 'shape', id: e.pointerId, slot, item: newItem({ type: 'tape', ...tapeSkin(), size: prefs.tapeSize, x1: x, y1: y, x2: x, y2: y }, slot.page.id) };
    } else if (tool === 'shape') {
      gesture = { type: 'shape', id: e.pointerId, slot, item: newItem({ type: 'shape', shape: prefs.shape, color: prefs.color, size: prefs.size, x1: x, y1: y, x2: x, y2: y }, slot.page.id) };
    } else {
      const hl = tool === 'hl';
      gesture = {
        type: 'draw', id: e.pointerId, slot, seen: [e.timeStamp, e.clientX, e.clientY],
        item: newItem({
          type: 'stroke', tool: hl ? 'hl' : 'pen', color: hl ? prefs.hlColor : prefs.color,
          size: hl ? prefs.hlSize * 6 : prefs.penSize, pts: [sample(e, slot)],
          ...(hl ? { alpha: prefs.hlOpacity } : !prefs.pressure && { flat: true })
        }, slot.page.id)
      };
    }
    draw();
    return true;
  }

  function armHold(e) {
    if (gesture.item.tool !== 'pen' || !snapEnabled()) return;
    const [x, y] = gesture.holdAt ?? [];
    if (x !== undefined && dist(x, y, e.clientX, e.clientY) < 4) return;
    gesture.holdAt = [e.clientX, e.clientY];
    clearTimeout(holdTimer);
    const current = gesture;
    holdTimer = setTimeout(() => {
      if (gesture !== current || gesture.type !== 'draw') return;
      const found = recognize(gesture.item.pts, view.s);
      if (!found) return;
      const original = gesture.item;
      gesture.original = original;
      gesture.anchor = { at: original.pts.at(-1).slice(0, 2), x2: found.x2, y2: found.y2 };
      gesture.type = 'shape';
      gesture.item = { ...newItem({ type: 'shape', color: original.color, size: original.size, ...found }, gesture.slot.page.id), id: original.id, z: original.z, t: original.t };
      paintLive();
    }, HOLD);
  }

  function sample(e, slot) {
    const [x, y] = toPage(e, slot);
    return [round(x), round(y), e.pointerType === 'pen' ? round(e.pressure) : 0.5];
  }

  function isNew({ timeStamp, clientX, clientY }) {
    const [time, x, y] = gesture.seen;
    if (timeStamp < time || (timeStamp === time && clientX === x && clientY === y)) return false;
    gesture.seen = [timeStamp, clientX, clientY];
    return true;
  }

  function addPoint(point) {
    const { pts } = gesture.item;
    const last = pts.at(-1);
    if (dist(last[0], last[1], point[0], point[1]) * view.s < 0.7) return;
    point[2] = last[2] && point[2] ? round(last[2] * 0.65 + point[2] * 0.35) : point[2] || last[2];
    pts.push(point);
  }

  const touchList = () => [...pointers.values()].filter((p) => p.type === 'touch');
  const pinchState = () => {
    const [a, b] = touchList();
    return { cx: (a.x + b.x) / 2, cy: (a.y + b.y) / 2, d: dist(a.x, a.y, b.x, b.y) || 1 };
  };

  function stopMomentum() {
    const running = momentum !== 0;
    cancelAnimationFrame(momentum);
    momentum = 0;
    return running;
  }

  function fling(vx, vy) {
    let before = performance.now();
    const tick = () => {
      const now = performance.now();
      const dt = Math.max(1, Math.min(40, now - before));
      before = now;
      const x = view.x;
      const y = view.y;
      scrollBy(vx * dt, vy * dt);
      vx *= 0.9966 ** dt;
      vy *= 0.9966 ** dt;
      momentum = Math.hypot(vx, vy) > 0.03 && (view.x !== x || view.y !== y) ? requestAnimationFrame(tick) : 0;
    };
    momentum = requestAnimationFrame(tick);
  }

  function startPan(e, tappable) {
    const at = local(e);
    gesture = { type: 'pan', id: e.pointerId, x: at.x, y: at.y, from: at, time: e.timeStamp, seen: [e.timeStamp, e.clientX, e.clientY], tappable, moved: false, trail: [[e.timeStamp, at.x, at.y]] };
  }

  function cancelGesture() {
    clearTimeout(pressTimer);
    clearTimeout(holdTimer);
    gesture = null;
    preview = null;
    draw();
  }

  for (const type of ['touchstart', 'touchmove', 'touchend']) {
    live.addEventListener(type, (e) => e.preventDefault(), { passive: false, signal });
  }

  live.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    sync.hold();
    if (!layout.length) return;
    if (textEditor) { finishText(); return; }
    if (note) { closeNote(); return; }
    const dismissed = jumping;
    closeJump();
    const touch = e.pointerType === 'touch';
    if (touch && Date.now() < penUntil) return;
    const wasFlinging = stopMomentum();
    if (popOpen) {
      popOpen = false;
      renderOptions();
    }
    if (e.pointerType === 'pen') {
      if (gesture && (gesture.type === 'pinch' || pointers.get(gesture.id)?.type === 'touch')) cancelGesture();
      penUntil = Infinity;
    }
    pointers.set(e.pointerId, local(e));
    live.setPointerCapture(e.pointerId);
    if (touch && touchList().length === 2) {
      cancelGesture();
      gesture = { type: 'pinch', ...pinchState() };
      return;
    }
    if (gesture) return;
    if (e.button === 1 || spaceDown) {
      startPan(e, false);
      return;
    }
    if (e.button !== 0 && e.button !== 5 && e.pointerType !== 'pen') return;
    if (touch && pencilOnly()) {
      startPan(e, false);
      return;
    }
    const eraserButton = (e.buttons & 32) !== 0 || e.button === 5;
    const tool = eraserButton ? 'eraser' : prefs.tool;
    if (!eraserButton && placing) {
      const point = toWorld(e);
      const slot = slotAt(point);
      if (slot) gesture = { type: 'drop', id: e.pointerId, slot, point: [point[0] - slot.x, point[1] - slot.y].map(round), from: local(e) };
      else startPan(e, false);
      return;
    }
    const badge = !eraserButton && (!tool || (touch && !prefs.finger)) && badgeAt(e);
    if (badge) {
      const g = { type: 'badge', id: e.pointerId, ...badge, from: local(e), start: toPage(e, badge.slot), time: e.timeStamp, armed: false };
      gesture = g;
      selection.clear();
      words = null;
      renderOptions();
      clearTimeout(pressTimer);
      pressTimer = setTimeout(() => { g.armed = true; drawLive(); }, 400);
      draw();
      return;
    }
    if (MARKS.some(([id]) => id === tool)) {
      clearTimeout(pressTimer);
      if (touch && !prefs.finger) {
        startPan(e, false);
        pressTimer = setTimeout(() => holdMark(e), 450);
      } else if (!startMark(e)) startPan(e, false);
      return;
    }
    if (tool) {
      if ((touch && !prefs.finger) || !startTool(e, tool)) startPan(e, false);
    } else if (!grabSelection(e)) {
      startPan(e, !wasFlinging && !dismissed);
      clearTimeout(pressTimer);
      if (!wasFlinging) pressTimer = setTimeout(() => selectWord(e), 450);
    }
  }, { signal });

  live.addEventListener('pointermove', (e) => {
    if (!pointers.has(e.pointerId)) return;
    pointers.set(e.pointerId, local(e));
    if (!gesture) return;
    sync.hold();
    if (gesture.type === 'pinch') {
      if (touchList().length < 2) return;
      const next = pinchState();
      view.x += next.cx - gesture.cx;
      view.y += next.cy - gesture.cy;
      zoomAt(next.cx, next.cy, next.d / gesture.d);
      Object.assign(gesture, next);
      return;
    }
    if (e.pointerId !== gesture.id) return;
    if (gesture.type === 'drop' || (gesture.type === 'badge' && !gesture.armed)) {
      const at = local(e);
      if (dist(at.x, at.y, gesture.from.x, gesture.from.y) <= 8) return;
      clearTimeout(pressTimer);
      startPan(e, false);
    } else if (gesture.type === 'badge') {
      const at = local(e);
      if (!preview && dist(at.x, at.y, gesture.from.x, gesture.from.y) <= 6) return;
      const [x, y] = toPage(e, gesture.slot);
      const dx = x - gesture.start[0];
      const dy = y - gesture.start[1];
      preview = new Map([[gesture.item.id, [transform(gesture.item, (v) => round(v + dx), (v) => round(v + dy), 1)]]]);
      draw();
    } else if (gesture.type === 'mark') {
      const at = local(e);
      gesture.dragged ||= dist(at.x, at.y, gesture.from.x, gesture.from.y) > 6;
      if (gesture.dragged) clearTimeout(pressTimer);
      gesture.b = toPage(e, gesture.slot);
      drawLive();
    } else if (gesture.type === 'pan') {
      if (!isNew(e)) return;
      const at = local(e);
      const dx = at.x - gesture.x;
      const dy = at.y - gesture.y;
      Object.assign(gesture, { x: at.x, y: at.y });
      gesture.moved ||= dist(at.x, at.y, gesture.from.x, gesture.from.y) > 8;
      if (gesture.moved) clearTimeout(pressTimer);
      gesture.trail.push([e.timeStamp, at.x, at.y]);
      if (gesture.trail.length > 8) gesture.trail.shift();
      if (gesture.moved || !gesture.tappable) scrollBy(dx, dy);
    } else if (gesture.type === 'draw') {
      const coalesced = e.getCoalescedEvents?.() ?? [];
      for (const each of coalesced.length ? coalesced : [e]) if (isNew(each)) addPoint(sample(each, gesture.slot));
      armHold(e);
      drawLive();
    } else if (gesture.type === 'shape') {
      const [x, y] = toPage(e, gesture.slot);
      const { anchor } = gesture;
      Object.assign(gesture.item, anchor
        ? { x2: round(anchor.x2 + x - anchor.at[0]), y2: round(anchor.y2 + y - anchor.at[1]) }
        : { x2: round(x), y2: round(y) });
      if (gesture.item.type === 'tape') {
        const { x1, y1, x2, y2 } = gesture.item;
        const dx = Math.abs(x2 - x1);
        const dy = Math.abs(y2 - y1);
        if (dx > 12 && dy < dx * 0.07) gesture.item.y2 = y1;
        else if (dy > 12 && dx < dy * 0.07) gesture.item.x2 = x1;
      }
      paintLive();
    } else if (gesture.type === 'erase') erase(toWorld(e));
    else if (gesture.type === 'move' || gesture.type === 'scale') {
      const at = local(e);
      gesture.moved ||= dist(at.x, at.y, gesture.start.x, gesture.start.y) > 8;
      if (gesture.moved) moveSelection(toPage(e, gesture.slot));
    }
  }, { signal });

  function release(e, cancelled) {
    clearTimeout(pressTimer);
    clearTimeout(holdTimer);
    sync.hold();
    if (e.pointerType === 'pen') penUntil = Date.now() + 300;
    if (!pointers.delete(e.pointerId) || !gesture) return;
    if (gesture.type === 'pinch') {
      if (touchList().length < 2) {
        gesture = null;
        snapToFit();
      }
      return;
    }
    if (e.pointerId !== gesture.id) return;
    if (cancelled) { cancelGesture(); return; }
    if (gesture.type === 'draw') {
      const [x, y] = toPage(e, gesture.slot);
      const end = gesture.item.pts.at(-1);
      if (dist(end[0], end[1], x, y) > 0) gesture.item.pts.push([round(x), round(y), end[2]]);
      if (gesture.item.tool === 'pen') gesture.item.pts = smoothStroke(gesture.item.pts, view.s);
      commit([gesture.item]);
    } else if (gesture.type === 'shape') {
      const { x1, y1, x2, y2 } = gesture.item;
      if (gesture.item.type === 'tape') {
        if (dist(x1, y1, x2, y2) >= 12) commit([gesture.item]);
        else toggleTape(gesture.slot.page.id, x1, y1);
      } else if (gesture.original) {
        const { original } = gesture;
        if (original.pts.length > 1) original.pts = smoothStroke(original.pts, view.s);
        commit([original]);
        if (dist(x1, y1, x2, y2) > 3) commit([gesture.item]);
      } else if (dist(x1, y1, x2, y2) > 3) commit([gesture.item]);
    } else if (gesture.type === 'erase') finishErase();
    else if (gesture.type === 'move' || gesture.type === 'scale') {
      if (preview) {
        const changes = [...preview.values()].flat().filter((i) => store.get(i.id));
        preview = null;
        commit(changes);
      } else if (!gesture.moved && e.timeStamp - gesture.time < 450 && gesture.items[0].type === 'audio') toggleSound(gesture.items[0]);
    } else if (gesture.type === 'tap') startText(gesture.slot, gesture.point);
    else if (gesture.type === 'drop') drop(gesture);
    else if (gesture.type === 'mark') finishMark(gesture);
    else if (gesture.type === 'badge') {
      const { slot, item, armed } = gesture;
      if (preview) {
        const changes = [...preview.values()].flat().filter((i) => store.get(i.id));
        preview = null;
        commit(changes);
      } else if (item.type === 'memo') openMemo(slot, item);
      else if (armed) editLink(slot, item.x + item.w / 2, item.y + item.h / 2, item);
      else follow(item);
    }
    else if (gesture.type === 'pan') {
      const { tappable, moved: dragged, time, trail } = gesture;
      if (tappable && !dragged && e.timeStamp - time < 450) tapSelect(toWorld(e));
      else if (dragged && e.pointerType !== 'mouse') {
        const end = trail.at(-1);
        const start = trail.find((p) => end[0] - p[0] < 100 && p !== end) ?? trail.at(-2);
        const dt = start ? end[0] - start[0] : 0;
        if (dt > 0 && e.timeStamp - end[0] < 90) fling(((end[1] - start[1]) / dt) * 1.15, ((end[2] - start[2]) / dt) * 1.15);
      }
    }
    gesture = null;
    draw();
  }
  live.addEventListener('pointerup', (e) => release(e, false), { signal });
  live.addEventListener('pointercancel', (e) => release(e, true), { signal });

  stage.addEventListener('wheel', (e) => {
    e.preventDefault();
    stopMomentum();
    finishText();
    const at = local(e);
    if (e.ctrlKey || e.metaKey) {
      zoomAt(at.x, at.y, Math.exp(-e.deltaY * 0.005));
      snapSoon();
    } else if (flow() === 'horizontal' && !e.deltaX && content.h * view.s <= stage.clientHeight) scrollBy(-e.deltaY, 0);
    else scrollBy(-e.deltaX, -e.deltaY);
  }, { passive: false, signal });

  addEventListener('keydown', (e) => {
    if (e.target.closest('input, textarea, select, dialog')) return;
    const mod = e.ctrlKey || e.metaKey;
    const key = e.key.toLowerCase();
    if (e.code === 'Space') spaceDown = true;
    if (mod && key === 'z') {
      e.preventDefault();
      (e.shiftKey ? redoButton : undoButton).click();
    } else if (mod && key === 'y') redoButton.click();
    else if (mod && key === 'c' && words) copyWords();
    else if (mod && key === 'c' && selection.size) copySelection();
    else if (key === 'delete' || key === 'backspace') deleteSelection();
    else if (e.key === 'ArrowDown') scrollBy(0, -80);
    else if (e.key === 'ArrowUp') scrollBy(0, 80);
    else if (e.key === 'ArrowRight' || e.key === 'PageDown') step(1);
    else if (e.key === 'ArrowLeft' || e.key === 'PageUp') step(-1);
  }, { signal });
  addEventListener('keyup', (e) => { if (e.code === 'Space') spaceDown = false; }, { signal });

  addEventListener('paste', (e) => {
    if (e.target.closest('input, textarea, dialog')) return;
    const files = [...e.clipboardData.files].filter((f) => f.type.startsWith('image/'));
    if (files.length) insertImages(files);
    else paste();
  }, { signal });
  stage.addEventListener('dragover', (e) => e.preventDefault(), { signal });
  stage.addEventListener('drop', (e) => {
    e.preventDefault();
    insertImages([...e.dataTransfer.files].filter((f) => f.type.startsWith('image/')));
  }, { signal });

  async function shrink(file) {
    const bitmap = await createImageBitmap(file);
    const k = Math.min(1, 2400 / Math.max(bitmap.width, bitmap.height));
    const canvas = el('canvas', { width: Math.round(bitmap.width * k), height: Math.round(bitmap.height * k) });
    canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const type = file.type === 'image/png' || file.type === 'image/gif' ? 'image/png' : 'image/jpeg';
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, type, 0.88));
    return { blob, w: canvas.width, h: canvas.height };
  }

  async function insertImages(files) {
    const added = [];
    const target = page;
    const slot = slotOf(target.id);
    for (const file of files) {
      try {
        const { blob, w, h } = await shrink(file);
        const maxW = isBoard ? 360 : target.w * 0.6;
        const maxH = isBoard ? 360 : target.h * 0.6;
        const k = Math.min(1, maxW / w, maxH / h);
        const middle = (stage.clientHeight / 2 - view.y) / view.s - slot.y;
        const cx = isBoard ? (stage.clientWidth / 2 - view.x) / view.s : target.w / 2;
        const cy = isBoard ? middle : Math.max((h * k) / 2, Math.min(target.h - (h * k) / 2, middle));
        const shift = added.length * 18;
        added.push(newItem({
          type: 'image', blob: await store.addBlob(blob),
          x: round(cx - (w * k) / 2 + shift), y: round(cy - (h * k) / 2 + shift), w: round(w * k), h: round(h * k)
        }, target.id));
      } catch (error) {
        console.warn(error);
        toast('This image could not be loaded');
      }
    }
    if (!added.length) return;
    commit(added);
    select(added, target.id);
  }

  async function addImage() {
    insertImages(await pickFile('image/*', true));
  }

  function step(delta) {
    const pages = pagesOf(docId);
    const next = pages[pages.findIndex((p) => p.id === page.id) + delta];
    if (next) goTo(next.id);
  }

  function orderAfter(target) {
    const pages = pagesOf(docId);
    const next = pages[pages.findIndex((p) => p.id === target.id) + 1];
    return next ? (target.order + next.order) / 2 : target.order + 1;
  }

  async function addPage() {
    const created = newPage(docId, orderAfter(page), { w: page.w, h: page.h });
    commit([created]);
    goTo(created.id);
  }

  async function deletePage() {
    const target = page;
    const pages = pagesOf(docId);
    const at = pages.findIndex((p) => p.id === target.id);
    if (pages.length === 1) toast('The last page cannot be deleted');
    else if (await confirmDialog(`Delete page ${at + 1}?`)) {
      const next = pages[at + 1] ?? pages[at - 1];
      commit([target, ...itemsOf(target.id)].map((r) => ({ id: r.id, kind: r.kind, del: true })));
      goTo(next.id);
    }
  }

  function movePage(delta) {
    const pages = pagesOf(docId);
    const other = pages[pages.findIndex((p) => p.id === page.id) + delta];
    if (!other) return;
    const id = page.id;
    commit([{ ...page, order: other.order }, { ...other, order: page.order }]);
    goTo(id);
  }

  function copyPage() {
    pageClip = structuredClone({ page, items: itemsOf(page.id) });
    toast('Page copied');
  }

  function pastePage() {
    if (!pageClip) return;
    const id = uid();
    const here = pageClip.page.doc === docId;
    const copies = pageClip.items
      .filter((i) => here || !(i.type === 'audio' || (i.type === 'link' && i.to)))
      .map((i) => ({ ...i, id: uid(), doc: docId, page: id }));
    commit([{ ...pageClip.page, id, doc: docId, order: orderAfter(page), bookmark: false }, ...copies]);
    goTo(id);
  }

  async function addMenu(e) {
    const action = await dropdown(e.currentTarget, [
      { label: 'Blank page', value: 'blank' },
      { label: 'From PDF file', value: 'pdf' },
      { label: 'Paste page', value: 'paste', disabled: !pageClip }
    ]);
    if (signal.aborted) return;
    if (action === 'blank') addPage();
    else if (action === 'paste') pastePage();
    else if (action === 'pdf') insertPdf();
  }

  async function insertPdf() {
    const [file] = await pickFile('application/pdf');
    if (!file) return;
    try {
      const pages = pagesOf(docId);
      const next = pages[pages.findIndex((p) => p.id === page.id) + 1];
      const gap = next ? next.order - page.order : 1000;
      const added = await pdfPages(file, docId, page.order + gap / 10000, gap / 10000);
      commit(added);
      goTo(added[0].id);
    } catch (error) {
      console.warn(error);
      toast('This PDF could not be opened');
    }
  }

  function pageMenu(e) {
    let close;
    const button = (label, action, off, on) => el('button', {
      class: on ? 'on' : '',
      disabled: off,
      onclick: () => { close(); action(); }
    }, label);
    const pages = pagesOf(docId);
    const at = pages.findIndex((p) => p.id === page.id);
    const paper = [['lined', 'Lined'], ['grid', 'Grid'], ['dots', 'Dotted'], ['blank', 'Blank']];
    close = popover(e.currentTarget, 'page-menu',
      el('div', { class: 'menu-row' }, paper.map(([value, label]) =>
        button(label, () => commit([{ ...page, template: value }]), Boolean(page.bg), !page.bg && page.template === value))),
      page.bg ? el('small', {}, 'Paper styles are for blank pages only') : null,
      el('div', { class: 'menu-row' }, button('Copy', copyPage), button('Paste', pastePage, !pageClip)),
      el('div', { class: 'menu-row' }, button('Move earlier', () => movePage(-1), at <= 0), button('Move later', () => movePage(1), at >= pages.length - 1)));
  }

  async function runExport(action) {
    toast('Exporting');
    try {
      if (action === 'pdf') await exportDoc(docId);
      else await exportImage(page, store.get(docId).title);
    } catch (error) {
      console.warn(error);
      toast('Export failed. Try again after sync finishes');
    }
  }

  function moreMenu(anchor) {
    const row = (name, label, action) => el('button', { onclick: () => { close(); action(); } }, icon(name), label);
    const close = popover(anchor, 'settings-menu more-menu',
      row('share', 'Export as PDF', () => runExport('pdf')),
      row('photo', 'Export page as PNG', () => runExport('png')),
      row('recordings', 'Recordings', () => togglePanel('recordings')),
      el('hr', {}),
      smoothingControl(), snapSwitch(), pencilSwitch());
  }

  const player = createPlayer((state) => {
    const was = Boolean(playback);
    playback = state && !state.paused ? state : null;
    if (replaying && was !== Boolean(playback)) renderOptions();
    markPlaying();
    draw();
  });
  const follows = (a, b) => b.start - (a.start + a.dur * 1000) < 3000;
  player.audio.addEventListener('ended', () => {
    const list = recordingsOf(docId);
    const at = list.findIndex((r) => r.id === player.current?.id);
    const next = list[at + 1];
    if (next && follows(list[at], next)) player.play(next);
  }, { signal });

  function chain(recId) {
    const list = recordingsOf(docId);
    let at = list.findIndex((r) => r.id === recId);
    const out = [recId];
    while (at >= 0 && list[at + 1] && follows(list[at], list[at + 1])) out.push(list[++at].id);
    return out;
  }
  const isPlaying = (item) => Boolean(playback) && chain(item.rec).includes(playback.rec.id);
  const play = (rec) => player.play(rec).catch(() => toast('This recording cannot be played yet'));

  function recordedMoment() {
    const list = selected();
    const recordings = recordingsOf(docId);
    for (const item of [list.find((i) => i.id === tapped), ...list]) {
      if (!item || item.type === 'audio') continue;
      const rec = recordings.find((r) => item.t >= r.start && item.t <= r.start + r.dur * 1000);
      if (rec) return { rec, seconds: Math.max(0, (item.t - rec.start) / 1000 - 2) };
    }
    return null;
  }

  async function playFrom({ rec, seconds }) {
    replaying = true;
    try {
      await player.seek(rec, seconds);
      await player.play(rec);
    } catch {
      toast('This recording cannot be played yet');
    }
  }

  function toggleSound(item) {
    const rec = store.get(item.rec);
    if (!rec) {
      toast('This recording is not available');
      return;
    }
    source = item.id;
    const current = player.current && chain(item.rec).includes(player.current.id) ? player.current : null;
    if (current && !player.audio.paused) player.audio.pause();
    else play(current && !player.audio.ended ? current : rec);
  }

  function placeSound(rec) {
    if (!page) return;
    const slot = slotOf(page.id);
    const middle = (stage.clientHeight / 2 - view.y) / view.s - slot.y;
    const cx = isBoard ? (stage.clientWidth / 2 - view.x) / view.s : page.w / 2;
    const cy = isBoard ? middle : Math.max(AUDIO.size, Math.min(page.h - AUDIO.size, middle));
    const taken = items(page.id).filter((i) => i.type === 'audio').length % 5;
    const item = newItem({
      type: 'audio', rec: rec.id, w: AUDIO.size, h: AUDIO.size,
      x: round(cx - AUDIO.size / 2 + taken * 14), y: round(cy - AUDIO.size / 2 + taken * 14)
    });
    commit([item]);
    selection.clear();
    select([], page.id);
  }

  function markPlaying() {
    for (const button of side.querySelectorAll('[data-rec]')) {
      const on = playback?.rec.id === button.dataset.rec;
      button.replaceChildren(icon(on ? 'pause' : 'play'));
      button.setAttribute('aria-label', on ? 'Pause' : 'Play');
    }
  }

  async function saveRecording(rec) {
    try {
      const blob = await sync.getBlob(rec.blob);
      const ext = /mp4|aac/.test(blob.type) ? 'm4a' : /webm/.test(blob.type) ? 'webm' : 'm4a';
      const when = new Date(rec.start);
      const stamp = `${when.getFullYear()}-${String(when.getMonth() + 1).padStart(2, '0')}-${String(when.getDate()).padStart(2, '0')} ${String(when.getHours()).padStart(2, '0')}${String(when.getMinutes()).padStart(2, '0')}`;
      download(blob, `${store.get(docId).title} ${stamp}.${ext}`);
    } catch (error) {
      console.warn(error);
      toast('This recording is not available yet');
    }
  }

  async function removeRecording(rec) {
    if (!(await confirmDialog('Delete this recording?'))) return;
    if (player.current?.id === rec.id) player.stop();
    await store.remove([rec.id, ...store.all('item', (i) => i.rec === rec.id).map((i) => i.id)]);
    if (!store.all('rec', (r) => r.blob === rec.blob).length) {
      await store.deleteBlob(rec.blob);
      await sync.queuePurge([rec.blob]);
    }
  }

  let bannerTimer = 0;
  function banner(text) {
    stage.querySelector('.rec-banner')?.remove();
    clearTimeout(bannerTimer);
    const node = el('div', { class: 'rec-banner', role: 'status' }, text);
    stage.append(node);
    bannerTimer = setTimeout(() => node.remove(), 1800);
  }

  async function toggleRecording() {
    if (startingRecorder) return;
    if (recorder) {
      const active = recorder;
      recorder = null;
      recordButton.replaceChildren(icon('record'));
      recordButton.setAttribute('aria-label', 'Record');
      banner('Recording stopped');
      await active.stop();
      refreshPanel();
      if (configured() && stale()) {
        try { await Promise.race([renew(), new Promise((_, no) => setTimeout(no, 8000))]); } catch { toast('Recording saved. Tap Reconnect to sync it'); }
      }
      sync.poke();
      return;
    }
    startingRecorder = true;
    try {
      player.stop();
      const created = await createRecorder(docId, (paused) => {
        if (!recorder) return;
        banner(paused ? 'Recording paused' : 'Recording resumed');
        refreshPanel();
      });
      if (signal.aborted) await created.stop();
      else {
        recorder = created;
        banner('Recording');
        recordButton.replaceChildren(icon('record-stop'));
        recordButton.setAttribute('aria-label', 'Stop recording');
        refreshPanel();
      }
    } catch (error) {
      console.warn(error);
      toast('The microphone is not available');
    }
    startingRecorder = false;
  }
  const clock = (seconds) => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;
  const elapsed = () => `${recorder.paused ? 'Paused' : 'Recording'} ${clock(recorder.elapsed)}`;
  const ticker = setInterval(() => {
    const row = recorder && side.querySelector('.rec-live');
    if (row) row.textContent = elapsed();
  }, 500);
  addEventListener('beforeunload', (e) => { if (recorder) e.preventDefault(); }, { signal });

  function togglePanel(name) {
    panel = panel === name ? null : name;
    side.hidden = !panel;
    renderPanel();
    const current = panel === 'pages' && side.querySelector('.thumb.on');
    if (current) side.scrollTop += current.getBoundingClientRect().top - side.getBoundingClientRect().top - 40;
  }

  const panelHead = (text) => el('div', { class: 'side-head' },
    el('span', {}, text),
    el('button', { class: 'bare', 'aria-label': 'Close panel', onclick: () => togglePanel(panel) }, '×'));

  const thumbs = new Map();
  function renderPanel() {
    if (!panel) return;
    pending.clear();
    near.clear();
    if (panel === 'recordings') {
      const list = recordingsOf(docId);
      side.replaceChildren(
        panelHead('Recordings'),
        recorder ? el('p', { class: 'rec-live' }, elapsed()) : '',
        list.length || recorder ? '' : el('p', { class: 'muted' }, 'No recordings'),
        ...list.map((rec) => el('div', { class: 'rec-row', 'data-row': rec.id },
          el('span', {}, `${new Date(rec.start).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })} (${clock(rec.dur)})`),
          el('button', {
            class: 'iconic', 'data-rec': rec.id,
            onclick: () => {
              if (playback?.rec.id === rec.id) { player.audio.pause(); return; }
              source = null;
              play(rec);
            }
          }),
          el('button', { class: 'iconic', 'aria-label': 'Add to page', title: 'Add to page', onclick: () => placeSound(rec) }, icon('add')),
          el('button', { class: 'iconic', 'aria-label': 'Download recording', title: 'Download recording', onclick: () => saveRecording(rec) }, icon('download')),
          el('button', { class: 'iconic remove', 'aria-label': 'Delete recording', title: 'Delete recording', onclick: () => removeRecording(rec) }, icon('trash')))));
      markPlaying();
      markPicked();
      return;
    }
    side.replaceChildren(panelHead('Pages'), ...pagesOf(docId).map((p, i) => {
      const holder = el('button', { class: `thumb${p.id === page.id ? ' on' : ''}`, 'data-page': p.id, onclick: () => goTo(p.id) },
        el('span', {}, `${i + 1}${p.bookmark ? ' · Bookmarked' : ''}`));
      const key = `${p.id}:${p.u}:${itemsOf(p.id).reduce((m, it) => Math.max(m, it.u), 0)}:${itemsOf(p.id).length}`;
      const cached = thumbs.get(key);
      const width = Math.min(150, (200 * p.w) / p.h);
      const frame = el('div', { class: 'thumb-page', style: `width:${p.infinite ? 150 : width}px;aspect-ratio:${p.w}/${p.h}` });
      if (cached) frame.append(cached);
      else pending.set(holder, { page: p, key, frame });
      holder.prepend(frame);
      return holder;
    }));
    thumbWatcher?.disconnect();
    thumbWatcher = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        if (entry.isIntersecting) near.add(entry.target);
        else near.delete(entry.target);
      }
      drawThumbs();
    }, { root: side, rootMargin: '300px 0px' });
    for (const holder of pending.keys()) thumbWatcher.observe(holder);
  }

  let thumbWatcher = null;
  let thumbing = false;
  const pending = new Map();
  const near = new Set();

  async function drawThumbs() {
    if (thumbing) return;
    thumbing = true;
    for (;;) {
      const holder = [...near].find((node) => node.isConnected && pending.has(node));
      if (!holder || signal.aborted || panel !== 'pages') break;
      const { page: p, key, frame } = pending.get(holder);
      pending.delete(holder);
      try {
        const canvas = thumbs.get(key) ?? (await pageCanvas(p, 0.25)).canvas;
        thumbs.set(key, canvas);
        frame.replaceChildren(canvas);
        if (p.bg && !backgrounds.has(p.id)) await pdf.release(p.bg.blob, p.bg.n);
      } catch (error) {
        console.warn(error);
      }
    }
    thumbing = false;
  }
  function markThumb() {
    for (const node of side.querySelectorAll('.thumb')) node.classList.toggle('on', node.dataset.page === page.id);
  }
  const refreshPanel = debounce(() => { if (!signal.aborted) renderPanel(); }, 500);

  const unsubscribe = store.onChange((changed) => {
    index = null;
    if (source && !store.get(source)) {
      source = null;
      player.stop();
    }
    if (!store.get(docId) || store.get(docId).trashed) { location.hash = ''; return; }
    const before = slotOf(page?.id);
    relayout();
    if (!layout.length) return;
    const first = !page;
    const current = slotOf(page?.id);
    if (current) {
      page = current.page;
      if (before && !isBoard) {
        view.x -= (current.x - before.x) * view.s;
        view.y -= (current.y - before.y) * view.s;
      }
    } else page = pagesOf(docId)[0];
    if (gesture?.slot) {
      const moved = slotOf(gesture.slot.page.id);
      if (moved) gesture.slot = moved;
      else cancelGesture();
    }
    for (const id of selection) if (!store.get(id)) selection.delete(id);
    tabs.render();
    updateBookmark();
    if (right === 'bookmarks' && !rightSide.contains(document.activeElement?.closest('input'))) renderRight();
    if (first) fit();
    else clamp();
    draw();
    renderBackgrounds();
    if (changed.some((r) => r.doc === docId || r.del)) refreshPanel();
  });

  addEventListener('pagehide', saveView, { signal });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) saveView();
    else keepAwake();
  }, { signal });
  const observer = new ResizeObserver(onResize);
  relayout();
  observer.observe(stage);
  updateHistoryButtons();
  setMode(mode);
  updateBookmark();
  applyDisplay();
  if (!page) toast('Syncing pages');

  return () => {
    finishText();
    closeNote();
    wake?.release().catch(() => {});
    clearTimeout(backTimer);
    clearTimeout(scrollerTimer);
    if (page) {
      session.page = page.id;
      rememberPage(docId, page.id);
      saveView();
    }
    clearTimeout(chipTimer);
    abort.abort();
    unsubscribe();
    observer.disconnect();
    clearInterval(ticker);
    clearTimeout(renderTimer);
    stopMomentum();
    clearTimeout(detailTimer);
    cancelAnimationFrame(frame);
    for (const entry of [...backgrounds.values(), ...details.values()]) entry.canvas.width = 0;
    backgrounds.clear();
    details.clear();
    player.stop();
    recorder?.stop();
    recorder = null;
  };
}
