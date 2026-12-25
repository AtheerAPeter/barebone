import { APP_CACHE } from './forget'

/**
 * The app's page is kept on the device (public/sw.js), so after an update of
 * Barebone the old one opens first. The server names its build as the socket
 * opens; a page of another build drops what is kept and loads the new one.
 */

/** The build last loaded anew for: one that comes back old all the same is not tried forever. */
const TRIED_KEY = 'barebone.build'
/** After a field is left, its draft has this long to be saved (Composer). */
const DRAFT_MS = 1500

const ownBuild = document.querySelector<HTMLMetaElement>('meta[name="build"]')?.content

let waiting = false

export function checkBuild(build: string): void {
  if (!ownBuild || build === ownBuild || waiting) return
  if (sessionStorage.getItem(TRIED_KEY) === build) return
  waiting = true
  const load = (): void => {
    sessionStorage.setItem(TRIED_KEY, build)
    void loadAnew()
  }
  if (!typing()) return load()
  // Not under the user's fingers: once they are done typing.
  const left = (): void => {
    setTimeout(() => {
      if (typing()) return
      document.removeEventListener('focusout', left)
      load()
    }, DRAFT_MS)
  }
  document.addEventListener('focusout', left)
}

function typing(): boolean {
  const field = document.activeElement
  return field instanceof HTMLTextAreaElement || field instanceof HTMLInputElement
}

/** Load the page from the server, not the kept one. */
export async function loadAnew(): Promise<void> {
  await caches.delete(APP_CACHE).catch(() => undefined)
  location.reload()
}
