/** Modal project profile window and its narrowly scoped IPC ownership. */

import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { app, BrowserWindow, ipcMain, type BrowserWindowConstructorOptions, type IpcMainInvokeEvent } from 'electron'
import type { DesktopLocale } from './locale.ts'
import {
  PROJECT_PROFILES_IPC,
  type ProjectProfilesBootstrap,
  type ProjectProfilesView,
} from './project-profiles-api.ts'

/** Main-process operations the project-profile document may request. */
export interface ProjectProfilesWindowOptions {
  /** Main workspace window that owns this modal dialog. */
  readonly parent: BrowserWindow | undefined
  readonly locale: DesktopLocale
  readonly view: () => Promise<ProjectProfilesView>
  readonly create: (name: string) => Promise<ProjectProfilesView>
  readonly activate: (name: string) => Promise<void>
  readonly remove: (name: string) => Promise<ProjectProfilesView>
}

/**
 * Window options for the project profile manager.
 * The document is local and sandboxed; main only exposes the operations in the preload bridge.
 * @param locale - current shell locale.
 * @param parent - optional owner window.
 * @returns constructor options for the profile manager.
 */
export function projectProfilesWindowOptions(
  locale: DesktopLocale,
  parent: BrowserWindow | undefined,
): BrowserWindowConstructorOptions {
  return {
    width: 560,
    height: 570,
    useContentSize: true,
    resizable: false,
    maximizable: false,
    fullscreenable: false,
    show: false,
    ...(parent === undefined ? {} : { parent, modal: true }),
    title: locale.messages.projectProfileWindowTitle,
    backgroundColor: process.platform === 'darwin' || process.platform === 'win32' ? '#00000000' : '#FFFFFF',
    autoHideMenuBar: true,
    webPreferences: {
      preload: fileURLToPath(new URL('./preload-project-profiles.cjs', import.meta.url)),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      webSecurity: true,
    },
  }
}

let disposeActiveHandlers: (() => void) | undefined

/**
 * Open one project profile window and replace IPC ownership for its document.
 * The caller closes any existing profile window before asking for another one.
 * @param options - window parent, locale, and main-process profile operations.
 * @returns visible window after its local document loaded.
 */
export async function openProjectProfilesWindow(options: ProjectProfilesWindowOptions): Promise<BrowserWindow> {
  const window = new BrowserWindow(projectProfilesWindowOptions(options.locale, options.parent))
  disposeActiveHandlers?.()
  let active = true
  const disposeHandlers = (): void => {
    if (!active) return
    active = false
    for (const channel of [
      PROJECT_PROFILES_IPC.bootstrap, PROJECT_PROFILES_IPC.create, PROJECT_PROFILES_IPC.activate,
      PROJECT_PROFILES_IPC.remove, PROJECT_PROFILES_IPC.close,
    ]) ipcMain.removeHandler(channel)
    disposeActiveHandlers = undefined
  }
  disposeActiveHandlers = disposeHandlers
  const assertSender = (event: IpcMainInvokeEvent): void => {
    if (!active || event.sender !== window.webContents || event.senderFrame !== window.webContents.mainFrame) {
      throw new Error('desktop project profiles: rejected action from an unowned frame')
    }
  }
  ipcMain.handle(PROJECT_PROFILES_IPC.bootstrap, async (event) => {
    assertSender(event)
    const bootstrap: ProjectProfilesBootstrap = {
      locale: options.locale.id,
      messages: options.locale.messages,
      view: await options.view(),
    }
    return bootstrap
  })
  ipcMain.handle(PROJECT_PROFILES_IPC.create, async (event, name: unknown) => {
    assertSender(event)
    if (typeof name !== 'string') throw new Error('desktop project profiles: invalid profile name')
    return await options.create(name)
  })
  ipcMain.handle(PROJECT_PROFILES_IPC.activate, async (event, name: unknown) => {
    assertSender(event)
    if (typeof name !== 'string') throw new Error('desktop project profiles: invalid profile name')
    await options.activate(name)
  })
  ipcMain.handle(PROJECT_PROFILES_IPC.remove, async (event, name: unknown) => {
    assertSender(event)
    if (typeof name !== 'string') throw new Error('desktop project profiles: invalid profile name')
    return await options.remove(name)
  })
  ipcMain.handle(PROJECT_PROFILES_IPC.close, (event) => {
    assertSender(event)
    if (!window.isDestroyed()) window.close()
  })
  window.once('closed', disposeHandlers)
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  window.webContents.on('will-navigate', (event) => { event.preventDefault() })
  try {
    await window.loadFile(join(app.getAppPath(), 'renderer', 'project-profiles.html'))
  } catch (error) {
    disposeHandlers()
    if (!window.isDestroyed()) window.destroy()
    throw error
  }
  if (!window.isDestroyed()) window.show()
  return window
}
