// Service worker: caches the app shell only, so the workspace and the patient page open quickly and
// can be installed. Network first (a redeploy is never served stale); the cache is only a fallback.
// Never cached: /api (patient data, voice), /print and /p/<visit> pages' data. No offline promises.
const CACHE = 'sanvaad-shell-v2';
const SHELL = ['/', '/patient.html', '/css/app.css', '/css/theme.css', '/css/patient.css', '/manifest.webmanifest', '/icons/icon-any-192.png', '/icons/icon-any-512.png'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api') || url.pathname.startsWith('/print')) return; // always live
  const isShell = SHELL.includes(url.pathname) || url.pathname.startsWith('/js/') || url.pathname.startsWith('/css/') || url.pathname.startsWith('/icons/');
  const isPatientPage = /^\/p\/[\w-]+$/.test(url.pathname);
  if (!isShell && !isPatientPage) return;
  e.respondWith(
    fetch(e.request)
      .then((res) => {
        if (res.ok && isShell) {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put(e.request, copy));
        }
        return res;
      })
      .catch(async () => (await caches.match(e.request)) || (isPatientPage ? caches.match('/patient.html') : caches.match('/'))),
  );
});
