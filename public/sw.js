/* COMPTOIR — service worker
 * - Hors ligne : les pages déjà ouvertes (caisse en tête) se rechargent sans réseau.
 *   Les ventes, elles, sont gardées dans IndexedDB par l'appli et envoyées au retour du réseau.
 * - Notifications : « Il manque… » et « liste de commande prête » (Web Push).
 * Les appels à Supabase ne passent jamais par le cache : seules les ressources de l'appli y vont.
 */
const VERSION = 'comptoir-v2';
const PAGES = `${VERSION}-pages`;
const ASSETS = `${VERSION}-assets`;
const SHELL = ['/caisse', '/connexion', '/'];

// Met en cache tous les fichiers /_next/static cités par une page (JS et CSS). Au tout premier passage,
// la caisse se charge AVANT que le service worker n'en prenne le contrôle : ses fichiers ne passent pas
// par lui. Les garder ici évite de dépendre du cache HTTP du navigateur, que Safari vide facilement.
async function cacheAssetsOf(html) {
  const urls = [...new Set(html.match(/\/_next\/static\/[^"'\s\\)<>]+/g) || [])];
  const cache = await caches.open(ASSETS);
  await Promise.all(urls.map(async (u) => {
    if (await cache.match(u)) return;
    try { const r = await fetch(u); if (r.ok) await cache.put(u, r); } catch { /* au mieux */ }
  }));
}

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(PAGES);
    // au mieux : une page qui échoue n'empêche pas l'installation
    await Promise.all(SHELL.map(async (u) => {
      try {
        const res = await fetch(new Request(u, { cache: 'reload' }));
        if (!res.ok) return;
        await cache.put(u, res.clone());
        await cacheAssetsOf(await res.text());
      } catch { /* au mieux */ }
    }));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter((k) => k.startsWith('comptoir-') && !k.startsWith(VERSION)).map((k) => caches.delete(k)));
    if (self.registration.navigationPreload) await self.registration.navigationPreload.enable().catch(() => {});
    await self.clients.claim();
  })());
});

const isAsset = (url) => url.pathname.startsWith('/_next/static/') || /\.(?:woff2?|png|svg|ico|webp|jpg)$/.test(url.pathname);

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;           // Supabase, Resend… : jamais en cache
  if (url.pathname.startsWith('/api/')) return;

  if (req.mode === 'navigate') {
    // réseau d'abord (données fraîches), cache si hors ligne
    event.respondWith((async () => {
      const cache = await caches.open(PAGES);
      try {
        const preload = await event.preloadResponse;
        const res = preload || await fetch(req);
        if (res.ok) {
          const copy = res.clone();
          event.waitUntil(cache.put(url.pathname, copy.clone()).then(() => copy.text()).then(cacheAssetsOf).catch(() => {}));
        }
        return res;
      } catch {
        return (await cache.match(url.pathname))
          || (url.pathname.startsWith('/caisse') ? await cache.match('/caisse') : null)
          || (await cache.match('/'))
          || new Response('<!doctype html><meta charset="utf-8"><title>Hors ligne</title><body style="font-family:sans-serif;background:#0C1B33;color:#F3F5F9;padding:2rem"><h1>Pas de réseau</h1><p>Cette page n\'a pas encore été ouverte sur cet appareil. Reconnectez-vous puis réessayez.</p>',
            { headers: { 'content-type': 'text/html; charset=utf-8' } });
      }
    })());
    return;
  }

  if (isAsset(url)) {
    // fichiers versionnés : cache d'abord
    event.respondWith((async () => {
      const cache = await caches.open(ASSETS);
      const hit = await cache.match(req);
      if (hit) return hit;
      const res = await fetch(req);
      if (res.ok) cache.put(req, res.clone());
      return res;
    })());
    return;
  }

  // reste (RSC, manifeste…) : réseau, puis cache en secours
  event.respondWith((async () => {
    const cache = await caches.open(ASSETS);
    try {
      const res = await fetch(req);
      if (res.ok && res.type === 'basic') cache.put(req, res.clone());
      return res;
    } catch {
      const hit = await cache.match(req);
      if (hit) return hit;
      throw new Error('hors ligne');
    }
  })());
});

// ---------------------------------------------------------------- notifications
self.addEventListener('push', (event) => {
  let data = {};
  try { data = event.data ? event.data.json() : {}; } catch { data = { body: event.data && event.data.text() }; }
  const title = data.title || 'COMPTOIR';
  event.waitUntil(self.registration.showNotification(title, {
    body: data.body || '',
    tag: data.tag,
    renotify: !!data.tag,
    icon: '/icons/icon-192.png',
    badge: '/icons/badge-96.png',
    data: { url: data.url || '/gestion' },
    vibrate: [80, 40, 80],
  }));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const target = new URL(event.notification.data?.url || '/gestion', self.location.origin).href;
  event.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const w of wins) {
      if (new URL(w.url).origin === self.location.origin && 'focus' in w) {
        await w.focus();
        if ('navigate' in w) await w.navigate(target).catch(() => {});
        return;
      }
    }
    await self.clients.openWindow(target);
  })());
});
