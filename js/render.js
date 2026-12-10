import { getBlob } from './sync.js';

const images = new Map();

export function loadImage(blobId) {
  let entry = images.get(blobId);
  if (!entry) {
    entry = {};
    entry.promise = getBlob(blobId).then(async (blob) => {
      const img = new Image();
      img.src = URL.createObjectURL(blob);
      await img.decode();
      entry.img = img;
      return img;
    });
    entry.promise.catch(() => setTimeout(() => images.delete(blobId), 3000));
    images.set(blobId, entry);
  }
  return entry;
}

export const FONT = '"Apple SD Gothic Neo", "Noto Sans KR", "Malgun Gothic", sans-serif';

export function wrapText(ctx, text, width) {
  const lines = [];
  for (const paragraph of text.split('\n')) {
    let line = '';
    for (const char of paragraph) {
      if (line && ctx.measureText(line + char).width > width) {
        lines.push(line);
        line = char;
      } else line += char;
    }
    lines.push(line);
  }
  return lines;
}

const measurer = document.createElement('canvas').getContext('2d');
export function textHeight(text, width, size) {
  measurer.font = `${size}px ${FONT}`;
  return wrapText(measurer, text, width).length * size * 1.35;
}

const outlines = new WeakMap();

function turn(pts, i, reach) {
  const [x, y] = pts[i];
  let a = i;
  let b = i;
  while (a > 0 && Math.hypot(pts[a][0] - x, pts[a][1] - y) < reach) a--;
  while (b < pts.length - 1 && Math.hypot(pts[b][0] - x, pts[b][1] - y) < reach) b++;
  const ux = x - pts[a][0], uy = y - pts[a][1], vx = pts[b][0] - x, vy = pts[b][1] - y;
  const length = Math.hypot(ux, uy) * Math.hypot(vx, vy);
  return length ? (ux * vx + uy * vy) / length : 1;
}

export function corners(pts, reach) {
  const cos = pts.map((_, i) => turn(pts, i, reach));
  const found = new Set();
  for (let i = 1; i < pts.length - 1; i++) {
    if (cos[i] >= 0.5) continue;
    let best = i;
    while (i + 1 < pts.length - 1 && cos[i + 1] < 0.5) {
      i++;
      if (cos[i] < cos[best]) best = i;
    }
    found.add(best);
  }
  return found;
}

function refine(pts, width) {
  const sharp = corners(pts, width);
  let out = pts;
  for (let pass = 0; pass < 2; pass++) {
    out = out.map((p, i) => (i === 0 || i === out.length - 1 || sharp.has(i) ? p
      : p.map((v, k) => (out[i - 1][k] + 2 * v + out[i + 1][k]) / 4)));
  }
  const limit = width * 0.08;
  out = out.map((p, i) => {
    const dx = p[0] - pts[i][0];
    const dy = p[1] - pts[i][1];
    const moved = Math.hypot(dx, dy);
    return moved > limit ? [pts[i][0] + (dx * limit) / moved, pts[i][1] + (dy * limit) / moved, p[2]] : p;
  });
  const spacing = width * 0.2;
  const near = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1]) < spacing;
  const kept = [[...out[0], true]];
  for (let i = 1; i < out.length; i++) {
    const must = sharp.has(i) || i === out.length - 1;
    if (!must && near(out[i], kept.at(-1))) continue;
    if (must && !kept.at(-1)[3] && near(out[i], kept.at(-1))) kept.pop();
    kept.push([...out[i], must]);
  }
  return kept;
}

function settle(pts, width) {
  const [x, y] = pts[0];
  const dot = pts.every((p) => Math.hypot(p[0] - x, p[1] - y) < width);
  const early = Math.min(pts.length - 1, 4);
  const reference = pts[early][2] || 0.3;
  return pts.map(([px, py, p], i) => {
    let pressure = p || reference;
    if (i < early) pressure = Math.min(pressure, reference);
    return [px, py, dot ? Math.min(pressure, 0.3) : pressure];
  });
}

function centerline(points, step) {
  const middle = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2];
  const out = [points[0]];
  const curve = (from, control, to) => {
    const length = Math.hypot(control[0] - from[0], control[1] - from[1]) + Math.hypot(to[0] - control[0], to[1] - control[1]);
    const count = Math.max(1, Math.ceil(length / step));
    for (let i = 1; i <= count; i++) {
      const t = i / count;
      out.push(from.slice(0, 3).map((v, k) => (1 - t) ** 2 * v + 2 * (1 - t) * t * control[k] + t * t * to[k]));
    }
  };
  for (let i = 1; i < points.length - 1; i++) {
    const point = points[i];
    const next = middle(point, points[i + 1]);
    if (point[3]) {
      out.push(point, next);
    } else curve(out.at(-1), point, next);
  }
  if (points.length > 1) out.push(points.at(-1));
  return out;
}

function penRuns({ pts, size, flat }) {
  const width = size * 0.95;
  const step = width * 0.03;
  const level = (p) => Math.round((width * (1 - 0.9 * (0.5 - (flat ? 0.5 : p)))) / step) * step;
  const line = centerline(refine(settle(pts, width), width), width * 0.25);
  if (line.length === 1) line.push([line[0][0] + 0.01, line[0][1], line[0][2]]);
  const runs = [];
  for (let i = 1; i < line.length; i++) {
    const a = line[i - 1];
    const b = line[i];
    const w = level((a[2] + b[2]) / 2);
    let run = runs.at(-1);
    if (run?.width !== w) {
      run = { width: w, path: new Path2D() };
      run.path.moveTo(a[0], a[1]);
      runs.push(run);
    }
    run.path.lineTo(b[0], b[1]);
  }
  return runs;
}

export function drawStroke(ctx, item, changing = false) {
  const { pts, size, color, tool } = item;
  ctx.save();
  ctx.strokeStyle = ctx.fillStyle = color;
  ctx.lineCap = ctx.lineJoin = 'round';
  if (tool !== 'hl') {
    let runs = changing ? null : outlines.get(item);
    if (!runs) {
      runs = penRuns(item);
      if (!changing) outlines.set(item, runs);
    }
    for (const run of runs) {
      ctx.lineWidth = run.width;
      ctx.stroke(run.path);
    }
  } else {
    ctx.globalAlpha *= item.alpha ?? 0.35;
    ctx.lineWidth = size;
    ctx.beginPath();
    if (pts.length === 1) {
      ctx.arc(pts[0][0], pts[0][1], size / 2, 0, Math.PI * 2);
      ctx.fill();
    } else {
      ctx.moveTo(pts[0][0], pts[0][1]);
      for (const [x, y] of pts.slice(1)) ctx.lineTo(x, y);
      ctx.stroke();
    }
  }
  ctx.restore();
}

function drawShape(ctx, { shape, x1, y1, x2, y2, size, color }) {
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = size;
  ctx.lineCap = ctx.lineJoin = 'round';
  ctx.beginPath();
  if (shape === 'rect') ctx.rect(Math.min(x1, x2), Math.min(y1, y2), Math.abs(x2 - x1), Math.abs(y2 - y1));
  else if (shape === 'ellipse') ctx.ellipse((x1 + x2) / 2, (y1 + y2) / 2, Math.abs(x2 - x1) / 2, Math.abs(y2 - y1) / 2, 0, 0, Math.PI * 2);
  else {
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    if (shape === 'arrow') {
      const angle = Math.atan2(y2 - y1, x2 - x1);
      const head = 8 + size * 3;
      for (const side of [-0.45, 0.45]) {
        ctx.moveTo(x2, y2);
        ctx.lineTo(x2 - head * Math.cos(angle + side), y2 - head * Math.sin(angle + side));
      }
    }
  }
  ctx.stroke();
  ctx.restore();
}

const icons = new Map();
function drawIcon(ctx, item, onLoad, name) {
  if (!icons.has(name)) icons.set(name, Object.assign(new Image(), { src: `icons/ui/${name}.png` }));
  const img = icons.get(name);
  if (img.complete && img.naturalWidth) ctx.drawImage(img, item.x, item.y, item.w, item.h);
  else if (onLoad) img.addEventListener('load', onLoad, { once: true });
}

export const MARK_COLORS = { hl: '#e5ff00', ul: '#ef4444', st: '#ef4444' };

function drawMark(ctx, { style, rects, color }) {
  ctx.save();
  ctx.fillStyle = color ?? MARK_COLORS[style];
  if (style === 'hl') ctx.globalAlpha *= 0.42;
  for (const [x0, y0, x1, y1] of rects) {
    const h = y1 - y0;
    const line = Math.max(1, h * 0.09);
    if (style === 'hl') ctx.fillRect(x0, y0, x1 - x0, h);
    else ctx.fillRect(x0, style === 'ul' ? y1 - line : y0 + h * 0.56 - line / 2, x1 - x0, line);
  }
  ctx.restore();
}

const LINK_FONT = `600 12px ${FONT}`;
export function linkWidth(label) {
  measurer.font = LINK_FONT;
  return Math.ceil(measurer.measureText(label).width) + 16;
}

function drawLink(ctx, { x, y, h }, label) {
  ctx.save();
  ctx.fillStyle = '#1668d9';
  ctx.beginPath();
  const w = linkWidth(label);
  if (ctx.roundRect) ctx.roundRect(x, y, w, h, h / 2);
  else ctx.rect(x, y, w, h);
  ctx.fill();
  ctx.fillStyle = '#fff';
  ctx.font = LINK_FONT;
  ctx.textBaseline = 'middle';
  ctx.fillText(label, x + 8, y + h / 2 + 0.5);
  ctx.restore();
}


export const TAPE_SOLIDS = ['#fda4af', '#fdba74', '#fde047', '#86efac', '#7dd3fc', '#c4b5fd', '#e5e7eb', '#d6b88a'];
export const TAPE_PATTERNS = ['dots', 'grid', 'stripe', 'gingham', 'wave'];
const MOTIFS = {
  dots: ['#fff1f2', '#fb7185'],
  grid: ['#f0f9ff', '#38bdf8'],
  stripe: ['#fefce8', '#facc15'],
  gingham: ['#ffffff', '#818cf8'],
  wave: ['#ecfeff', '#22d3ee']
};

function paintMotif(ctx, name, length, w) {
  const [base, ink] = MOTIFS[name];
  const left = -8;
  const span = length + 16;
  ctx.fillStyle = base;
  ctx.fillRect(left, -w / 2, span, w);
  ctx.fillStyle = ctx.strokeStyle = ink;
  const top = -w / 2;
  if (name === 'dots') {
    const step = w / 3;
    for (let c = -1; c * step < span; c++) {
      for (let j = 0; j < 3; j++) {
        ctx.beginPath();
        ctx.arc(c * step + (j % 2 ? step / 2 : 0), top + (j + 0.5) * step, step * 0.2, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  } else if (name === 'grid') {
    const step = w / 3;
    ctx.lineWidth = Math.max(0.6, w * 0.035);
    ctx.beginPath();
    for (let x = left; x < length + 8; x += step) {
      ctx.moveTo(x, top);
      ctx.lineTo(x, top + w);
    }
    for (let j = 0; j <= 3; j++) {
      ctx.moveTo(left, top + j * step);
      ctx.lineTo(left + span, top + j * step);
    }
    ctx.stroke();
  } else if (name === 'stripe') {
    const gap = w * 0.5;
    for (let x = left - w; x < length + 8; x += gap) {
      ctx.beginPath();
      ctx.moveTo(x, top + w);
      ctx.lineTo(x + w * 0.22, top + w);
      ctx.lineTo(x + w + w * 0.22, top);
      ctx.lineTo(x + w, top);
      ctx.fill();
    }
  } else if (name === 'gingham') {
    const cell = w / 4;
    ctx.globalAlpha *= 0.4;
    for (let i = 0; i * cell < span; i += 2) ctx.fillRect(left + i * cell, top, cell, w);
    for (let j = 0; j < 4; j += 2) ctx.fillRect(left, top + j * cell, span, cell);
  } else {
    ctx.lineWidth = Math.max(0.7, w * 0.07);
    ctx.lineCap = 'round';
    for (let k = 0; k < 3; k++) {
      const y = top + (k + 0.5) * (w / 3);
      ctx.beginPath();
      for (let x = left; x <= length + 8; x += 1) {
        const v = y + Math.sin((x / (w * 0.5)) * Math.PI * 2) * w * 0.07;
        if (x === left) ctx.moveTo(x, v);
        else ctx.lineTo(x, v);
      }
      ctx.stroke();
    }
  }
}

function paintTape(ctx, item, length, onLoad) {
  const w = item.size;
  ctx.save();
  if (item.blob) {
    const entry = loadImage(item.blob);
    if (entry.img) for (let x = -w; x < length + w; x += w) ctx.drawImage(entry.img, x, -w / 2, w, w);
    else {
      ctx.fillStyle = '#e5e7eb';
      ctx.fillRect(-8, -w / 2, length + 16, w);
      if (onLoad) entry.promise.then(onLoad, () => setTimeout(onLoad, 3500));
    }
  } else if (MOTIFS[item.skin]) paintMotif(ctx, item.skin, length, w);
  else {
    ctx.fillStyle = item.skin?.startsWith('#') ? item.skin : TAPE_SOLIDS[0];
    ctx.fillRect(-8, -w / 2, length + 16, w);
  }
  ctx.restore();
}

function drawTape(ctx, item, onLoad) {
  const { x1, y1, x2, y2, size: w } = item;
  const length = Math.hypot(x2 - x1, y2 - y1);
  if (length < 1) return;
  const amp = Math.min(3, w * 0.12);
  const teeth = Math.max(3, Math.round(w / 5));
  ctx.save();
  ctx.translate(x1, y1);
  ctx.rotate(Math.atan2(y2 - y1, x2 - x1));
  const path = new Path2D();
  for (let i = 0; i <= teeth; i++) {
    const x = i % 2 ? -amp : 0;
    const y = -w / 2 + (w * i) / teeth;
    if (i) path.lineTo(x, y);
    else path.moveTo(x, y);
  }
  for (let i = teeth; i >= 0; i--) path.lineTo(length + (i % 2 ? amp : 0), -w / 2 + (w * i) / teeth);
  path.closePath();
  ctx.save();
  ctx.clip(path);
  paintTape(ctx, item, length, onLoad);
  ctx.restore();
  ctx.strokeStyle = 'rgba(0, 0, 0, .16)';
  ctx.lineWidth = 0.8;
  ctx.lineJoin = 'round';
  ctx.stroke(path);
  ctx.restore();
}

const swatches = new Map();
export function tapeSwatch(skin, blob, px, onReady) {
  const key = `${blob ?? skin}:${px}`;
  let canvas = swatches.get(key);
  if (canvas?.ready) return canvas;
  if (!canvas) {
    canvas = document.createElement('canvas');
    canvas.width = canvas.height = px;
    swatches.set(key, canvas);
  }
  const ctx = canvas.getContext('2d');
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, px, px);
  const item = { skin, blob, size: px };
  ctx.translate(0, px / 2);
  paintTape(ctx, item, px, onReady);
  canvas.ready = !blob || Boolean(loadImage(blob).img);
  return canvas;
}

export function drawItem(ctx, item, onLoad, playing, label) {
  if (item.type === 'tape') drawTape(ctx, item, onLoad);
  else   if (item.type === 'audio') drawIcon(ctx, item, onLoad, playing ? 'pause-box' : 'play-box');
  else if (item.type === 'memo') drawIcon(ctx, item, onLoad, 'memo');
  else if (item.type === 'mark') drawMark(ctx, item);
  else if (item.type === 'link') drawLink(ctx, item, label ?? '↗');
  else if (item.type === 'stroke') drawStroke(ctx, item);
  else if (item.type === 'shape') drawShape(ctx, item);
  else if (item.type === 'text') {
    ctx.save();
    ctx.fillStyle = item.color;
    ctx.font = `${item.size}px ${FONT}`;
    ctx.textBaseline = 'top';
    wrapText(ctx, item.text, item.w).forEach((line, i) => ctx.fillText(line, item.x, item.y + i * item.size * 1.35));
    ctx.restore();
  } else if (item.type === 'image') {
    const entry = loadImage(item.blob);
    if (entry.img) ctx.drawImage(entry.img, item.x, item.y, item.w, item.h);
    else {
      ctx.save();
      ctx.fillStyle = '#e5e7eb';
      ctx.fillRect(item.x, item.y, item.w, item.h);
      ctx.restore();
      if (onLoad) entry.promise.then(onLoad, () => setTimeout(onLoad, 3500));
    }
  }
}

export function drawTemplate(ctx, page, area) {
  const { template } = page;
  const dark = page.color === '#1f2328';
  ctx.save();
  ctx.strokeStyle = ctx.fillStyle = dark ? '#444c56' : '#d3d9e2';
  ctx.lineWidth = 0.8;
  const gap = template === 'lined' || template === 'cornell' ? 26 : 22;
  const startX = Math.floor(area.x / gap) * gap;
  const startY = Math.floor(area.y / gap) * gap;
  ctx.beginPath();
  if (template === 'lined' || template === 'grid' || template === 'cornell') {
    for (let y = Math.max(startY, page.infinite ? startY : gap * 2); y < area.y + area.h; y += gap) {
      ctx.moveTo(area.x, y);
      ctx.lineTo(area.x + area.w, y);
    }
  }
  if (template === 'grid') {
    for (let x = startX; x < area.x + area.w; x += gap) {
      ctx.moveTo(x, area.y);
      ctx.lineTo(x, area.y + area.h);
    }
  }
  if (template === 'cornell') {
    ctx.moveTo(page.w * 0.28, 0);
    ctx.lineTo(page.w * 0.28, page.h * 0.82);
    ctx.moveTo(0, page.h * 0.82);
    ctx.lineTo(page.w, page.h * 0.82);
  }
  ctx.stroke();
  if (template === 'dots' && area.w / gap < 250) {
    for (let x = startX; x < area.x + area.w; x += gap) {
      for (let y = startY; y < area.y + area.h; y += gap) ctx.fillRect(x - 1, y - 1, 2, 2);
    }
  }
  ctx.restore();
}
