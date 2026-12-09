import { corners } from './render.js';
import { el } from './util.js';

const KEY = 'gn.smoothing';
const LEVELS = { off: null, low: { sigma: 2.5, limit: 1.2 }, medium: { sigma: 5, limit: 2.5 }, high: { sigma: 9, limit: 4.5 } };
const SHORT = 14;
const CORNER_REACH = 6;
const STEPS = 8;

export const smoothingLevel = () => (localStorage.getItem(KEY) in LEVELS ? localStorage.getItem(KEY) : 'low');

export function smoothStroke(pts, scale, level = smoothingLevel()) {
  const preset = LEVELS[level];
  if (!preset || pts.length < 3) return pts;
  const at = [0];
  for (let i = 1; i < pts.length; i++) at.push(at[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
  if (at.at(-1) * scale < SHORT) return pts;
  const xs = pts.map((p) => p[0]);
  const ys = pts.map((p) => p[1]);
  const extent = Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys));
  const sigma = Math.min(preset.sigma / scale, extent / 8);
  const limit = preset.limit / scale;
  const fixed = [0, ...[...corners(pts, CORNER_REACH / scale)].sort((a, b) => a - b), pts.length - 1];
  const out = pts.slice();
  for (let part = 1; part < fixed.length; part++) {
    const first = fixed[part - 1];
    const last = fixed[part];
    let seg = first;
    const sample = (s) => {
      while (seg > first && at[seg] > s) seg--;
      while (seg < last - 1 && at[seg + 1] < s) seg++;
      const t = Math.max(0, Math.min(1, (s - at[seg]) / (at[seg + 1] - at[seg] || 1)));
      return [pts[seg][0] + (pts[seg + 1][0] - pts[seg][0]) * t, pts[seg][1] + (pts[seg + 1][1] - pts[seg][1]) * t];
    };
    for (let i = first + 1; i < last; i++) {
      const radius = Math.min(2.5 * sigma, at[i] - at[first], at[last] - at[i]);
      let x = 0;
      let y = 0;
      let total = 0;
      for (let k = -STEPS; k <= STEPS; k++) {
        const offset = (radius * k) / STEPS;
        const weight = Math.exp(-(offset * offset) / (2 * sigma * sigma));
        const [px, py] = sample(at[i] + offset);
        x += px * weight;
        y += py * weight;
        total += weight;
      }
      const dx = x / total - pts[i][0];
      const dy = y / total - pts[i][1];
      const k = Math.min(1, limit / (Math.hypot(dx, dy) || 1));
      out[i] = [Math.round((pts[i][0] + dx * k) * 100) / 100, Math.round((pts[i][1] + dy * k) * 100) / 100, pts[i][2]];
    }
  }
  return out;
}

export function smoothingControl() {
  const buttons = Object.keys(LEVELS).map((level) => el('button', {
    class: smoothingLevel() === level ? 'on' : '',
    onclick: () => {
      localStorage.setItem(KEY, level);
      for (const button of buttons) button.classList.toggle('on', button.textContent.toLowerCase() === level);
    }
  }, level[0].toUpperCase() + level.slice(1)));
  return el('div', { class: 'smoothing' }, el('span', {}, 'Handwriting Smoothing'), el('div', { class: 'levels' }, buttons));
}
