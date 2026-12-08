import * as store from './store.js';
import * as sync from './sync.js';
import * as pdf from './pdf.js';
import { pagesOf, itemsOf, recordingsOf, newPage, pdfPages } from './model.js';
import { drawItem, drawStroke, drawTemplate, textHeight, FONT } from './render.js';
import { bounds, hits, densify, dist, inPolygon, outline, transform } from './geometry.js';
import { createRecorder, createPlayer } from './audio.js';
import { exportDoc, exportImage, pageCanvas } from './export.js';
import { el, uid, toast, confirmDialog, choose, pickFile, debounce, download } from './util.js';
import { syncBadge } from './status.js';

const TOOLS = [['pen', '펜'], ['hl', '형광펜'], ['eraser', '지우개'], ['lasso', '선택'], ['shape', '도형'], ['text', '글상자'], ['hand', '이동']];
const COLORS = ['#111827', '#dc2626', '#2563eb', '#16a34a', '#9333ea', '#ea580c', '#facc15', '#ffffff'];
const prefs = {
  tool: 'pen',
  color: '#111827',
  hlColor: '#facc15',
  size: 2,
  shape: 'line',
  eraser: 'object',
  finger: false,
  ...JSON.parse(localStorage.getItem('gn.prefs') || '{}')
};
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
  let preview = null;
  let background = null;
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
  const toolbar = el('div', { class: 'tools' }, TOOLS.map(([id, label]) =>
    el('button', { 'data-tool': id, onclick: () => setTool(id) }, label)));
  const recordButton = el('button', { onclick: toggleRecording }, '녹음');
  const undoButton = el('button', { onclick: () => history(undoStack, redoStack, 'before') }, '실행취소');
  const redoButton = el('button', { onclick: () => history(redoStack, undoStack, 'after') }, '다시실행');
  const isBoard = store.get(docId).type === 'whiteboard';

  root.replaceChildren(el('div', { class: 'editor' },
    el('header', { class: 'bar' },
      el('button', { onclick: () => { location.hash = ''; } }, '보관함'),
      title,
      syncBadge(signal),
      el('span', { class: 'spacer' }),
      undoButton, redoButton,
      el('button', { onclick: addImage }, '사진'),
      recordButton,
      el('button', { onclick: () => togglePanel('recordings') }, '녹음목록'),
      el('button', { onclick: exportMenu }, '내보내기')),
    el('div', { class: 'bar sub' }, toolbar, options),
    el('div', { class: 'body' }, side, stage),
    el('footer', { class: 'bar' },
      isBoard ? null : [
        el('button', { onclick: () => step(-1) }, '이전'),
        pageLabel,
        el('button', { onclick: () => step(1) }, '다음'),
        el('button', { onclick: addPage }, '페이지 추가'),
        el('button', { onclick: pageMenu }, '페이지 설정')
      ],
      el('span', { class: 'spacer' }),
      el('button', { onclick: () => zoomAt(stage.clientWidth / 2, stage.clientHeight / 2, 1 / 1.25) }, '축소'),
      el('button', { onclick: () => zoomAt(stage.clientWidth / 2, stage.clientHeight / 2, 1.25) }, '확대'),
      el('button', { onclick: fit }, '맞춤'))
  ));

  const items = () => (page ? itemsOf(page.id) : []);
  const selected = () => items().filter((i) => selection.has(i.id));
  const toPage = (e) => {
    const rect = stage.getBoundingClientRect();
    return [(e.clientX - rect.left - view.x) / view.s, (e.clientY - rect.top - view.y) / view.s];
  };
  const round = (n) => Math.round(n * 100) / 100;

  function resize() {
    for (const canvas of [base, live]) {
      canvas.width = stage.clientWidth * devicePixelRatio;
      canvas.height = stage.clientHeight * devicePixelRatio;
    }
    draw();
  }

  function fit() {
    if (!page) return;
    if (page.infinite) {
      const list = items();
      const b = list.length ? bounds(list) : { x: -300, y: -200, w: 600, h: 400 };
      view.s = Math.min(1.5, (stage.clientWidth - 60) / Math.max(b.w, 100), (stage.clientHeight - 60) / Math.max(b.h, 100));
      view.x = stage.clientWidth / 2 - (b.x + b.w / 2) * view.s;
      view.y = stage.clientHeight / 2 - (b.y + b.h / 2) * view.s;
    } else {
      view.s = Math.min((stage.clientWidth - 24) / page.w, (stage.clientHeight - 24) / page.h);
      view.x = (stage.clientWidth - page.w * view.s) / 2;
      view.y = (stage.clientHeight - page.h * view.s) / 2;
    }
    draw();
    renderBackground();
  }

  function zoomAt(cx, cy, factor) {
    const next = Math.max(0.1, Math.min(8, view.s * factor));
    view.x = cx - ((cx - view.x) / view.s) * next;
    view.y = cy - ((cy - view.y) / view.s) * next;
    view.s = next;
    draw();
    renderBackground();
  }

  const renderBackground = debounce(async () => {
    if (!page?.bg || signal.aborted) return;
    const target = page;
    const scale = Math.min(5, Math.max(1, view.s * devicePixelRatio));
    if (background?.page === target.id && Math.abs(background.scale - scale) < 0.2) return;
    try {
      const canvas = await pdf.renderPage(target.bg.blob, target.bg.n, scale);
      if (page.id !== target.id) return;
      background = { page: target.id, scale, canvas };
      draw();
    } catch (error) {
      console.warn(error);
      setTimeout(renderBackground, 3000);
    }
  }, 120);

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
    if (!page) return;
    const area = { x: -view.x / view.s, y: -view.y / view.s, w: stage.clientWidth / view.s, h: stage.clientHeight / view.s };
    ctx.save();
    ctx.fillStyle = page.color;
    if (page.infinite) {
      ctx.fillRect(area.x, area.y, area.w, area.h);
      drawTemplate(ctx, page, area);
    } else {
      ctx.fillRect(0, 0, page.w, page.h);
      ctx.beginPath();
      ctx.rect(0, 0, page.w, page.h);
      ctx.clip();
      if (page.bg) {
        if (background?.page === page.id) ctx.drawImage(background.canvas, 0, 0, page.w, page.h);
      } else drawTemplate(ctx, page, { x: 0, y: 0, w: page.w, h: page.h });
    }
    for (const item of items()) {
      if (textEditor?.id === item.id) continue;
      const shown = preview?.has(item.id) ? preview.get(item.id) : [item];
      ctx.globalAlpha = playback && item.t > playback.time && item.t <= playback.rec.start + playback.rec.dur * 1000 ? 0.18 : 1;
      for (const part of shown) drawItem(ctx, part, draw);
    }
    ctx.restore();
    paintLive();
  }

  function drawLive() {
    liveFrame ||= requestAnimationFrame(paintLive);
  }

  function paintLive() {
    cancelAnimationFrame(liveFrame);
    liveFrame = 0;
    const ctx = prepare(live);
    if (gesture?.type === 'draw') drawStroke(ctx, gesture.item, true);
    else if (gesture?.type === 'shape') drawItem(ctx, gesture.item);
    ctx.lineWidth = 1.2 / view.s;
    ctx.strokeStyle = '#2563eb';
    if (gesture?.type === 'lasso') {
      ctx.setLineDash([6 / view.s, 4 / view.s]);
      ctx.beginPath();
      gesture.points.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
      ctx.stroke();
    }
    if (gesture?.type === 'erase') {
      ctx.beginPath();
      ctx.arc(gesture.at[0], gesture.at[1], gesture.radius, 0, Math.PI * 2);
      ctx.stroke();
    }
    if (selection.size && gesture?.type !== 'lasso') {
      const list = selected().flatMap((i) => preview?.get(i.id) ?? [i]);
      if (!list.length) return;
      const b = bounds(list);
      ctx.setLineDash([6 / view.s, 4 / view.s]);
      ctx.strokeRect(b.x, b.y, b.w, b.h);
      ctx.setLineDash([]);
      ctx.fillStyle = '#2563eb';
      const handle = 12 / view.s;
      ctx.fillRect(b.x + b.w - handle / 2, b.y + b.h - handle / 2, handle, handle);
    }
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
    if (target && target.page !== page.id) showPage(store.get(target.page));
    updateHistoryButtons();
    renderOptions();
  }

  function updateHistoryButtons() {
    undoButton.disabled = !undoStack.length;
    redoButton.disabled = !redoStack.length;
  }

  const newItem = (fields) => ({ id: uid(), kind: 'item', doc: docId, page: page.id, z: Date.now() + Math.random(), t: Date.now(), ...fields });
  const tombstone = (id) => ({ id, kind: 'item', del: true });

  function setTool(tool) {
    finishText();
    prefs.tool = tool;
    if (tool !== 'lasso') selection.clear();
    savePrefs();
    renderOptions();
    draw();
  }

  function renderOptions() {
    for (const button of toolbar.children) button.classList.toggle('on', button.dataset.tool === prefs.tool);
    const { tool } = prefs;
    const colorKey = tool === 'hl' ? 'hlColor' : 'color';
    const parts = [];
    if (['pen', 'hl', 'shape', 'text'].includes(tool) || (tool === 'lasso' && selection.size)) {
      const pick = (color) => {
        prefs[colorKey] = color;
        savePrefs();
        if (selection.size) commit(selected().filter((i) => i.type !== 'image').map((i) => ({ ...i, color })));
        renderOptions();
      };
      parts.push(COLORS.map((color) => el('button', {
        class: `swatch${prefs[colorKey] === color ? ' on' : ''}`,
        style: `background:${color}`,
        'aria-label': color,
        onclick: () => pick(color)
      })));
      parts.push(el('input', { type: 'color', value: prefs[colorKey], onchange: (e) => pick(e.target.value) }));
    }
    if (['pen', 'hl', 'shape', 'text'].includes(tool)) {
      parts.push(el('label', {}, '굵기', el('input', {
        type: 'range', min: '0.5', max: '10', step: '0.5', value: String(prefs.size),
        oninput: (e) => { prefs.size = Number(e.target.value); savePrefs(); }
      })));
    }
    if (tool === 'shape') {
      parts.push(el('select', { onchange: (e) => { prefs.shape = e.target.value; savePrefs(); } },
        [['line', '직선'], ['arrow', '화살표'], ['rect', '사각형'], ['ellipse', '타원']].map(([value, label]) =>
          el('option', { value, selected: prefs.shape === value }, label))));
    }
    if (tool === 'eraser') {
      parts.push([['object', '획 전체'], ['partial', '부분']].map(([value, label]) => el('button', {
        class: prefs.eraser === value ? 'on' : '',
        onclick: () => { prefs.eraser = value; savePrefs(); renderOptions(); }
      }, label)));
    }
    if (tool === 'lasso') {
      if (selection.size) {
        parts.push(
          el('button', { onclick: copySelection }, '복사'),
          el('button', { onclick: duplicateSelection }, '복제'),
          el('button', { onclick: deleteSelection }, '삭제'));
      }
      if (clipboard.length) parts.push(el('button', { onclick: paste }, '붙여넣기'));
    }
    parts.push(el('label', {}, el('input', {
      type: 'checkbox', checked: prefs.finger,
      onchange: (e) => { prefs.finger = e.target.checked; savePrefs(); }
    }), '손가락 필기'));
    options.replaceChildren(...parts.flat());
  }

  function place(list, offset) {
    const copies = list.map((i) => ({ ...transform(i, (x) => x + offset, (y) => y + offset, 1), ...pick(newItem({})) }));
    commit(copies);
    selection = new Set(copies.map((c) => c.id));
    prefs.tool = 'lasso';
    renderOptions();
  }
  const pick = ({ id, doc, page: p, z, t }) => ({ id, doc, page: p, z, t });
  function copySelection() {
    clipboard = structuredClone(selected());
    toast('복사했습니다');
    renderOptions();
  }
  const paste = () => clipboard.length && place(clipboard, 24);
  const duplicateSelection = () => selection.size && place(selected(), 18);
  function deleteSelection() {
    if (!selection.size) return;
    commit([...selection].map(tombstone));
    selection.clear();
    renderOptions();
  }

  function startErase(point, e) {
    gesture = { type: 'erase', id: e.pointerId, at: point, radius: 10 / view.s };
    preview = new Map();
    erase(point);
  }

  function erase(point) {
    const [x, y] = point;
    const { radius } = gesture;
    gesture.at = point;
    for (const item of items()) {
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

  function startSelection(point, e) {
    const [x, y] = point;
    if (selection.size && selected().length) {
      const b = bounds(selected());
      const mode = dist(x, y, b.x + b.w, b.y + b.h) < 18 / view.s ? 'scale'
        : x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h ? 'move' : null;
      if (mode) {
        gesture = { type: mode, id: e.pointerId, from: point, box: b, items: selected() };
        return;
      }
    }
    selection.clear();
    gesture = { type: 'lasso', id: e.pointerId, points: [point] };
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

  function finishLasso() {
    const { points } = gesture;
    const [x, y] = points[0];
    const small = points.every((p) => dist(p[0], p[1], x, y) < 6 / view.s);
    if (small) {
      const hit = items().reverse().find((i) => hits(i, x, y, 6 / view.s));
      if (hit) selection = new Set([hit.id]);
    } else {
      selection = new Set(items().filter((i) => {
        const probe = outline(i);
        return probe.filter((p) => inPolygon(p, points)).length > probe.length / 2;
      }).map((i) => i.id));
    }
  }

  function startText(point) {
    const [x, y] = point;
    const existing = items().reverse().find((i) => i.type === 'text' && hits(i, x, y, 4));
    const item = existing ?? newItem({
      type: 'text', x: round(x), y: round(y), w: page.infinite ? 260 : Math.max(80, Math.min(260, page.w - x - 8)),
      h: 0, text: '', color: prefs.color, size: 10 + prefs.size * 3
    });
    const area = el('textarea', { class: 'text-input' });
    area.value = item.text;
    Object.assign(area.style, {
      left: `${view.x + item.x * view.s}px`,
      top: `${view.y + item.y * view.s}px`,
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

  function startTool(e) {
    const point = toPage(e);
    const eraserButton = (e.buttons & 32) !== 0 || e.button === 5;
    const tool = eraserButton ? 'eraser' : prefs.tool;
    if (tool === 'eraser') startErase(point, e);
    else if (tool === 'lasso') startSelection(point, e);
    else if (tool === 'text') gesture = { type: 'tap', id: e.pointerId, point };
    else if (tool === 'shape') {
      const [x, y] = point.map(round);
      gesture = { type: 'shape', id: e.pointerId, item: newItem({ type: 'shape', shape: prefs.shape, color: prefs.color, size: prefs.size, x1: x, y1: y, x2: x, y2: y }) };
    } else {
      const hl = tool === 'hl';
      gesture = {
        type: 'draw', id: e.pointerId, log: [raw('down', e)], seen: [e.timeStamp, e.clientX, e.clientY],
        item: newItem({ type: 'stroke', tool: hl ? 'hl' : 'pen', color: hl ? prefs.hlColor : prefs.color, size: hl ? prefs.size * 6 : prefs.size, pts: [sample(e)] })
      };
    }
    draw();
  }

  const raw = (kind, e) => [kind, Math.round(e.timeStamp * 10) / 10, round(e.clientX), round(e.clientY), round(e.pressure)];

  function keepTrace(end) {
    if (gesture?.type !== 'draw') return;
    const { item, log } = gesture;
    trace.push({ end, type: item.tool, size: item.size, zoom: view.s, log, pts: item.pts });
    if (trace.length > 40) trace.shift();
  }

  function sample(e) {
    const [x, y] = toPage(e);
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
  const local = (e) => {
    const rect = stage.getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top, type: e.pointerType };
  };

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
    if (!page) return;
    if (textEditor) { finishText(); return; }
    const touch = e.pointerType === 'touch';
    if (e.pointerType === 'pen') {
      if (gesture && pointers.get(gesture.id)?.type === 'touch') cancelGesture();
      penUntil = Infinity;
    }
    if (touch && Date.now() < penUntil) return;
    pointers.set(e.pointerId, local(e));
    live.setPointerCapture(e.pointerId);
    if (touch && touchList().length === 2) {
      cancelGesture();
      gesture = { type: 'pinch', ...pinchState() };
      return;
    }
    if (gesture) return;
    if (e.button === 1 || spaceDown || prefs.tool === 'hand' || (touch && !prefs.finger)) {
      gesture = { type: 'pan', id: e.pointerId, ...local(e), from: local(e) };
    } else if (e.button === 0 || e.button === 5 || e.pointerType === 'pen') startTool(e);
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
    const point = toPage(e);
    if (gesture.type === 'pan') {
      const at = local(e);
      view.x += at.x - gesture.x;
      view.y += at.y - gesture.y;
      Object.assign(gesture, { x: at.x, y: at.y });
      draw();
    } else if (gesture.type === 'draw') {
      const coalesced = e.getCoalescedEvents?.() ?? [];
      gesture.log.push(raw('move', e), ...coalesced.map((c) => raw('part', c)));
      for (const each of coalesced.length ? coalesced : [e]) if (isNew(each)) addPoint(sample(each));
      drawLive();
    } else if (gesture.type === 'shape') {
      Object.assign(gesture.item, { x2: round(point[0]), y2: round(point[1]) });
      paintLive();
    } else if (gesture.type === 'erase') erase(point);
    else if (gesture.type === 'lasso') {
      gesture.points.push(point);
      paintLive();
    } else if (gesture.type === 'move' || gesture.type === 'scale') moveSelection(point);
  }, { signal });

  function release(e, cancelled) {
    sync.hold();
    if (e.pointerType === 'pen') penUntil = Date.now() + 300;
    if (!pointers.delete(e.pointerId) || !gesture) return;
    if (gesture.type === 'pinch') {
      if (touchList().length < 2) gesture = null;
      return;
    }
    if (e.pointerId !== gesture.id) return;
    if (cancelled) { cancelGesture(); return; }
    if (gesture.type === 'draw') {
      const [x, y] = toPage(e);
      const end = gesture.item.pts.at(-1);
      if (dist(end[0], end[1], x, y) > 0) gesture.item.pts.push([round(x), round(y), end[2]]);
      gesture.log.push(raw('up', e));
      keepTrace('up');
      commit([gesture.item]);
    }
    else if (gesture.type === 'shape') {
      const { x1, y1, x2, y2 } = gesture.item;
      if (dist(x1, y1, x2, y2) > 3) commit([gesture.item]);
    } else if (gesture.type === 'erase') finishErase();
    else if (gesture.type === 'lasso') finishLasso();
    else if (gesture.type === 'move' || gesture.type === 'scale') {
      if (preview) {
        const changes = [...preview.values()].flat().filter((i) => store.get(i.id));
        preview = null;
        commit(changes);
      }
    } else if (gesture.type === 'tap') startText(gesture.point);
    else if (gesture.type === 'pan' && e.pointerType === 'touch' && !page.infinite) {
      const dx = e.clientX - stage.getBoundingClientRect().left - gesture.from.x;
      if (Math.abs(dx) > 90 && page.w * view.s <= stage.clientWidth) {
        gesture = null;
        step(dx < 0 ? 1 : -1);
        return;
      }
    }
    const wasSelecting = prefs.tool === 'lasso';
    gesture = null;
    renderBackground();
    draw();
    if (wasSelecting) renderOptions();
  }
  live.addEventListener('pointerup', (e) => release(e, false), { signal });
  live.addEventListener('pointercancel', (e) => release(e, true), { signal });

  stage.addEventListener('wheel', (e) => {
    e.preventDefault();
    const at = local(e);
    if (e.ctrlKey || e.metaKey) zoomAt(at.x, at.y, Math.exp(-e.deltaY * 0.005));
    else {
      view.x -= e.deltaX;
      view.y -= e.deltaY;
      draw();
    }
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
    for (const file of files) {
      try {
        const { blob, w, h } = await shrink(file);
        const maxW = page.infinite ? 360 : page.w * 0.6;
        const maxH = page.infinite ? 360 : page.h * 0.6;
        const k = Math.min(1, maxW / w, maxH / h);
        const cx = page.infinite ? (stage.clientWidth / 2 - view.x) / view.s : page.w / 2;
        const cy = page.infinite ? (stage.clientHeight / 2 - view.y) / view.s : page.h / 2;
        const shift = added.length * 18;
        added.push(newItem({
          type: 'image', blob: await store.addBlob(blob),
          x: round(cx - (w * k) / 2 + shift), y: round(cy - (h * k) / 2 + shift), w: round(w * k), h: round(h * k)
        }));
      } catch (error) {
        console.warn(error);
        toast('이 이미지는 불러올 수 없습니다');
      }
    }
    if (!added.length) return;
    commit(added);
    prefs.tool = 'lasso';
    selection = new Set(added.map((i) => i.id));
    renderOptions();
  }

  async function addImage() {
    insertImages(await pickFile('image/*', true));
  }

  function showPage(next) {
    if (!next) return;
    finishText();
    page = next;
    selection.clear();
    cancelGesture();
    window.history.replaceState(null, '', `#doc/${docId}/${page.id}`);
    renderHeader();
    renderOptions();
    fit();
    if (panel === 'pages') renderPanel();
  }

  function step(delta) {
    const pages = pagesOf(docId);
    showPage(pages[pages.findIndex((p) => p.id === page.id) + delta]);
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
    showPage(created);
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
    const index = pages.findIndex((p) => p.id === page.id);
    if (['lined', 'grid', 'dots', 'cornell', 'blank'].includes(action)) await store.patch(page.id, { template: action });
    else if (action === 'color') await store.patch(page.id, { color: page.color === '#ffffff' ? '#fdf6e3' : page.color === '#fdf6e3' ? '#1f2328' : '#ffffff' });
    else if (action === 'bookmark') await store.patch(page.id, { bookmark: !page.bookmark });
    else if (action === 'copy') {
      const copy = { ...page, id: uid(), order: orderAfter(page) };
      await store.put([copy, ...items().map((i) => ({ ...i, id: uid(), page: copy.id }))]);
      showPage(copy);
    } else if (action === 'up' || action === 'down') {
      const other = pages[index + (action === 'up' ? -1 : 1)];
      if (other) await store.put([{ ...page, order: other.order }, { ...other, order: page.order }]);
    } else if (action === 'pdf') {
      const [file] = await pickFile('application/pdf');
      if (!file) return;
      try {
        const next = pages[index + 1];
        const gap = next ? next.order - page.order : 1000;
        const added = await pdfPages(file, docId, page.order + gap / 10000, gap / 10000);
        await store.put(added);
        showPage(added[0]);
      } catch (error) {
        console.warn(error);
        toast('PDF를 열 수 없습니다');
      }
    } else if (action === 'delete') {
      if (pages.length === 1) toast('마지막 페이지는 삭제할 수 없습니다');
      else if (await confirmDialog('이 페이지를 삭제할까요?')) {
        const doomed = page;
        await store.remove([doomed.id, ...items().map((i) => i.id)]);
        showPage(pages[index + 1] ?? pages[index - 1]);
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
      recordButton.textContent = '녹음';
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
    requestAnimationFrame(() => { resize(); fit(); });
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
      const holder = el('button', { class: `thumb${p.id === page.id ? ' on' : ''}`, onclick: () => showPage(p) },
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
  const refreshPanel = debounce(() => { if (!signal.aborted) renderPanel(); }, 500);

  function renderHeader() {
    const doc = store.get(docId);
    title.textContent = doc.title;
    const pages = pagesOf(docId);
    pageLabel.textContent = `${pages.findIndex((p) => p.id === page.id) + 1} / ${pages.length}`;
  }

  const unsubscribe = store.onChange((changed) => {
    if (!store.get(docId) || store.get(docId).trashed) { location.hash = ''; return; }
    const current = store.get(page?.id);
    if (!current) {
      showPage(pagesOf(docId)[0]);
      return;
    }
    const backgroundChanged = current.bg?.blob !== page.bg?.blob;
    page = current;
    if (backgroundChanged) renderBackground();
    for (const id of selection) if (!store.get(id)) selection.delete(id);
    renderHeader();
    draw();
    if (changed.some((r) => r.doc === docId || r.del)) refreshPanel();
  });

  const observer = new ResizeObserver(() => { resize(); });
  observer.observe(stage);
  updateHistoryButtons();
  renderOptions();
  if (page) {
    renderHeader();
    requestAnimationFrame(() => { resize(); fit(); });
  } else toast('페이지를 동기화하는 중입니다');

  return () => {
    finishText();
    abort.abort();
    unsubscribe();
    observer.disconnect();
    clearInterval(ticker);
    player.stop();
    recorder?.stop();
    recorder = null;
  };
}
