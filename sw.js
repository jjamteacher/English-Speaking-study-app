// Lightweight PWA Service Worker for English Speaking Studio
// Uses Network-First for same-origin app files so GitHub Pages updates always appear immediately,
// while enabling native Chrome/Edge/Android PWA installation & offline shell fallback.

const CACHE_NAME = 'esp-app-shell-v1';
const CORE_ASSETS = [
  './',
  './index.html',
  './lesson.html',
  './manifest.webmanifest',
  './assets/styles.css',
  './assets/icons/icon-192.png',
  './assets/icons/icon-512.png'
];

self.addEventListener('install', (event) => {
  self.skipWaiting();
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(CORE_ASSETS)).catch(() => {})
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((k) => k.startsWith('esp-app-shell-') && k !== CACHE_NAME)
            .map((k) => caches.delete(k))
        )
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  // Never intercept cross-origin APIs (Supabase, Gemini, CDNs)
  if (url.origin !== self.location.origin) return;

  // Network-first so fresh deployments on GitHub Pages always load right away
  event.respondWith(
    fetch(req)
      .then((res) => {
        if (res && res.status === 200 && res.type === 'basic') {
          const clone = res.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(req, clone)).catch(() => {});
        }
        return res;
      })
      .catch(() => caches.match(req))
  );
});
