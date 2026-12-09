import { el } from './util.js';

const KEY = 'gn.shapeSnap';
const SAMPLES = 72;

export const HOLD = 800;
export const snapEnabled = () => localStorage.getItem(KEY) !== '0';

export function snapSwitch() {
  return el('label', { class: 'switch-row' }, el('span', {}, 'Hold to Straighten', el('small', {}, 'Hold the pen after a line, box or circle')),
    el('input', { type: 'checkbox', role: 'switch', checked: snapEnabled(), onchange: (e) => localStorage.setItem(KEY, e.target.checked ? '1' : '0') }));
}

function resample(pts, count) {
  const total = pts.slice(1).reduce((sum, p, i) => sum + Math.hypot(p[0] - pts[i][0], p[1] - pts[i][1]), 0);
  if (!total) return [];
  const out = [[pts[0][0], pts[0][1]]];
  const step = total / (count - 1);
  let carried = 0;
  for (let i = 1; i < pts.length; i++) {
    const [ax, ay] = pts[i - 1];
    const [bx, by] = pts[i];
    const length = Math.hypot(bx - ax, by - ay);
    while (length && carried + step <= length + 1e-9 && out.length < count) {
      carried += step;
      out.push([ax + ((bx - ax) * carried) / length, ay + ((by - ay) * carried) / length]);
    }
    carried -= length;
  }
  while (out.length < count) out.push([pts.at(-1)[0], pts.at(-1)[1]]);
  return { points: out, total };
}

function asLine(points, total, scale) {
  const [a, b] = [points[0], points.at(-1)];
  const chord = Math.hypot(b[0] - a[0], b[1] - a[1]);
  if (chord * scale < 40 || chord / total < 0.9) return null;
  const deviation = Math.max(...points.map((p) => Math.abs((p[0] - a[0]) * (b[1] - a[1]) - (p[1] - a[1]) * (b[0] - a[0])) / chord));
  if (deviation > Math.max(chord * 0.06, 3 / scale)) return null;
  let [x2, y2] = b;
  const angle = Math.atan2(y2 - a[1], x2 - a[0]);
  const near = (target) => Math.abs(Math.atan2(Math.sin(angle - target), Math.cos(angle - target))) < 0.05;
  if (near(0) || near(Math.PI)) y2 = a[1];
  else if (near(Math.PI / 2) || near(-Math.PI / 2)) x2 = a[0];
  return { shape: 'line', x1: a[0], y1: a[1], x2, y2 };
}

function asClosed(points, scale) {
  const xs = points.map((p) => p[0]);
  const ys = points.map((p) => p[1]);
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const w = x1 - x0;
  const h = y1 - y0;
  if (Math.min(w, h) * scale < 24) return null;
  const gap = Math.hypot(points[0][0] - points.at(-1)[0], points[0][1] - points.at(-1)[1]);
  if (gap > Math.max(w, h) * 0.3) return null;
  const cx = (x0 + x1) / 2;
  const cy = (y0 + y1) / 2;
  let round = 0;
  let boxy = 0;
  for (const [x, y] of points) {
    const nx = Math.abs(x - cx) / (w / 2);
    const ny = Math.abs(y - cy) / (h / 2);
    round += Math.abs(Math.hypot(nx, ny) - 1);
    boxy += Math.abs(Math.max(nx, ny) - 1);
  }
  round /= points.length;
  boxy /= points.length;
  if (Math.min(round, boxy) > 0.1) return null;
  return { shape: round <= boxy ? 'ellipse' : 'rect', x1: x0, y1: y0, x2: x1, y2: y1 };
}

export function recognize(pts, scale) {
  if (pts.length < 6) return null;
  const sampled = resample(pts, SAMPLES);
  if (!sampled.points) return null;
  const { points, total } = sampled;
  const found = asLine(points, total, scale) ?? asClosed(points, scale);
  if (!found) return null;
  const round = (n) => Math.round(n * 100) / 100;
  return { ...found, x1: round(found.x1), y1: round(found.y1), x2: round(found.x2), y2: round(found.y2) };
}
