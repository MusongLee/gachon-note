import { PDFDocument } from '../vendor/pdf-lib.esm.min.js';
import * as store from './store.js';
import * as pdf from './pdf.js';
import { getBlob } from './sync.js';
import { pagesOf, itemsOf, A4 } from './model.js';
import { drawItem, drawTemplate, loadImage, wrapText, FONT } from './render.js';
import { bounds } from './geometry.js';
import { download } from './util.js';

const bytes = (canvas) => new Promise((resolve) => canvas.toBlob(async (b) => resolve(new Uint8Array(await b.arrayBuffer())), 'image/png'));

function makeCanvas(w, h, scale) {
  const canvas = document.createElement('canvas');
  const s = Math.min(scale, 4096 / Math.max(w, h));
  canvas.width = Math.ceil(w * s);
  canvas.height = Math.ceil(h * s);
  const ctx = canvas.getContext('2d');
  ctx.scale(s, s);
  return { canvas, ctx, s };
}

const printable = (pageId) => itemsOf(pageId).filter((i) => !['audio', 'memo', 'link'].includes(i.type));
const preload = (items) => Promise.all(items.filter((i) => i.type === 'image').map((i) => loadImage(i.blob).promise));

export async function pageCanvas(page, scale = 2) {
  const items = printable(page.id);
  await preload(items);
  let area = { x: 0, y: 0, w: page.w, h: page.h };
  if (page.infinite && items.length) {
    const b = bounds(items);
    area = { x: b.x - 30, y: b.y - 30, w: b.w + 60, h: b.h + 60 };
  }
  const { canvas, ctx, s } = makeCanvas(area.w, area.h, scale);
  ctx.translate(-area.x, -area.y);
  ctx.fillStyle = page.color;
  ctx.fillRect(area.x, area.y, area.w, area.h);
  if (page.bg) ctx.drawImage(await pdf.renderPage(page.bg.blob, page.bg.n, s), 0, 0, page.w, page.h);
  else drawTemplate(ctx, page, area);
  for (const item of items) drawItem(ctx, item);
  return { canvas, w: area.w, h: area.h };
}

export async function buildPdf(docId) {
  const out = await PDFDocument.create();
  const sources = new Map();
  for (const page of pagesOf(docId)) {
    if (page.bg) {
      if (!sources.has(page.bg.blob)) {
        const data = await (await getBlob(page.bg.blob)).arrayBuffer();
        sources.set(page.bg.blob, await PDFDocument.load(data).catch(() => null));
      }
      const source = sources.get(page.bg.blob);
      const original = source?.getPage(page.bg.n - 1);
      if (original && original.getRotation().angle % 360 === 0) {
        const [copy] = await out.copyPages(source, [page.bg.n - 1]);
        out.addPage(copy);
        const items = printable(page.id);
        if (items.length) {
          await preload(items);
          const { canvas, ctx } = makeCanvas(page.w, page.h, 2.5);
          for (const item of items) drawItem(ctx, item);
          copy.drawImage(await out.embedPng(await bytes(canvas)), copy.getCropBox());
        }
        continue;
      }
    }
    const { canvas, w, h } = await pageCanvas(page);
    out.addPage([w, h]).drawImage(await out.embedPng(await bytes(canvas)), { x: 0, y: 0, width: w, height: h });
  }
  return out.save();
}

async function buildTextPdf(doc) {
  const out = await PDFDocument.create();
  const measure = makeCanvas(1, 1, 1).ctx;
  measure.font = `12px ${FONT}`;
  const lines = wrapText(measure, doc.text, A4.w - 100);
  const perPage = Math.floor((A4.h - 100) / 18);
  for (let i = 0; i < Math.max(1, lines.length); i += perPage) {
    const { canvas, ctx } = makeCanvas(A4.w, A4.h, 2.5);
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, A4.w, A4.h);
    ctx.fillStyle = '#111';
    ctx.font = `12px ${FONT}`;
    ctx.textBaseline = 'top';
    lines.slice(i, i + perPage).forEach((line, k) => ctx.fillText(line, 50, 50 + k * 18));
    out.addPage([A4.w, A4.h]).drawImage(await out.embedPng(await bytes(canvas)), { x: 0, y: 0, width: A4.w, height: A4.h });
  }
  return out.save();
}

export async function pdfFile(docId) {
  const doc = store.get(docId);
  const data = doc.type === 'text' ? await buildTextPdf(doc) : await buildPdf(docId);
  return new File([data], `${doc.title.replace(/[\\/:*?"<>|]/g, '_')}.pdf`, { type: 'application/pdf' });
}

export async function exportDoc(docId) {
  const file = await pdfFile(docId);
  download(file, file.name);
}

export async function exportImage(page, name) {
  const { canvas } = await pageCanvas(page);
  canvas.toBlob((blob) => download(blob, `${name}.png`), 'image/png');
}
