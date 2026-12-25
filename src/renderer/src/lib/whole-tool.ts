import { useEffect, useRef, useState } from 'react'
import type { ToolItem } from '../../../shared/tool-output'

/**
 * A call as its opened row shows it. Through the remote link a long one comes
 * shortened (shared/chat-page.ts): once it is opened the whole call is asked
 * for, and again as it changes while it runs. Until then, and if that fails,
 * the row shows what it has.
 */
export function useWholeTool(chatId: string, tool: ToolItem, open: boolean): ToolItem {
  const [whole, setWhole] = useState<{ of: ToolItem; tool: ToolItem }>()
  const asking = useRef(false)
  useEffect(() => {
    // One request at a time: a running call can change faster than answers come.
    if (!open || !tool.cut || asking.current || whole?.of === tool) return
    asking.current = true
    window.api.getTool(chatId, tool.id).then(
      (answer) => {
        asking.current = false
        setWhole({ of: tool, tool: answer ?? tool })
      },
      () => {
        asking.current = false
      }
    )
  }, [chatId, tool, open, whole])
  return tool.cut && whole ? whole.tool : tool
}
