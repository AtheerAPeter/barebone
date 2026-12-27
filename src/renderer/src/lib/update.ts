import { useEffect, useState } from 'react'
import { errorMessage } from './errors'

/**
 * Installing the newer release, for the sidebar's update button and Settings.
 * The installer quits the app and opens the new one, so `install` settles only
 * when that fails.
 */
export function useUpdateInstall(): {
  installing: boolean
  error?: string
  install: () => Promise<void>
} {
  const [installing, setInstalling] = useState(false)
  const [error, setError] = useState<string>()

  async function install(): Promise<void> {
    setInstalling(true)
    setError(undefined)
    try {
      await window.api.update.install()
    } catch (e) {
      setError(errorMessage(e))
    } finally {
      setInstalling(false)
    }
  }

  return { installing, error, install }
}

/** The newer release there is to install, found by the app's own checks or by `check`. */
export interface NewerRelease {
  /** Its version; null once a check finds none; undefined before any. */
  version: string | null | undefined
  check: () => Promise<void>
}

export function useNewerRelease(): NewerRelease {
  const [version, setVersion] = useState<string | null>()

  useEffect(() => {
    // The app checks on its own every few hours; a release it found shows at once.
    window.api.update.available().then((found) => found && setVersion(found))
    return window.api.update.onAvailable(setVersion)
  }, [])

  return { version, check: async () => setVersion(await window.api.update.check()) }
}
