import { BrowserWindow, Menu, type MenuItemConstructorOptions } from 'electron'
import { is } from '@electron-toolkit/utils'
import type { Theme } from '../shared/types'

/** Commands the renderer handles; menu items send these. */
export type MenuCommand =
  | 'new-chat'
  | 'open-project'
  | 'import-bot'
  | 'toggle-sidebar'
  | 'toggle-browser'
  | 'open-settings'
  | 'browser-address'
  | 'browser-find'
  | 'browser-find-next'
  | 'browser-find-previous'

/** What the Browser menu does to the page the browser shows (BuiltinBrowser). Each does nothing while none shows. */
export interface BrowserMenuActions {
  newTab: () => void
  /** Whether it closed a tab; ⌘W closes the window when it did not. */
  closeTab: () => boolean
  reload: () => void
  stop: () => void
  back: () => void
  forward: () => void
}

/**
 * The native menu bar. Its accelerators work wherever focus is, including
 * inside the browser page, and macOS lists each shortcut next to its item.
 */
export function installMenu(
  run: (command: MenuCommand) => void,
  theme: Theme,
  setTheme: (theme: Theme) => void,
  /** The user's look.css and look.json (look.ts): whether there are any, and whether they are on. */
  look: { exists: boolean; on: boolean; set: (on: boolean) => void },
  browser: BrowserMenuActions
): void {
  const appearance = (label: string, value: Theme): MenuItemConstructorOptions => ({
    label,
    type: 'radio',
    checked: theme === value,
    click: () => setTheme(value)
  })
  const mac = process.platform === 'darwin'
  const settings: MenuItemConstructorOptions = {
    label: 'Settings…',
    accelerator: 'CmdOrCtrl+,',
    click: () => run('open-settings')
  }
  const template: MenuItemConstructorOptions[] = [
    // The standard app menu, with Settings where Mac apps put it. Elsewhere
    // there is no app menu; Settings and Quit go in File, as Linux apps have them.
    ...(mac
      ? [
          {
            role: 'appMenu' as const,
            submenu: [
              { role: 'about' as const },
              { type: 'separator' as const },
              settings,
              { type: 'separator' as const },
              { role: 'services' as const },
              { type: 'separator' as const },
              { role: 'hide' as const },
              { role: 'hideOthers' as const },
              { role: 'unhide' as const },
              { type: 'separator' as const },
              { role: 'quit' as const }
            ]
          }
        ]
      : []),
    {
      label: 'File',
      submenu: [
        { label: 'New Chat', accelerator: 'CmdOrCtrl+N', click: () => run('new-chat') },
        {
          label: 'Open Project Folder…',
          accelerator: 'CmdOrCtrl+O',
          click: () => run('open-project')
        },
        { label: 'Import Bot…', click: () => run('import-bot') },
        { type: 'separator' },
        // ⌘W closes the browser's tab when the browser has the keyboard, as in a browser.
        {
          label: 'Close',
          accelerator: 'CmdOrCtrl+W',
          click: () => {
            if (!browser.closeTab()) BrowserWindow.getFocusedWindow()?.close()
          }
        },
        ...(mac ? [] : [settings, { type: 'separator' as const }, { role: 'quit' as const }])
      ]
    },
    { role: 'editMenu' },
    {
      label: 'View',
      submenu: [
        // ⌘B, as in editors; the browser takes ⇧⌘B.
        { label: 'Toggle Sidebar', accelerator: 'CmdOrCtrl+B', click: () => run('toggle-sidebar') },
        {
          label: 'Toggle Browser',
          accelerator: 'CmdOrCtrl+Shift+B',
          click: () => run('toggle-browser')
        },
        {
          label: 'Appearance',
          submenu: [
            appearance('System', 'system'),
            appearance('Light', 'light'),
            appearance('Dark', 'dark')
          ]
        },
        // Here, outside the page, it works even when a look hides what the page would undo it with.
        {
          label: 'Custom Look',
          type: 'checkbox',
          checked: look.exists && look.on,
          enabled: look.exists,
          click: (item) => look.set(item.checked)
        },
        { type: 'separator' },
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen' },
        ...(is.dev ? [{ type: 'separator' as const }, { role: 'toggleDevTools' as const }] : [])
      ]
    },
    {
      // A browser's keys, for the browser beside a chat and Browser in the sidebar.
      label: 'Browser',
      submenu: [
        {
          label: 'Open Location…',
          accelerator: 'CmdOrCtrl+L',
          click: () => run('browser-address')
        },
        { label: 'New Tab', accelerator: 'CmdOrCtrl+T', click: browser.newTab },
        { type: 'separator' },
        { label: 'Reload Page', accelerator: 'CmdOrCtrl+R', click: browser.reload },
        { label: 'Stop', accelerator: 'CmdOrCtrl+.', click: browser.stop },
        { label: 'Back', accelerator: 'CmdOrCtrl+[', click: browser.back },
        { label: 'Forward', accelerator: 'CmdOrCtrl+]', click: browser.forward },
        { type: 'separator' },
        { label: 'Find…', accelerator: 'CmdOrCtrl+F', click: () => run('browser-find') },
        { label: 'Find Next', accelerator: 'CmdOrCtrl+G', click: () => run('browser-find-next') },
        {
          label: 'Find Previous',
          accelerator: 'CmdOrCtrl+Shift+G',
          click: () => run('browser-find-previous')
        }
      ]
    },
    { role: 'windowMenu' }
  ]
  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
}
