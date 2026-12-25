/**
 * What the remote link keeps on this device, and dropping it: the app's page
 * (public/sw.js), the chats (kept.ts) and messages not sent yet (lib/outbox.ts).
 * On its own, as the pairing page drops it too and loads nothing of the app.
 */

/** The cache of the service worker, which has the name written out. */
export const APP_CACHE = 'barebone-app'
export const DATABASE = 'barebone'
export const UNSENT_KEY = 'barebone.unsent'

/** This device is signed out: nothing of the user's stays on it. */
export async function forget(): Promise<void> {
  localStorage.removeItem(UNSENT_KEY)
  // An open connection to it closes when asked to (kept.ts), and then it goes.
  const database = new Promise<void>((resolve) => {
    const request = indexedDB.deleteDatabase(DATABASE)
    request.onsuccess = request.onerror = () => resolve()
  })
  await Promise.allSettled([database, caches.delete(APP_CACHE)])
}

/** Sign out here: forget everything, then the pairing page. */
export async function leave(): Promise<void> {
  await forget()
  location.replace('/pair')
}
