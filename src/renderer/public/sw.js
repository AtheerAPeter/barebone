/**
 * Keeps the app's page and its files on the device, so the remote link's app
 * opens at once, also while the computer cannot be reached. The page is served
 * as kept: once its socket is open it learns whether the server has a newer
 * one, and then drops what is kept here and loads again (src/remote/build.ts).
 * Chats are not kept here but by the page itself (src/remote/kept.ts).
 */

const CACHE = 'barebone-app'

/** The app's own page: not the pairing page, nor a tunnel's notice. */
const isApp = (response) => response.ok && response.headers.get('X-Barebone') === 'app'

/** Keep the page, once the files it starts with are kept: it never opens without them. */
async function keep(response) {
  const html = await response.clone().text()
  const files = [...html.matchAll(/(?:src|href)="\.?(\/assets\/[^"]+)"/g)].map((match) => match[1])
  const cache = await caches.open(CACHE)
  await cache.addAll(files)
  await cache.put('/', response)
}

async function page(event) {
  const kept = await caches.match('/', { cacheName: CACHE })
  if (kept) return kept
  const response = await fetch(event.request)
  if (isApp(response)) event.waitUntil(keep(response.clone()))
  return response
}

/** A built file: its name changes with its contents, so one kept is always good. */
async function asset(event) {
  const kept = await caches.match(event.request, { cacheName: CACHE })
  if (kept) return kept
  const response = await fetch(event.request)
  if (response.ok) {
    const copy = response.clone()
    event.waitUntil(caches.open(CACHE).then((cache) => cache.put(event.request, copy)))
  }
  return response
}

self.addEventListener('install', (event) => {
  self.skipWaiting()
  // The page that installs this was loaded without it. Failing here only means it is kept later.
  event.waitUntil(
    fetch('/')
      .then((response) => (isApp(response) ? keep(response) : undefined))
      .catch(() => undefined)
  )
})

self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()))

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url)
  if (event.request.method !== 'GET' || url.origin !== self.location.origin) return
  if (event.request.mode === 'navigate' && url.pathname === '/') event.respondWith(page(event))
  else if (url.pathname.startsWith('/assets/')) event.respondWith(asset(event))
})
