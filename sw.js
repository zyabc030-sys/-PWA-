const CACHE_NAME = 'mojuan-reader-v18';
const ASSETS = [
  './',
  './index.html',
  './manifest.json',
  './assets/icon.svg',
  './assets/icon-192.png',
  './assets/icon-512.png',
  './assets/icon-maskable-512.png',
  './src/styles.css',
  './src/themes.css',
  './src/app.js',
  './src/state.js',
  './src/paginator.js',
  './src/annotations.js',
  './src/backup.js',
  './src/readingStats.js',
  './src/tocDrawer.js',
  './src/bookshelf.js',
  './src/aiPanel.js',
  './src/aiClient.js',
  './src/chapterParser.js',
  './src/parserWorker.js',
  './src/searchWorker.js',
  './src/storage.js',
  './src/sampleNovel.js'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(ASSETS))
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    )
  );
  self.clients.claim();
});

self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;
  // 网络优先：保证本地预览和版本迭代时每次刷新都能拿到最新代码，离线时回退缓存
  event.respondWith(
    fetch(event.request)
      .then((response) => {
        if (response && response.ok) {
          const clone = response.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(event.request, clone));
        }
        return response;
      })
      .catch(() =>
        caches.match(event.request).then((cached) => cached || caches.match('./index.html'))
      )
  );
});
