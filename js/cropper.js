import { el, openDialog } from './util.js';

export async function cropSquare(file) {
  let bitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    return null;
  }
  const box = 280;
  const k = Math.min(box / bitmap.width, box / bitmap.height);
  const dw = Math.round(bitmap.width * k);
  const dh = Math.round(bitmap.height * k);
  const canvas = el('canvas', { class: 'crop-canvas', width: dw * 2, height: dh * 2 });
  canvas.style.width = `${dw}px`;
  canvas.style.height = `${dh}px`;
  canvas.getContext('2d').drawImage(bitmap, 0, 0, dw * 2, dh * 2);
  const frame = el('div', { class: 'crop-frame' });
  const limit = Math.min(dw, dh);
  let side = limit * 0.7;
  let x = (dw - side) / 2;
  let y = (dh - side) / 2;
  const place = () => {
    x = Math.max(0, Math.min(dw - side, x));
    y = Math.max(0, Math.min(dh - side, y));
    Object.assign(frame.style, { left: `${x}px`, top: `${y}px`, width: `${side}px`, height: `${side}px` });
  };
  let from = null;
  frame.addEventListener('pointerdown', (e) => {
    frame.setPointerCapture(e.pointerId);
    from = [e.clientX, e.clientY];
  });
  frame.addEventListener('pointermove', (e) => {
    if (!from) return;
    x += e.clientX - from[0];
    y += e.clientY - from[1];
    from = [e.clientX, e.clientY];
    place();
  });
  const end = () => { from = null; };
  frame.addEventListener('pointerup', end);
  frame.addEventListener('pointercancel', end);
  const stage = el('div', { class: 'crop-stage' }, canvas, frame);
  stage.style.width = `${dw}px`;
  stage.style.height = `${dh}px`;
  const slider = el('input', {
    type: 'range', min: '0.2', max: '1', step: '0.01', value: '0.7', 'aria-label': 'Size',
    oninput: (e) => {
      const cx = x + side / 2;
      const cy = y + side / 2;
      side = limit * Number(e.target.value);
      x = cx - side / 2;
      y = cy - side / 2;
      place();
    }
  });
  place();
  const area = await openDialog('Crop a square', el('div', { class: 'crop' }, stage, slider), [
    { label: 'Cancel', value: () => null },
    { label: 'Add', class: 'primary', value: () => ({ x: x / k, y: y / k, s: side / k }) }
  ]);
  if (!area) return null;
  const out = el('canvas', { width: 256, height: 256 });
  out.getContext('2d').drawImage(bitmap, area.x, area.y, area.s, area.s, 0, 0, 256, 256);
  return new Promise((resolve) => out.toBlob(resolve, 'image/jpeg', 0.9));
}
