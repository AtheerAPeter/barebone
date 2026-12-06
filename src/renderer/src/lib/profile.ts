import { createContext, useContext } from 'react'

/**
 * The profile this window shows, and picking another (App.tsx). Each window
 * picks its own: the Mac's, and each phone or browser on the remote link.
 */
export const ProfileContext = createContext<{ id: string; pick: (profileId: string) => void }>({
  id: '',
  pick: () => undefined
})

export function useProfile(): { id: string; pick: (profileId: string) => void } {
  return useContext(ProfileContext)
}
