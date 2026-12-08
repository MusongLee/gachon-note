import * as store from './store.js';
import * as sync from './sync.js';
import * as pdf from './pdf.js';
import { pagesOf, itemsOf, recordingsOf, newPage, pdfPages } from './model.js';
import { drawItem, drawStroke, drawTemplate, textHeight, FONT } from './render.js';
import { bounds, hits, densify, dist, transform, cluster } from './geometry.js';
import { createRecorder, createPlayer } from './audio.js';
import { exportDoc, exportImage, pageCanvas } from './export.js';
import { el, uid, toast, confirmDialog, choose, pickFile, debounce, download, icon } from './util.js';
import { syncBadge } from './status.js';

const TOOLS = [['pen', '펜'], ['hl', '형광펜'], ['eraser', '지우개'], ['shape', '도형'], ['text', '글상자']];
const COLORS = ['#111827', '#dc2626', '#2563eb', '#16a34a', '#9333ea', '#ea580c', '#facc15', '#ffffff'];
const PAGE_GAP = 18;
const MARGIN = 12;
const FIT_GAP = 28;
const GROUP_GAP = 12;
const prefs = {
  tool: 'pen',
  color: '#111827',
  hlColor: '#facc15',
  size: 2,
  penSize: 2,
  pressure: true,
  hlSize: 2,
  hlOpacity: 0.25,
  eraserSize: 10,
  shape: 'line',
  eraser: 'object',
  finger: false,
  ...JSON.parse(localStorage.getItem('gn.prefs') || '{}')
};
if (!TOOLS.some(([id]) => id === prefs.tool)) prefs.tool = null;
const savePrefs = () => localStorage.setItem('gn.prefs', JSON.stringify(prefs));
let clipboard = [];

export function openEditor(root, docId, startPage) {
  const abort = new AbortController();
  const { signal } = abort;
  const view = { s: 1, x: 0, y: 0 };
  const pointers = new Map();
  const undoStack = [];
  const redoStack = [];
  let page = pagesOf(docId).find((p) => p.id === startPage) ?? pagesOf(docId)[0];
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
  let rendering = false;
  let renderTimer = 0;
  const backgrounds = new Map();
  let penUntil = 0;
  let textEditor = null;
  let recorder = null;
  let startingRecorder = false;
  let playback = null;
  let panel = null;
  let frame = 0;
  let liveFrame = 0;
  let spaceDown = false;
  const trace = [];

  const base = el('canvas', { class: 'layer' });
  const live = el('canvas', { class: 'layer' });
  const stage = el('div', { class: 'stage' }, base, live);
  const side = el('aside', { class: 'side', hidden: true });
  const title = el('span', { class: 'doc-title' });
  const pageLabel = el('button', { class: 'page-label', onclick: () => togglePanel('pages') });
  const options = el('div', { class: 'options' });
  const pop = el('div', { class: 'pop', hidden: true });
  const dot = el('button', { class: 'dot', 'aria-label': '펜 설정', onclick: () => { popOpen = !popOpen; renderOptions(); } });
  const toolbar = el('div', { class: 'tools' }, TOOLS.map(([id, label]) =>
    el('button', {
      'data-tool': id,
      'aria-label': label,
      title: label,
      onpointerdown: (e) => { buttonPointer = e.pointerType; },
      onclick: () => setTool(id)
    }, icon(id))));
  const iconButton = (name, label, onclick) => el('button', { class: 'iconic', 'aria-label': label, title: label, onclick }, icon(name));
  const recordButton = iconButton('record', '녹음', toggleRecording);
  const undoButton = iconButton('undo', '실행취소', () => history(undoStack, redoStack, 'before'));
  const redoButton = iconButton('redo', '다시실행', () => history(redoStack, undoStack, 'after'));
  const isBoard = store.get(docId).type === 'whiteboard';

  root.replaceChildren(el('div', { class: 'editor' },
    el('header', { class: 'bar' },
      iconButton('back', '보관함', () => { location.hash = ''; }),
      title,
      syncBadge(signal),
      el('span', { class: 'spacer' }),
      undoButton, redoButton,
      iconButton('photo', '사진', addImage),
      recordButton,
      iconButton('recordings', '녹음목록', () => togglePanel('recordings')),
      iconButton('share', '내보내기', exportMenu)),
    el('div', { class: 'bar sub tool-bar' }, toolbar),
    el('div', { class: 'body' }, side, stage),
    el('footer', { class: 'bar' },
      isBoard ? null : [
        pageLabel,
        el('button', { class: 'labelled', onclick: addPage }, icon('add'), '페이지 추가'),
        el('button', { onclick: pageMenu }, '페이지 설정')
      ],
      el('span', { class: 'spacer' }),
      el('button', { onclick: () => zoomStep(1 / 1.25) }, '축소'),
      el('button', { onclick: () => zoomStep(1.25) }, '확대'),
      el('button', { onclick: fit }, '맞춤'))
  ));
  stage.append(options, pop);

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

  function relayout() {
    const pages = pagesOf(docId);
    const width = isBoard ? 0 : Math.max(0, ...pages.map((p) => p.w));
    let y = 0;
    layout = pages.map((p) => {
      const slot = { page: p, x: isBoard ? 0 : (width - p.w) / 2, y: isBoard ? 0 : y };
      y += p.h + PAGE_GAP;
      return slot;
    });
    content = { w: width, h: Math.max(0, y - PAGE_GAP) };
  }

  function clamp() {
    if (isBoard || !layout.length) return;
    const fitAxis = (value, length, space, center) => (length <= space - MARGIN * 2
      ? (center ? (space - length) / 2 : MARGIN)
      : Math.min(MARGIN, Math.max(space - length - MARGIN, value)));
    view.x = fitAxis(view.x, content.w * view.s, stage.clientWidth, true);
    view.y = fitAxis(view.y, content.h * view.s, stage.clientHeight, layout.length === 1);
  }

  function visibleSlots(extra = 0) {
    if (isBoard) return layout;
    const top = -view.y / view.s;
    const bottom = top + stage.clientHeight / view.s;
    const shown = layout.flatMap((l, i) => (l.y + l.page.h >= top && l.y <= bottom ? [i] : []));
    return shown.length ? layout.slice(Math.max(0, shown[0] - extra), shown.at(-1) + 1 + extra) : [];
  }

  function setCurrent(next) {
    if (!next || next.id === page?.id) return;
    page = next;
    renderHeader();
    markThumb();
    saveLocation();
  }

  const saveLocation = debounce(() => {
    if (!signal.aborted && page) window.history.replaceState(null, '', `#doc/${docId}/${page.id}`);
  }, 600);

  function updateCurrent() {
    const top = -view.y / view.s;
    const bottom = top + stage.clientHeight / view.s;
    let best = null;
    let most = 0;
    for (const l of visibleSlots()) {
      const shown = Math.min(bottom, l.y + l.page.h) - Math.max(top, l.y);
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
    draw();
    renderBackgrounds();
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
      view.y = MARGIN - slot.y * view.s;
      clamp();
    }
    setCurrent(slot.page);
    draw();
    renderBackgrounds();
  }

  function onResize() {
    if (!stage.clientWidth || !stage.clientHeight) return;
    for (const canvas of [base, live]) {
      canvas.width = stage.clientWidth * devicePixelRatio;
      canvas.height = stage.clientHeight * devicePixelRatio;
    }
    const first = !size.w;
    const ratio = first ? 1 : stage.clientWidth / size.w;
    size = { w: stage.clientWidth, h: stage.clientHeight };
    if (first) {
      fit();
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
    const width = (stage.clientWidth - FIT_GAP * 2) / content.w;
    return layout.length === 1 ? Math.min(width, (stage.clientHeight - FIT_GAP * 2) / content.h) : width;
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

  function zoomStep(factor) {
    stopMomentum();
    zoomAt(stage.clientWidth / 2, stage.clientHeight / 2, factor);
    snapToFit();
  }

  function zoomAt(cx, cy, factor) {
    finishText();
    const lowest = isBoard ? 0.1 : Math.min(0.4, (stage.clientWidth / content.w) * 0.4);
    const next = Math.max(lowest, Math.min(8, view.s * factor));
    view.x = cx - ((cx - view.x) / view.s) * next;
    view.y = cy - ((cy - view.y) / view.s) * next;
    view.s = next;
    moved();
  }

  function renderBackgrounds() {
    renderTimer ||= setTimeout(drainBackgrounds, 120);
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
          const scale = Math.max(1, Math.min(view.s * devicePixelRatio, Math.sqrt(6e6 / (p.w * p.h))));
          const have = backgrounds.get(p.id);
          const stale = !have || have.blob !== p.bg.blob || have.n !== p.bg.n || Math.abs(have.scale - scale) > scale * 0.2;
          return stale ? { p, scale } : null;
        }).find(Boolean);
        for (const [id, entry] of backgrounds) {
          if (backgrounds.size <= 4) break;
          if (wanted.some((l) => l.page.id === id)) continue;
          entry.canvas.width = 0;
          backgrounds.delete(id);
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
        } else drawTemplate(ctx, p, { x: 0, y: 0, w: p.w, h: p.h });
      }
      for (const item of items(p.id)) {
        if (textEditor?.id === item.id) continue;
        const shown = preview?.has(item.id) ? preview.get(item.id) : [item];
        ctx.globalAlpha = playback && item.t > playback.time && item.t <= playback.rec.start + playback.rec.dur * 1000 ? 0.18 : 1;
        for (const part of shown) drawItem(ctx, part, draw);
      }
      ctx.restore();
    }
    paintLive();
  }

  function drawLive() {
    liveFrame ||= requestAnimationFrame(paintLive);
  }

  function paintLive() {
    cancelAnimationFrame(liveFrame);
    liveFrame = 0;
    const ctx = prepare(live);
    ctx.lineWidth = 1.2 / view.s;
    ctx.strokeStyle = '#2563eb';
    if (gesture?.type === 'draw' || gesture?.type === 'shape') {
      const { slot, item } = gesture;
      ctx.save();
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
    const slot = selection.size && slotOf(selectionPage);
    if (!slot) return;
    const list = selected().flatMap((i) => preview?.get(i.id) ?? [i]);
    if (!list.length) return;
    const b = bounds(list);
    ctx.translate(slot.x, slot.y);
    ctx.setLineDash([6 / view.s, 4 / view.s]);
    ctx.strokeRect(b.x, b.y, b.w, b.h);
    ctx.setLineDash([]);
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
    const target = entry[side].find((r) => !r.del && r.page);
    if (target && !visibleSlots().some((l) => l.page.id === target.page)) goTo(target.page);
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
    draw();
  }

  function swatches(key) {
    const apply = (color) => {
      prefs[key] = color;
      savePrefs();
      if (selection.size) commit(selected().filter((i) => i.type !== 'image').map((i) => ({ ...i, color })));
      renderOptions();
    };
    return [
      ...COLORS.map((color) => el('button', {
        class: `swatch${prefs[key] === color ? ' on' : ''}`,
        style: `background:${color}`,
        'aria-label': color,
        onclick: () => apply(color)
      })),
      el('input', { type: 'color', value: prefs[key], onchange: (e) => apply(e.target.value) })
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

  function renderOptions() {
    const { tool } = prefs;
    for (const button of toolbar.querySelectorAll('[data-tool]')) {
      const on = button.dataset.tool === tool;
      button.classList.toggle('on', on);
      button.setAttribute('aria-pressed', String(on));
    }
    const inked = tool === 'pen' || tool === 'hl';
    const colorKey = tool === 'hl' ? 'hlColor' : 'color';
    if (inked) {
      toolbar.querySelector(`[data-tool="${tool}"]`).after(dot);
      dot.style.background = prefs[colorKey];
    } else dot.remove();
    pop.hidden = !(inked && popOpen);
    if (!pop.hidden) {
      pop.replaceChildren(
        el('div', { class: 'row' }, swatches(colorKey)),
        el('div', { class: 'row' }, tool === 'pen' ? slider('굵기', 'penSize', 0.5, 10, 0.5) : slider('굵기', 'hlSize', 0.5, 10, 0.5)),
        tool === 'pen'
          ? el('div', { class: 'row' }, el('span', {}, '펜압'), segments('pressure', [[false, '일정'], [true, '필압']]))
          : el('div', { class: 'row' }, el('span', {}, '불투명도'), segments('hlOpacity', [[0.25, '25%'], [0.5, '50%'], [0.75, '75%'], [1, '100%']])));
      const area = stage.getBoundingClientRect();
      const anchor = dot.getBoundingClientRect();
      const left = anchor.left + anchor.width / 2 - area.left - pop.offsetWidth / 2;
      pop.style.left = `${Math.max(8, Math.min(area.width - pop.offsetWidth - 8, left))}px`;
    }
    const parts = [];
    const choosing = !tool && selection.size;
    if (tool === 'shape' || tool === 'text' || choosing) parts.push(swatches('color'));
    if (tool === 'shape' || tool === 'text') parts.push(slider('굵기', 'size', 0.5, 10, 0.5));
    if (tool === 'shape') {
      parts.push(el('select', { onchange: (e) => { prefs.shape = e.target.value; savePrefs(); } },
        [['line', '직선'], ['arrow', '화살표'], ['rect', '사각형'], ['ellipse', '타원']].map(([value, label]) =>
          el('option', { value, selected: prefs.shape === value }, label))));
    }
    if (tool === 'eraser') parts.push(segments('eraser', [['object', '획 전체'], ['partial', '부분']]), slider('크기', 'eraserSize', 3, 50, 1));
    if (choosing) {
      parts.push(
        el('button', { onclick: copySelection }, '복사'),
        el('button', { onclick: duplicateSelection }, '복제'),
        el('button', { onclick: deleteSelection }, '삭제'));
    }
    if (!tool && clipboard.length) parts.push(el('button', { onclick: paste }, '붙여넣기'));
    options.replaceChildren(...parts.flat());
    options.hidden = !options.childElementCount;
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
      ...(i.type !== 'image' && { group })
    }));
    commit(copies);
    select(copies, pageId);
  }
  const identity = ({ id, doc, page: p, z, t }) => ({ id, doc, page: p, z, t });
  function copySelection() {
    clipboard = structuredClone(selected());
    toast('복사했습니다');
    renderOptions();
  }
  const paste = () => clipboard.length && place(clipboard, 24, page.id);
  const duplicateSelection = () => selection.size && place(selected(), 18, selectionPage);
  function deleteSelection() {
    if (!selection.size) return;
    commit([...selection].map(tombstone));
    selection.clear();
    renderOptions();
  }

  function tapSelect(point) {
    const slot = slotAt(point);
    selection.clear();
    if (slot) {
      const x = point[0] - slot.x;
      const y = point[1] - slot.y;
      const list = [...items(slot.page.id)].reverse();
      const hit = list.find((i) => i.type !== 'image' && hits(i, x, y, 9 / view.s))
        ?? list.find((i) => i.type === 'image' && hits(i, x, y, 0));
      if (hit) {
        let group = [hit];
        if (hit.group) group = list.filter((i) => i.group === hit.group);
        else if (hit.type !== 'image') {
          const id = uid();
          group = cluster(list.filter((i) => i.type !== 'image' && !i.group), hit, GROUP_GAP);
          store.put(group.map((i) => ({ ...i, group: id })));
        }
        selectionPage = slot.page.id;
        selection = new Set(group.map((i) => i.id));
      }
    }
    renderOptions();
    draw();
  }

  function startErase(point, e) {
    gesture = { type: 'erase', id: e.pointerId, at: point, radius: prefs.eraserSize / view.s };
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
        if (part.type === 'image' || part.type === 'text' || !hits(part, x, y, radius)) return [part];
        changed = true;
        if (prefs.eraser === 'object' || part.type === 'shape') return [];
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
    if (!slot || !selected().length) return false;
    const [x, y] = toPage(e, slot);
    const b = bounds(selected());
    const type = dist(x, y, b.x + b.w, b.y + b.h) < 18 / view.s ? 'scale'
      : x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h ? 'move' : null;
    if (!type) return false;
    gesture = { type, id: e.pointerId, slot, from: [x, y], box: b, items: selected() };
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
      const k = Math.max(0.1, dist(point[0], point[1], box.x, box.y) / Math.max(1, Math.hypot(box.w, box.h)));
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
    const area = el('textarea', { class: 'text-input' });
    area.value = item.text;
    Object.assign(area.style, {
      left: `${view.x + (slot.x + item.x) * view.s}px`,
      top: `${view.y + (slot.y + item.y) * view.s}px`,
      width: `${item.w * view.s}px`,
      height: `${Math.max(item.h, item.size * 3) * view.s}px`,
      font: `${item.size * view.s}px/1.35 ${FONT}`,
      color: item.color
    });
    area.addEventListener('blur', finishText);
    area.addEventListener('keydown', (e) => { if (e.key === 'Escape') finishText(); });
    stage.append(area);
    textEditor = { id: item.id, item, area };
    area.focus();
    draw();
  }

  function finishText() {
    if (!textEditor) return;
    const { item, area } = textEditor;
    textEditor = null;
    const text = area.value.trimEnd();
    area.remove();
    if (text && text !== item.text) commit([{ ...item, text, h: textHeight(text, item.w, item.size) }]);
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
    else if (tool === 'shape') {
      gesture = { type: 'shape', id: e.pointerId, slot, item: newItem({ type: 'shape', shape: prefs.shape, color: prefs.color, size: prefs.size, x1: x, y1: y, x2: x, y2: y }, slot.page.id) };
    } else {
      const hl = tool === 'hl';
      gesture = {
        type: 'draw', id: e.pointerId, slot, log: [raw('down', e)], seen: [e.timeStamp, e.clientX, e.clientY],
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

  const raw = (kind, e) => [kind, Math.round(e.timeStamp * 10) / 10, round(e.clientX), round(e.clientY), round(e.pressure)];

  function keepTrace(end) {
    if (gesture?.type !== 'draw') return;
    const { item, log } = gesture;
    trace.push({ end, type: item.tool, size: item.size, zoom: view.s, log, pts: item.pts });
    if (trace.length > 40) trace.shift();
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
    keepTrace('dropped');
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
    const eraserButton = (e.buttons & 32) !== 0 || e.button === 5;
    const tool = eraserButton ? 'eraser' : prefs.tool;
    if (tool) {
      if ((touch && !prefs.finger) || !startTool(e, tool)) startPan(e, false);
    } else if (!grabSelection(e)) startPan(e, !wasFlinging);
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
    if (gesture.type === 'pan') {
      if (!isNew(e)) return;
      const at = local(e);
      const dx = at.x - gesture.x;
      const dy = at.y - gesture.y;
      Object.assign(gesture, { x: at.x, y: at.y });
      gesture.moved ||= dist(at.x, at.y, gesture.from.x, gesture.from.y) > 8;
      gesture.trail.push([e.timeStamp, at.x, at.y]);
      if (gesture.trail.length > 8) gesture.trail.shift();
      if (gesture.moved || !gesture.tappable) scrollBy(dx, dy);
    } else if (gesture.type === 'draw') {
      const coalesced = e.getCoalescedEvents?.() ?? [];
      gesture.log.push(raw('move', e), ...coalesced.map((c) => raw('part', c)));
      for (const each of coalesced.length ? coalesced : [e]) if (isNew(each)) addPoint(sample(each, gesture.slot));
      drawLive();
    } else if (gesture.type === 'shape') {
      const [x, y] = toPage(e, gesture.slot);
      Object.assign(gesture.item, { x2: round(x), y2: round(y) });
      paintLive();
    } else if (gesture.type === 'erase') erase(toWorld(e));
    else if (gesture.type === 'move' || gesture.type === 'scale') moveSelection(toPage(e, gesture.slot));
  }, { signal });

  function release(e, cancelled) {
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
      gesture.log.push(raw('up', e));
      keepTrace('up');
      commit([gesture.item]);
    } else if (gesture.type === 'shape') {
      const { x1, y1, x2, y2 } = gesture.item;
      if (dist(x1, y1, x2, y2) > 3) commit([gesture.item]);
    } else if (gesture.type === 'erase') finishErase();
    else if (gesture.type === 'move' || gesture.type === 'scale') {
      if (preview) {
        const changes = [...preview.values()].flat().filter((i) => store.get(i.id));
        preview = null;
        commit(changes);
      }
    } else if (gesture.type === 'tap') startText(gesture.slot, gesture.point);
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
    } else scrollBy(-e.deltaX, -e.deltaY);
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
        toast('이 이미지는 불러올 수 없습니다');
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
    const created = newPage(docId, orderAfter(page), {
      template: page.bg ? 'lined' : page.template, color: page.color
    });
    await store.put([created]);
    goTo(created.id);
  }

  async function pageMenu() {
    const action = await choose('페이지 설정', [
      { label: '줄 노트', value: 'lined' },
      { label: '모눈', value: 'grid' },
      { label: '점', value: 'dots' },
      { label: '코넬', value: 'cornell' },
      { label: '무지', value: 'blank' },
      { label: '종이 색 전환', value: 'color' },
      { label: page.bookmark ? '책갈피 해제' : '책갈피', value: 'bookmark' },
      { label: '페이지 복제', value: 'copy' },
      { label: '앞으로 이동', value: 'up' },
      { label: '뒤로 이동', value: 'down' },
      { label: 'PDF 끼워넣기', value: 'pdf' },
      { label: '페이지 삭제', value: 'delete' }
    ]);
    const pages = pagesOf(docId);
    const at = pages.findIndex((p) => p.id === page.id);
    if (['lined', 'grid', 'dots', 'cornell', 'blank'].includes(action)) await store.patch(page.id, { template: action });
    else if (action === 'color') await store.patch(page.id, { color: page.color === '#ffffff' ? '#fdf6e3' : page.color === '#fdf6e3' ? '#1f2328' : '#ffffff' });
    else if (action === 'bookmark') await store.patch(page.id, { bookmark: !page.bookmark });
    else if (action === 'copy') {
      const copy = { ...page, id: uid(), order: orderAfter(page) };
      await store.put([copy, ...itemsOf(page.id).map((i) => ({ ...i, id: uid(), page: copy.id }))]);
      goTo(copy.id);
    } else if (action === 'up' || action === 'down') {
      const other = pages[at + (action === 'up' ? -1 : 1)];
      if (other) {
        const id = page.id;
        await store.put([{ ...page, order: other.order }, { ...other, order: page.order }]);
        goTo(id);
      }
    } else if (action === 'pdf') {
      const [file] = await pickFile('application/pdf');
      if (!file) return;
      try {
        const next = pages[at + 1];
        const gap = next ? next.order - page.order : 1000;
        const added = await pdfPages(file, docId, page.order + gap / 10000, gap / 10000);
        await store.put(added);
        goTo(added[0].id);
      } catch (error) {
        console.warn(error);
        toast('PDF를 열 수 없습니다');
      }
    } else if (action === 'delete') {
      if (pages.length === 1) toast('마지막 페이지는 삭제할 수 없습니다');
      else if (await confirmDialog('이 페이지를 삭제할까요?')) {
        const next = pages[at + 1] ?? pages[at - 1];
        await store.remove([page.id, ...itemsOf(page.id).map((i) => i.id)]);
        goTo(next.id);
      }
    }
  }

  async function exportMenu() {
    const action = await choose('내보내기', [
      { label: '전체 PDF', value: 'pdf' },
      { label: '현재 페이지 PNG', value: 'png' },
      { label: '필기 진단 파일', value: 'trace' }
    ]);
    if (!action) return;
    if (action === 'trace') {
      const data = { agent: navigator.userAgent, ratio: devicePixelRatio, strokes: trace };
      download(new Blob([JSON.stringify(data)], { type: 'application/json' }), 'pen-trace.json');
      return;
    }
    toast('내보내는 중입니다');
    try {
      if (action === 'pdf') await exportDoc(docId);
      else await exportImage(page, store.get(docId).title);
    } catch (error) {
      console.warn(error);
      toast('내보내지 못했습니다. 동기화가 끝난 뒤 다시 시도하세요');
    }
  }

  const player = createPlayer((state) => {
    playback = state && !state.paused ? state : null;
    draw();
  });
  player.audio.addEventListener('ended', () => {
    const list = recordingsOf(docId);
    const index = list.findIndex((r) => r.id === player.current?.id);
    const next = list[index + 1];
    if (next && next.start - (list[index].start + list[index].dur * 1000) < 3000) player.play(next);
  }, { signal });

  async function toggleRecording() {
    if (startingRecorder) return;
    if (recorder) {
      const active = recorder;
      recorder = null;
      recordButton.replaceChildren(icon('record'));
      recordButton.setAttribute('aria-label', '녹음');
      recordButton.classList.remove('recording');
      await active.stop();
      toast('녹음을 저장했습니다');
      return;
    }
    startingRecorder = true;
    try {
      player.stop();
      const created = await createRecorder(docId);
      if (signal.aborted) await created.stop();
      else {
        recorder = created;
        recordButton.classList.add('recording');
        recordButton.textContent = '정지 0:00';
        recordButton.removeAttribute('aria-label');
      }
    } catch (error) {
      console.warn(error);
      toast('마이크를 사용할 수 없습니다');
    }
    startingRecorder = false;
  }
  const clock = (seconds) => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;
  const ticker = setInterval(() => {
    if (recorder) recordButton.textContent = `정지 ${clock((Date.now() - recorder.startedAt) / 1000)}`;
  }, 500);
  addEventListener('beforeunload', (e) => { if (recorder) e.preventDefault(); }, { signal });

  function togglePanel(name) {
    panel = panel === name ? null : name;
    side.hidden = !panel;
    renderPanel();
  }

  const thumbs = new Map();
  function renderPanel() {
    if (!panel) return;
    if (panel === 'recordings') {
      const list = recordingsOf(docId);
      side.replaceChildren(
        el('h3', {}, '녹음 목록'),
        list.length ? '' : el('p', { class: 'muted' }, '녹음이 없습니다'),
        ...list.map((rec) => el('div', { class: 'rec-row' },
          el('span', {}, `${new Date(rec.start).toLocaleString('ko-KR', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })} (${clock(rec.dur)})`),
          el('button', { onclick: () => player.play(rec).catch(() => toast('아직 재생할 수 없습니다')) }, '재생'),
          el('button', {
            onclick: async () => {
              if (!(await confirmDialog('이 녹음을 삭제할까요?'))) return;
              if (player.current?.id === rec.id) player.stop();
              await store.remove([rec.id]);
              await store.deleteBlob(rec.blob);
              await sync.queuePurge([rec.blob]);
            }
          }, '삭제'))),
        player.audio);
      player.audio.controls = true;
      return;
    }
    side.replaceChildren(el('h3', {}, '페이지'), ...pagesOf(docId).map((p, i) => {
      const holder = el('button', { class: `thumb${p.id === page.id ? ' on' : ''}`, 'data-page': p.id, onclick: () => goTo(p.id) },
        el('span', {}, `${i + 1}${p.bookmark ? ' 책갈피' : ''}`));
      const key = `${p.id}:${p.u}:${itemsOf(p.id).reduce((m, it) => Math.max(m, it.u), 0)}:${itemsOf(p.id).length}`;
      const cached = thumbs.get(key);
      if (cached) holder.prepend(cached);
      else {
        pageCanvas(p, 0.25).then(({ canvas }) => {
          thumbs.set(key, canvas);
          holder.querySelector('canvas')?.remove();
          holder.prepend(canvas);
        }).catch(() => {});
      }
      return holder;
    }));
  }
  function markThumb() {
    for (const node of side.querySelectorAll('.thumb')) node.classList.toggle('on', node.dataset.page === page.id);
  }
  const refreshPanel = debounce(() => { if (!signal.aborted) renderPanel(); }, 500);

  function renderHeader() {
    const doc = store.get(docId);
    title.textContent = doc.title;
    const pages = pagesOf(docId);
    pageLabel.textContent = `${pages.findIndex((p) => p.id === page.id) + 1} / ${pages.length}`;
  }

  const unsubscribe = store.onChange((changed) => {
    index = null;
    if (!store.get(docId) || store.get(docId).trashed) { location.hash = ''; return; }
    const before = slotOf(page?.id);
    relayout();
    if (!layout.length) return;
    const first = !page;
    const current = slotOf(page?.id);
    if (current) {
      page = current.page;
      if (before && !isBoard) view.y -= (current.y - before.y) * view.s;
    } else page = pagesOf(docId)[0];
    if (gesture?.slot) {
      const moved = slotOf(gesture.slot.page.id);
      if (moved) gesture.slot = moved;
      else cancelGesture();
    }
    for (const id of selection) if (!store.get(id)) selection.delete(id);
    renderHeader();
    if (first) fit();
    else clamp();
    draw();
    renderBackgrounds();
    if (changed.some((r) => r.doc === docId || r.del)) refreshPanel();
  });

  const observer = new ResizeObserver(onResize);
  relayout();
  observer.observe(stage);
  updateHistoryButtons();
  renderOptions();
  if (page) renderHeader();
  else toast('페이지를 동기화하는 중입니다');

  return () => {
    finishText();
    abort.abort();
    unsubscribe();
    observer.disconnect();
    clearInterval(ticker);
    clearTimeout(renderTimer);
    stopMomentum();
    for (const entry of backgrounds.values()) entry.canvas.width = 0;
    player.stop();
    recorder?.stop();
    recorder = null;
  };
}
