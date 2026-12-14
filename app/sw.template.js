// Service worker generated at build time (see vite.config.ts).
const VERSION = __VERSION__;
const PRECACHE = __PRECACHE__;
const SHELL_CACHE = `altitude-shell-${VERSION}`;
const DATA_CACHE = 'altitude-edition-v1';
const THUMBS_CACHE = 'altitude-thumbs-v1';
const THUMBS_MAX = 300;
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
          .filter(
            (k) => k.startsWith('altitude-') && k !== SHELL_CACHE && k !== DATA_CACHE && k !== THUMBS_CACHE,
          )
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
    const cached = await cache.match(request.url.split('?')[0], { ignoreVary: true });
    if (cached) return cached;
    throw new Error('offline and not cached');
  }
}

// Navigation: network first (with a short timeout) so an online user always gets the
// index.html that matches the assets on the server; the precached copy when offline.
async function navigation(request) {
  const cache = await caches.open(SHELL_CACHE);
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3500);
    const response = await fetch(request, { signal: controller.signal });
    clearTimeout(timer);
    if (response.ok) return response;
    throw new Error(`HTTP ${response.status}`);
  } catch {
    const cached =
      (await cache.match('./', { ignoreVary: true })) ??
      (await caches.match(request, { ignoreSearch: true, ignoreVary: true }));
    if (cached) return cached;
    throw new Error('offline and not cached');
  }
}

// Hashed assets, icons and fonts: any cache first (old versions included), then network.
// ignoreVary: the server may send `Vary: Origin`, and module scripts carry an Origin header.
async function shellFirst(request) {
  const cached = await caches.match(request, { ignoreVary: true });
  if (cached) return cached;
  return fetch(request);
}

// YouTube thumbnails: cache first so the edition keeps its pictures offline; at most THUMBS_MAX kept.
async function thumbnail(request) {
  const cache = await caches.open(THUMBS_CACHE);
  const cached = await cache.match(request, { ignoreVary: true });
  if (cached) return cached;
  const response = await fetch(request);
  if (response.ok || response.type === 'opaque') {
    await cache.put(request, response.clone());
    const keys = await cache.keys();
    for (const old of keys.slice(0, Math.max(0, keys.length - THUMBS_MAX))) await cache.delete(old);
  }
  return response;
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.hostname === 'i.ytimg.com') {
    event.respondWith(thumbnail(request));
    return;
  }
  if (url.origin !== self.location.origin) return;
  if (isDataRequest(url)) {
    event.respondWith(networkFirst(request));
    return;
  }
  if (request.mode === 'navigate') {
    event.respondWith(navigation(request));
    return;
  }
  event.respondWith(shellFirst(request));
});
