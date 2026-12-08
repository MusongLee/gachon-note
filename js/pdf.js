import * as pdfjs from '../vendor/pdf.min.mjs';
import { getBlob } from './sync.js';

pdfjs.GlobalWorkerOptions.workerSrc = new URL('../vendor/pdf.worker.min.mjs', import.meta.url).href;

const docs = new Map();

export function openData(data) {
  return pdfjs.getDocument({
    data,
    cMapUrl: new URL('../vendor/cmaps/', import.meta.url).href,
    cMapPacked: true,
    standardFontDataUrl: new URL('../vendor/standard_fonts/', import.meta.url).href
  }).promise;
}

export function load(blobId) {
  if (!docs.has(blobId)) {
    const promise = getBlob(blobId).then((b) => b.arrayBuffer()).then((d) => openData(new Uint8Array(d)));
    promise.catch(() => docs.delete(blobId));
    docs.set(blobId, promise);
  }
  return docs.get(blobId);
}

export async function release(blobId, number) {
  const page = await (await load(blobId)).getPage(number);
  page.cleanup();
}

export async function renderRegion(blobId, number, scale, area) {
  const page = await (await load(blobId)).getPage(number);
  const viewport = page.getViewport({ scale, offsetX: -area.x * scale, offsetY: -area.y * scale });
  const canvas = document.createElement('canvas');
  canvas.width = Math.ceil(area.w * scale);
  canvas.height = Math.ceil(area.h * scale);
  await page.render({ canvasContext: canvas.getContext('2d'), viewport }).promise;
  return canvas;
}

export async function renderPage(blobId, number, scale) {
  const page = await (await load(blobId)).getPage(number);
  const base = page.getViewport({ scale: 1 });
  const limited = Math.min(scale, 4096 / Math.max(base.width, base.height));
  const viewport = page.getViewport({ scale: limited });
  const canvas = document.createElement('canvas');
  canvas.width = Math.ceil(viewport.width);
  canvas.height = Math.ceil(viewport.height);
  await page.render({ canvasContext: canvas.getContext('2d'), viewport }).promise;
  return canvas;
}
