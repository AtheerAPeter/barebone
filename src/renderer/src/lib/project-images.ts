import { createContext, useEffect, useSyncExternalStore } from 'react'
import type { Project } from '../../../shared/types'
import { botColor } from './bots'
import { iconColor } from './icon-color'
import { colorValue } from './project-colors'

/** Each project's own icon, asked for once per launch, and replaced when the user chooses one. */
const images = new Map<string, string | null>()
/** The color each of those icons is mostly drawn in, for the ones that have one. */
const imageColors = new Map<string, string>()
const asked = new Set<string>()
const listeners = new Set<() => void>()

export function setProjectImage(projectId: string, image: string | null): void {
  images.set(projectId, image)
  imageColors.delete(projectId)
  for (const listener of listeners) listener()
  if (!image) return
  void iconColor(image).then((color) => {
    // Another icon was chosen while this one was read.
    if (!color || images.get(projectId) !== image) return
    imageColors.set(projectId, color)
    for (const listener of listeners) listener()
  })
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function useProjectImage(projectId: string | undefined): string | null {
  useEffect(() => {
    if (!projectId || asked.has(projectId)) return
    asked.add(projectId)
    window.api.projectIcon(projectId).then((image) => setProjectImage(projectId, image))
  }, [projectId])
  return useSyncExternalStore(subscribe, () => (projectId ? (images.get(projectId) ?? null) : null))
}

/**
 * The color a project's chats are drawn in: the one its icon shows, whether
 * the user chose it or it is in the project's own image. None for a black
 * and white icon.
 */
export function useProjectColor(project: Project | undefined): string | undefined {
  const image = useProjectImage(project?.bot ? undefined : project?.id)
  const imageColor = useSyncExternalStore(subscribe, () =>
    project ? imageColors.get(project.id) : undefined
  )
  if (!project) return undefined
  if (project.bot) return botColor(project)
  if (project.color) return colorValue(project.color)
  return !project.icon && image ? imageColor : undefined
}

/** The open chat's color (useProjectColor), for what in it is not drawn by the app's own styles. */
export const ChatColorContext = createContext<string | undefined>(undefined)
