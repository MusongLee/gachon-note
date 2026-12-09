import { load } from './pdf.js';

const cache = new Map();
const done = new Map();
export const ready = (blobId, number) => done.get(`${blobId}:${number}`) ?? null;
const measure = document.createElement('canvas').getContext('2d');
const segmenter = Intl.Segmenter ? new Intl.Segmenter(undefined, { granularity: 'word' }) : null;

export function pageText(blobId, number) {
  const key = `${blobId}:${number}`;
  if (!cache.has(key)) {
    const promise = extract(blobId, number);
    promise.then((chars) => done.set(key, chars), () => cache.delete(key));
    cache.set(key, promise);
  }
  return cache.get(key);
}

async function extract(blobId, number) {
  const page = await (await load(blobId)).getPage(number);
  const viewport = page.getViewport({ scale: 1 });
  const { items, styles } = await page.getTextContent();
  const lines = [];
  let line = null;
  for (const item of items) {
    if (!item.str) continue;
    const [va, vb, vc, vd, ve, vf] = viewport.transform;
    const [a, b, c, d, e, f] = item.transform;
    const x = va * e + vc * f + ve;
    const y = vb * e + vd * f + vf;
    const dirX = va * a + vc * b;
    const dirY = vb * a + vd * b;
    const length = Math.hypot(dirX, dirY) || 1;
    const ux = dirX / length;
    const uy = dirY / length;
    const size = Math.hypot(va * c + vc * d, vb * c + vd * d) || item.height || 10;
    const style = styles[item.fontName] ?? {};
    const ascent = Number.isFinite(style.ascent) && style.ascent > 0 ? style.ascent : 0.8;
    const descent = Number.isFinite(style.descent) && style.descent < 0 ? style.descent : -0.2;
    measure.font = `100px ${style.fontFamily || 'sans-serif'}`;
    const full = measure.measureText(item.str).width || 1;
    const along = (i) => (measure.measureText(item.str.slice(0, i)).width / full) * item.width;
    const dx = line ? x - line.endX : 0;
    const dy = line ? y - line.endY : 0;
    const gap = dx * ux + dy * uy;
    const drift = Math.abs(dy * ux - dx * uy);
    if (!line || drift > size * 0.5 || gap > size * 1.5 || gap < -size || Math.abs(ux - line.ux) + Math.abs(uy - line.uy) > 0.05) {
      line = { chars: [], ux, uy };
      lines.push(line);
    } else if (gap > size * 0.2 && !/\s$/.test(line.chars.at(-1).ch) && !/^\s/.test(item.str)) {
      line.chars.push({ ch: ' ', ...box(line.endX, line.endY, ux, uy, 0, gap, size, ascent, descent) });
    }
    let offset = 0;
    for (const ch of item.str) {
      const from = along(offset);
      offset += ch.length;
      line.chars.push({ ch, ...box(x, y, ux, uy, from, along(offset), size, ascent, descent) });
    }
    line.endX = x + ux * item.width;
    line.endY = y + uy * item.width;
  }
  const chars = [];
  lines.forEach((each, index) => {
    for (const c of each.chars) chars.push({ ...c, line: index });
  });
  return chars;
}

function box(x, y, ux, uy, from, to, size, ascent, descent) {
  const xs = [];
  const ys = [];
  for (const t of [from, to]) {
    for (const rise of [ascent * size, descent * size]) {
      xs.push(x + ux * t + uy * rise);
      ys.push(y + uy * t - ux * rise);
    }
  }
  return { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) };
}

const away = (c, x, y) => [Math.max(c.y0 - y, 0, y - c.y1), Math.max(c.x0 - x, 0, x - c.x1)];

export function charAt(chars, x, y) {
  let best = -1;
  let score = Infinity;
  chars.forEach((c, i) => {
    const [dy, dx] = away(c, x, y);
    const next = dy * 1000 + dx + Math.abs((c.x0 + c.x1) / 2 - x) * 0.001;
    if (next < score) {
      score = next;
      best = i;
    }
  });
  return best;
}

export function wordAt(chars, x, y, slack) {
  let hit = -1;
  let score = slack;
  chars.forEach((c, i) => {
    if (!c.ch.trim()) return;
    const next = Math.hypot(...away(c, x, y));
    if (next < score || (next === 0 && hit < 0)) {
      score = next;
      hit = i;
    }
  });
  if (hit < 0) return null;
  let first = hit;
  let last = hit;
  while (first > 0 && chars[first - 1].line === chars[hit].line) first--;
  while (last < chars.length - 1 && chars[last + 1].line === chars[hit].line) last++;
  const text = chars.slice(first, last + 1).map((c) => c.ch).join('');
  const target = chars.slice(first, hit).map((c) => c.ch).join('').length;
  const parts = segmenter
    ? segmenter.segment(text)
    : [...text.matchAll(/[\p{L}\p{N}_]+|\s+|./gu)].map((m) => ({ segment: m[0], index: m.index }));
  for (const { segment, index } of parts) {
    if (target < index || target >= index + segment.length) continue;
    const from = first + [...text.slice(0, index)].length;
    return [from, from + [...segment].length];
  }
  return [hit, hit + 1];
}

export function rects(chars, from, to) {
  const out = [];
  let current = null;
  for (let i = from; i < to; i++) {
    const c = chars[i];
    if (current?.line === c.line) {
      current.x0 = Math.min(current.x0, c.x0);
      current.y0 = Math.min(current.y0, c.y0);
      current.x1 = Math.max(current.x1, c.x1);
      current.y1 = Math.max(current.y1, c.y1);
    } else {
      current = { line: c.line, x0: c.x0, y0: c.y0, x1: c.x1, y1: c.y1 };
      out.push(current);
    }
  }
  return out;
}

export function textOf(chars, from, to) {
  let out = '';
  for (let i = from; i < to; i++) {
    if (i > from && chars[i].line !== chars[i - 1].line) out += '\n';
    out += chars[i].ch;
  }
  return out.trim();
}
