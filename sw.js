const CACHE_NAME = 'mojuan-reader-v19';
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
    caches.open(CACHE_NAME).then((cache) =>
      Promise.all(
        ASSETS.map((url) =>
          fetch(url, { cache: 'no-cache' }).then((res) => {
            if (!res.ok) throw new Error(`Failed to precache: ${url}`);
            return cache.put(url, res);
          })
        )
      )
    )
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
  const reqUrl = new URL(event.request.url);
  const isSameOrigin = reqUrl.origin === self.location.origin;
  // 同源静态资源使用 cache: 'no-cache' 发起条件协商请求，绕过 GitHub Pages 10 分钟强缓存，离线时回退本地缓存
  const networkFetch = isSameOrigin
    ? fetch(event.request.url, { cache: 'no-cache' })
    : fetch(event.request);

  event.respondWith(
    networkFetch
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
