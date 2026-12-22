import { workOf, type ToolItem, type Work } from '../lib/tool-scenes'
import {
  BookIcon,
  ChatIcon,
  ClockIcon,
  GlobeIcon,
  PencilIcon,
  PhoneIcon,
  SearchIcon,
  SettingsIcon,
  SpeakerIcon,
  WrenchIcon
} from './icons'

const WORK_ICONS: Record<Work, (p: React.SVGProps<SVGSVGElement>) => React.JSX.Element> = {
  web: GlobeIcon,
  write: PencilIcon,
  read: BookIcon,
  task: SettingsIcon,
  search: SearchIcon,
  timer: ClockIcon,
  message: ChatIcon,
  voice: SpeakerIcon,
  phone: PhoneIcon,
  other: WrenchIcon
}

/** A kind of work as a small round mark in its own color. */
export function WorkMark({ work }: { work: Work }): React.JSX.Element {
  const Icon = WORK_ICONS[work]
  return (
    <span className={`work-mark work-${work}`}>
      <Icon width={13} height={13} />
    </span>
  )
}

/** The mark of one call. */
export function CallIcon({ tool }: { tool: ToolItem }): React.JSX.Element {
  return <WorkMark work={workOf(tool)} />
}
