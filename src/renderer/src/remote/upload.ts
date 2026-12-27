import type { Attachment } from '../../../shared/types'

/** Waits before trying again after the connection dropped, as a phone's does when it changes networks. */
const RETRY_MS = [1000, 3000]

/**
 * Send a file to the Mac, where agents can read it; its attachment, with the
 * path there. Rejects with the signal's AbortError when that stops it.
 */
export async function uploadFile(
  file: File,
  signal?: AbortSignal
): Promise<Attachment & { path: string }> {
  const response = await post(file, signal)
  // A tunnel that cannot reach the Mac answers with a page of its own, not JSON.
  const result = (await response.json().catch(() => ({}))) as {
    path?: string
    name?: string
    error?: string
  }
  if (!response.ok || !result.path)
    throw new Error(result.error ?? `${file.name || 'The file'} could not be sent. Try again.`)
  return { name: result.name ?? file.name, path: result.path, mimeType: file.type || undefined }
}

/** An upload cut off keeps nothing on the Mac that is used, so it is sent again whole. */
async function post(file: File, signal?: AbortSignal): Promise<Response> {
  for (const wait of [...RETRY_MS, undefined]) {
    try {
      return await fetch(`/api/upload?name=${encodeURIComponent(file.name || 'file')}`, {
        method: 'POST',
        body: file,
        credentials: 'same-origin',
        signal
      })
    } catch {
      signal?.throwIfAborted()
      if (wait === undefined) break
      await new Promise((resolve) => setTimeout(resolve, wait))
      signal?.throwIfAborted()
    }
  }
  throw new Error(
    `${file.name || 'The file'} could not be sent: the connection dropped. Try again.`
  )
}
