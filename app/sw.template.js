// Service worker generated at build time (see vite.config.ts).
const VERSION = __VERSION__;
const PRECACHE = __PRECACHE__;
const SHELL_CACHE = `altitude-shell-${VERSION}`;
const DATA_CACHE = 'altitude-edition-v1';
const DATA_FILES = ['data/latest.json', 'data/library.json', 'data/status.json'];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(SHELL_CACHE).then((cache) => cache.addAll(PRECACHE)));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(
        keys
          .filter((k) => k.startsWith('altitude-') && k !== SHELL_CACHE && k !== DATA_CACHE)
          .map((k) => caches.delete(k)),
      );
      await self.clients.claim();
    })(),
  );
});

self.addEventListener('message', (event) => {
  if (event.data === 'SKIP_WAITING') self.skipWaiting();
});

function isDataRequest(url) {
  return DATA_FILES.some((f) => url.pathname.endsWith(`/${f}`));
}

// Network first, then cache: the edition is always fresh when online, readable offline.
async function networkFirst(request) {
  const cache = await caches.open(DATA_CACHE);
  try {
    const response = await fetch(request, { cache: 'no-store' });
    if (response.ok) await cache.put(request.url.split('?')[0], response.clone());
    return response;
  } catch {
    const cached = await cache.match(request.url.split('?')[0]);
    if (cached) return cached;
    throw new Error('offline and not cached');
  }
}

async function shellFirst(request) {
  const cache = await caches.open(SHELL_CACHE);
  const cached = await cache.match(request, { ignoreSearch: request.mode === 'navigate' });
  if (cached) return cached;
  if (request.mode === 'navigate') {
    const index = await cache.match('./');
    if (index) return index;
  }
  return fetch(request);
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (isDataRequest(url)) {
    event.respondWith(networkFirst(request));
    return;
  }
  event.respondWith(shellFirst(request));
});
