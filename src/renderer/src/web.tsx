import './styles.css'
import './remote/remote.css'

import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { ErrorBoundary } from './components/ErrorBoundary'
import { ConnectionBar } from './remote/ConnectionBar'
import { loadAnew } from './remote/build'
import { keepFromNowOn, restore } from './remote/kept'
import { remoteApi } from './remote/socket'
import { applyPageTheme } from './remote/theme'
import { followViewport } from './remote/viewport'
import { followLook } from './lib/look'
import { readPref } from './lib/prefs'

/**
 * The app's UI in a browser, through the remote link (main/remote): the same
 * App, with the window's API over a WebSocket to the Mac. Served only to a
 * signed-in browser; the sign-in page is login.html.
 */
// What was kept from last time shows while the socket opens.
const kept = await restore(readPref<string | undefined>('selectedChat', undefined))
const remote = remoteApi(kept)
window.api = remote.api

// A pairing link opened in a browser already paired lands here with its code after the #:
// unused, it goes from the address bar and the history.
if (location.hash) history.replaceState(null, '', location.pathname)

// The page's height is what the phone shows, keyboard and all.
followViewport()

// The theme this browser was set to; stylesheets still loading get it once they have.
applyPageTheme()
window.addEventListener('load', applyPageTheme)
// The user's look.css, as the Mac's window draws it; each new copy gets the theme too.
followLook(applyPageTheme)

// After window.api is set: the app reads it as it loads.
try {
  const { default: App } = await import('./App')
  // The app's own stylesheets come with it.
  applyPageTheme()
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <ErrorBoundary>
        <ConnectionBar onConnection={remote.onConnection} />
        <App />
      </ErrorBoundary>
    </StrictMode>
  )
} catch (error) {
  // The page is a kept one, and the server has only the files of a newer build.
  console.error('The app could not be loaded:', error)
  await reachable()
  await loadAnew()
}

/** Resolves once the server answers: only then can the page be loaded anew. */
async function reachable(): Promise<void> {
  while (!(await fetch('/api/session').catch(() => undefined))) {
    await new Promise((resolve) => setTimeout(resolve, 3000))
  }
}

void keepFromNowOn()
// The app itself is kept too (public/sw.js), so it opens without waiting for the server.
void navigator.serviceWorker?.register('/sw.js').catch(console.error)
