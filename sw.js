const CACHE = 'gachon-note-v16';
const SHELL = [
  './', 'index.html', 'styles.css', 'config.js', 'manifest.webmanifest',
  ...['app', 'auth', 'audio', 'drive', 'editor', 'export', 'geometry', 'library', 'model', 'pdf', 'pdftext', 'render', 'status', 'store', 'sync', 'tabs', 'textdoc', 'util'].map((n) => `js/${n}.js`),
  ...['pen', 'hl', 'eraser', 'shape', 'text', 'undo', 'redo', 'photo', 'record', 'recordings', 'share', 'archive', 'favorite', 'new', 'add', 'expand', 'collapse', 'back', 'import', 'trash', 'folder', 'folder-docs', 'sort', 'recent', 'more', 'play-box', 'pause-box', 'rename', 'play', 'pause', 'record-stop', 'page-add', 'page-delete', 'settings'].map((n) => `icons/ui/${n}.png`),
  'icons/logo.png', 'icons/icon-192.png', 'icons/apple-touch.png',
  'vendor/pdf.min.mjs', 'vendor/pdf.worker.min.mjs', 'vendor/pdf-lib.esm.min.js'
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET' || new URL(e.request.url).origin !== location.origin) return;
  e.respondWith(
    fetch(e.request, { cache: 'no-cache' }).then((res) => {
      if (res.ok) {
        const copy = res.clone();
        caches.open(CACHE).then((c) => c.put(e.request, copy));
      }
      return res;
    }).catch(() => caches.match(e.request, { ignoreSearch: true }))
  );
});
