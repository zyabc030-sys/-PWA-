const CACHE_NAME = 'mojuan-reader-v20';
const NETWORK_TIMEOUT_MS = 2500;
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
  if (reqUrl.origin !== self.location.origin) return;

  const isNavigate = event.request.mode === 'navigate';

  event.respondWith(
    (async () => {
      const cache = await caches.open(CACHE_NAME);
      const cached = await cache.match(event.request);

      const networkPromise = fetch(event.request.url, { cache: 'no-cache' })
        .then((response) => {
          if (response && response.ok) {
            cache.put(event.request, response.clone()).catch(() => {});
          }
          return response;
        })
        .catch(() => null);

      // 若本地已有缓存，网络请求最多等 2.5 秒；超时立即返回缓存，避免弱网/离线卡死在“加载中...”
      if (cached) {
        const timeoutPromise = new Promise((resolve) =>
          setTimeout(() => resolve(null), NETWORK_TIMEOUT_MS)
        );
        const fastNetwork = await Promise.race([networkPromise, timeoutPromise]);
        if (fastNetwork && fastNetwork.ok) {
          return fastNetwork;
        }
        return cached;
      }

      const netRes = await networkPromise;
      if (netRes) return netRes;
      if (isNavigate) {
        const fallbackHtml = await cache.match('./index.html');
        if (fallbackHtml) return fallbackHtml;
      }
      return Response.error();
    })()
  );
});
