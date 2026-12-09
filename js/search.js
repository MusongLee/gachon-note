import { pageText } from './pdftext.js';

function flatten(chars) {
  let text = '';
  const map = [];
  chars.forEach((c, i) => {
    if (i && c.line !== chars[i - 1].line && !/\s/.test(chars[i - 1].ch)) {
      text += ' ';
      map.push(i);
    }
    const low = c.ch.toLowerCase();
    for (let k = 0; k < low.length; k++) map.push(i);
    text += low;
  });
  return { text, map };
}

const join = (chars, from, to) => chars.slice(from, to).map((c, i, all) => (i && c.line !== all[i - 1].line && !/\s/.test(all[i - 1].ch) ? ' ' : '') + c.ch).join('');
const tidy = (text) => text.replace(/\s+/g, ' ');

function snippet(chars, [from, to]) {
  const start = Math.max(0, from - 16);
  const end = Math.min(chars.length, to + 40);
  const before = tidy(join(chars, start, from + 1).slice(0, -chars[from].ch.length)).trimStart();
  const after = tidy(join(chars, to - 1, end).slice(chars[to - 1].ch.length)).trimEnd();
  return [(start ? '\u2026' : '') + before, tidy(join(chars, from, to)), after + (end < chars.length ? '\u2026' : '')];
}

export async function search(pages, query, onResult, stale) {
  const needle = query.normalize('NFC').toLowerCase();
  for (const [at, page] of pages.entries()) {
    if (!page.bg) continue;
    const chars = await pageText(page.bg.blob, page.bg.n).catch(() => null);
    if (stale()) return;
    if (!chars) continue;
    const { text, map } = flatten(chars);
    const ranges = [];
    for (let i = text.indexOf(needle); i >= 0; i = text.indexOf(needle, i + needle.length)) {
      ranges.push([map[i], map[i + needle.length - 1] + 1]);
    }
    if (ranges.length) onResult({ page: page.id, number: at + 1, chars, ranges, snippets: ranges.map((range) => snippet(chars, range)) });
  }
}
