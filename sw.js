/* RES-Q AI Hub Mobile · 서비스워커 (앱 코드 캐시 전용 — 프로젝트 자료는 IndexedDB에 분리, Cache API에 저장하지 않음) */
const CACHE_PREFIX = 'resq-app-';
const CACHE_NAME = 'resq-app-v1.1.0';
const APP_SHELL = [
  './',
  './index.html',
  './css/app.css',
  './manifest.webmanifest',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/apple-touch-icon-180.png',
  './js/app.js',
  './js/core.js',
  './js/sha256.js',
  './js/zip.js',
  './js/db.js',
  './js/sync.js',
  './js/conv.js',
  './js/prompt.js',
  './js/files.js',
  './js/backup.js',
  './js/projects.js',
  './js/state.js',
  './js/ui.js',
  './js/theme.js',
  './js/screens-home.js',
  './js/screens-overview.js',
  './js/screens-request.js',
  './js/work.js',
  './js/screens-conv.js',
  './js/screens-files.js',
  './js/screens-more.js'
];

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE_NAME);
    await cache.addAll(APP_SHELL.map(u => new Request(u, { cache: 'reload' })));
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter(k => k.startsWith(CACHE_PREFIX) && k !== CACHE_NAME).map(k => caches.delete(k)));
    await self.clients.claim();
  })());
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') self.skipWaiting();
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return; // 외부 요청은 다루지 않음(앱은 외부 요청 0건)

  event.respondWith((async () => {
    const cache = await caches.open(CACHE_NAME);
    if (req.mode === 'navigate') {
      const cached = await cache.match('./index.html');
      if (cached) return cached;
      try { return await fetch(req); } catch (e) { return new Response('오프라인 상태입니다.', { status: 503, headers: { 'Content-Type': 'text/plain; charset=utf-8' } }); }
    }
    const cached = await cache.match(req, { ignoreSearch: false });
    if (cached) return cached;
    // 같은 출처의 앱 정적 파일은 캐시에 없으면 네트워크 → 성공 시 캐시에 추가하지 않음(앱 셸은 install 단계에서만 관리)
    try {
      const res = await fetch(req);
      return res;
    } catch (e) {
      return new Response('', { status: 504 });
    }
  })());
});
