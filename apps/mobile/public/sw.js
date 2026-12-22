const CACHE_NAME = 'finanzas-jm-v6'
// Archivos de cada versión publicada: se conservan los últimos, los viejos se borran
const STATIC_CACHE = 'finanzas-jm-static-v1'
const MAX_STATIC = 200

async function guardarEstatico(request, response) {
  const cache = await caches.open(STATIC_CACHE)
  await cache.put(request, response)
  const claves = await cache.keys()
  await Promise.all(claves.slice(0, Math.max(claves.length - MAX_STATIC, 0)).map((k) => cache.delete(k)))
}

// Assets to cache on install (app shell)
const PRECACHE_URLS = [
  '/dashboard',
  '/plan',
  '/analisis',
  '/ajustes',
  '/patrimonio',
  '/icon-192.png',
  '/icon-512.png',
]

// ── Install: pre-cache app shell ───────────────────────────────────────────────
self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(PRECACHE_URLS))
  )
  self.skipWaiting()
})

// ── Activate: delete old caches ────────────────────────────────────────────────
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys
          .filter((key) => key !== CACHE_NAME && key !== STATIC_CACHE)
          .map((key) => caches.delete(key))
      )
    )
  )
  self.clients.claim()
})

// ── Fetch: network-first for pages, cache-first for static assets ───────
self.addEventListener('fetch', (event) => {
  const { request } = event
  const url = new URL(request.url)

  // Skip non-GET and cross-origin requests (Supabase, etc.)
  if (request.method !== 'GET') return
  if (url.origin !== self.location.origin) return

  // Navigation requests: network-first, fall back to the cached page.
  // '/' solo redirige: servirla en lugar de otra página hace que la app se
  // recargue sin fin, por eso cada ruta se guarda y se devuelve la suya.
  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response.ok && !response.redirected) {
            const clone = response.clone()
            caches.open(CACHE_NAME).then((cache) => cache.put(url.pathname, clone))
          }
          return response
        })
        .catch(async () =>
          (await caches.match(url.pathname)) ?? Response.redirect('/dashboard')
        )
    )
    return
  }

  // Static assets (_next/static, public): cache-first
  if (
    url.pathname.startsWith('/_next/static/') ||
    url.pathname.startsWith('/_next/image') ||
    url.pathname.match(/\.(png|svg|ico|woff2?|css|js)$/)
  ) {
    event.respondWith(
      caches.match(request).then(
        (cached) =>
          cached ||
          fetch(request).then((response) => {
            if (response.ok) event.waitUntil(guardarEstatico(request, response.clone()))
            return response
          })
      ).catch(() => fetch(request))
    )
    return
  }
})

// ── Push notifications ─────────────────────────────────────────────────────────
self.addEventListener('push', (event) => {
  let data = {}
  try { data = event.data ? event.data.json() : {} } catch { /* payload no-JSON */ }
  const title = data.title || 'Finanzas J&M'
  event.waitUntil(
    self.registration.showNotification(title, {
      body: data.body || '',
      icon: '/icon-192.png',
      badge: '/icon-192.png',
      data: { url: data.url || '/dashboard' },
      tag: data.tag || 'finanzas-jm',
    })
  )
})

self.addEventListener('notificationclick', (event) => {
  event.notification.close()
  const url = (event.notification.data && event.notification.data.url) || '/dashboard'
  event.waitUntil(
    clients.matchAll({ type: 'window', includeUncontrolled: true }).then((wins) => {
      for (const win of wins) {
        if ('focus' in win) { win.navigate(url); return win.focus() }
      }
      return clients.openWindow(url)
    })
  )
})
