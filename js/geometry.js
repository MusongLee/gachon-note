export const dist = (ax, ay, bx, by) => Math.hypot(ax - bx, ay - by);

export function segmentDistance(px, py, ax, ay, bx, by) {
  const dx = bx - ax;
  const dy = by - ay;
  const length = dx * dx + dy * dy;
  const t = length ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / length)) : 0;
  return dist(px, py, ax + t * dx, ay + t * dy);
}

export function inPolygon([x, y], polygon) {
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const [xi, yi] = polygon[i];
    const [xj, yj] = polygon[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

export function densify(points, step) {
  const out = [points[0]];
  for (let i = 1; i < points.length; i++) {
    const [ax, ay, ap] = points[i - 1];
    const [bx, by, bp] = points[i];
    const n = Math.ceil(dist(ax, ay, bx, by) / step);
    for (let k = 1; k <= n; k++) {
      const t = k / n;
      out.push([ax + (bx - ax) * t, ay + (by - ay) * t, ap + (bp - ap) * t]);
    }
  }
  return out;
}

export function outline(item) {
  if (item.type === 'stroke') return item.pts;
  if (item.type === 'tape') return [[item.x1, item.y1], [item.x2, item.y2]];
  if (item.type === 'shape') {
    const { x1, y1, x2, y2 } = item;
    if (item.shape === 'rect') return [[x1, y1], [x2, y1], [x2, y2], [x1, y2], [x1, y1]];
    if (item.shape === 'ellipse') {
      const cx = (x1 + x2) / 2;
      const cy = (y1 + y2) / 2;
      return Array.from({ length: 49 }, (_, i) => [
        cx + (Math.abs(x2 - x1) / 2) * Math.cos((i / 48) * Math.PI * 2),
        cy + (Math.abs(y2 - y1) / 2) * Math.sin((i / 48) * Math.PI * 2)
      ]);
    }
    return [[x1, y1], [x2, y2]];
  }
  if (item.type === 'mark') return item.rects.flatMap(([x0, y0, x1, y1]) => [[x0, y0], [x1, y1]]);
  const { x, y, w, h } = item;
  return [[x, y], [x + w, y], [x + w, y + h], [x, y + h], [x, y]];
}

export function bounds(items) {
  let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
  for (const item of items) {
    const pad = (item.size ?? 0) / 2;
    for (const [x, y] of outline(item)) {
      x1 = Math.min(x1, x - pad);
      y1 = Math.min(y1, y - pad);
      x2 = Math.max(x2, x + pad);
      y2 = Math.max(y2, y + pad);
    }
  }
  return { x: x1, y: y1, w: x2 - x1, h: y2 - y1 };
}

export function hits(item, x, y, radius) {
  if (item.type === 'mark') {
    return item.rects.some(([x0, y0, x1, y1]) => x >= x0 - radius && x <= x1 + radius && y >= y0 - radius && y <= y1 + radius);
  }
  if (['image', 'text', 'audio', 'memo', 'link'].includes(item.type)) {
    return x >= item.x - radius && x <= item.x + item.w + radius && y >= item.y - radius && y <= item.y + item.h + radius;
  }
  const points = outline(item);
  const reach = radius + item.size / 2;
  if (points.length === 1) return dist(x, y, points[0][0], points[0][1]) <= reach;
  return points.some((p, i) => i && segmentDistance(x, y, points[i - 1][0], points[i - 1][1], p[0], p[1]) <= reach);
}

export function transform(item, fx, fy, scale) {
  const out = structuredClone(item);
  if (out.type === 'stroke') out.pts = out.pts.map(([x, y, p]) => [fx(x), fy(y), p]);
  else if (out.type === 'shape' || out.type === 'tape') {
    Object.assign(out, { x1: fx(out.x1), y1: fy(out.y1), x2: fx(out.x2), y2: fy(out.y2) });
  } else if (out.type === 'mark') out.rects = out.rects.map(([x0, y0, x1, y1]) => [fx(x0), fy(y0), fx(x1), fy(y1)]);
  else {
    Object.assign(out, { x: fx(out.x), y: fy(out.y), w: out.w * scale, h: out.h * scale });
    if (out.type === 'text') out.size *= scale;
  }
  if (out.type === 'stroke' || out.type === 'shape' || out.type === 'tape') out.size *= scale;
  return out;
}

function samples(item, step) {
  if (item.type === 'text') {
    const out = [];
    for (let x = item.x; x <= item.x + item.w; x += step) {
      for (let y = item.y; y <= item.y + item.h; y += step) out.push([x, y]);
    }
    return out;
  }
  return densify(outline(item).map(([x, y]) => [x, y, 0]), step);
}

export function cluster(items, seed, gap) {
  const half = (i) => (i.type === 'text' ? 0 : i.size / 2);
  const points = new Map(items.map((i) => [i, samples(i, gap / 2)]));
  const cell = gap * 2;
  const grid = new Map();
  for (const [item, list] of points) {
    for (const [x, y] of list) {
      const key = `${Math.floor(x / cell)},${Math.floor(y / cell)}`;
      if (!grid.has(key)) grid.set(key, []);
      grid.get(key).push([x, y, item]);
    }
  }
  const widest = Math.max(0, ...items.map(half));
  const found = new Set([seed]);
  for (const item of found) {
    const span = Math.ceil((gap + half(item) + widest) / cell);
    for (const [x, y] of points.get(item)) {
      const cx = Math.floor(x / cell);
      const cy = Math.floor(y / cell);
      for (let i = cx - span; i <= cx + span; i++) {
        for (let j = cy - span; j <= cy + span; j++) {
          for (const [px, py, other] of grid.get(`${i},${j}`) ?? []) {
            if (!found.has(other) && dist(x, y, px, py) <= gap + half(item) + half(other)) found.add(other);
          }
        }
      }
    }
  }
  return [...found];
}
