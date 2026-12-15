import { startPairing } from './link'

document.querySelector('h1')!.textContent = location.hostname
document.title = location.hostname + ' – Domain parked'

// The server cannot see the code after #. Only open the form for a pairing
// link or a Home Screen app, which has no address bar to open one in.
function openLink(): void {
  const installed = matchMedia('(display-mode: standalone)').matches
  if (!installed && !(location.pathname === '/pair' && /^#[\w-]{43}$/.test(location.hash))) return
  window.removeEventListener('hashchange', openLink)
  document.title = 'Pair a device'
  document.body.innerHTML = '<main class="pair"><h1>Pair a device</h1></main>'
  startPairing()
}

window.addEventListener('hashchange', openLink)
openLink()
