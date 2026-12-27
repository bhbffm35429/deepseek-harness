/** Electron shell: desktop project ownership, custom protocol, windows, and lifecycle. */

import { installFileActions } from './file-actions.ts'
import { configurationFailure, channelSaveFailure, configurationMessage } from './update-configuration.ts'
import type { DesktopChannelState, DesktopChannelChangeResult } from '@deepseek-ai/dsh-client-ui-settings-general/types'
import { DesktopUpdateSettings, type DesktopUpdateConfigVersion } from './update-settings.ts'
import { isDesktopUpdateChannel } from './settings-file.ts'
import type { ProductEventMap, ProductEvent } from '@deepseek-ai/dsh-client-product-analytics/types'
import { WINDOWS_TITLEBAR_HEIGHT } from './windows-layout.ts'
import { access, lstat, readFile, writeFile } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { adoptMovedAppImage, installLinuxAppImageEntry } from './linux-appimage-entry.ts'
import { fileURLToPath, pathToFileURL } from 'node:url'
import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  ipcMain,
  Menu,
  powerMonitor,
  nativeImage,
  nativeTheme,
  protocol,
  session,
  shell,
  type IpcMainEvent,
  type IpcMainInvokeEvent,
  type MenuItemConstructorOptions,
} from 'electron'
import { resolveDesktopPaths } from './paths.ts'
import { DesktopProjectManager } from './project-manager.ts'
import { DesktopProfileSelection } from './desktop-profile-selection.ts'
import { ensureProjectProfile } from './project-profile.ts'
import { resolveProjectHostContext, withoutProjectHostEnvironment, type ProjectHostContext } from './project-host-context.ts'
import { resolveProjectLayoutForRoot } from './project-layout.ts'
import {
  checkProjectProfileName, listProjectProfileNames, projectProfileDirectory, writeProjectProfileSelection,
} from './project-profiles.ts'
import type { ProjectProfilesEntry, ProjectProfilesView } from './project-profiles-api.ts'
import { openProjectProfilesWindow } from './project-profiles-window.ts'
import { initializeProject } from './project-initializer.ts'
import { PROJECT_MANIFEST_FILENAME } from './project-manifest.ts'
import { RecentProjectsStore } from './project-recents.ts'
import {
  describeProjectWelcomeError, projectExistsError, projectHostStartError, projectHostStopError, projectHostTimeoutError,
} from './project-welcome-errors.ts'
import { readDesktopThemePreference, type DesktopThemePreference } from './project-welcome-theme.ts'
import { PROJECT_OPEN_DEADLINE_MS, ProjectOperationTimeoutError, awaitProjectStep } from './project-operation-deadline.ts'
import {
  PROJECT_WELCOME_IPC,
  type ProjectWelcomeError,
  type ProjectWelcomeOperation,
  type ProjectWelcomeView,
} from './project-welcome-api.ts'
import { resolveDshHome } from '@deepseek-ai/dsh-home-paths'
import { createDesktopSharedTextures } from './shared-texture/main.ts'
import { DesktopHostFatalError, DesktopHostProcess, DesktopHostUncleanExitError } from './host-process.ts'
import { DesktopPlatformView, PLATFORM_IPC, platformBounds } from './platform-view.ts'
import { installDesktopFileDrag } from './file-drag.ts'
import { installDesktopDirectoryPicker } from './directory-picker.ts'
import { installMicrophonePermissions } from './microphone-permissions.ts'
import { DesktopBackendController } from './backend-controller.ts'
import { DESKTOP_IPC, SCHEME, assertDesktopSender, type DesktopUpdateState } from './ipc.ts'
import { readDeviceInfo } from './device-info.ts'
import { desktopUpdateReadyConfirmation, desktopUpdateWarning, formatDesktopMessage, resolveDesktopLocale, resolveDesktopStartupLocale } from './locale.ts'
import type { DesktopMessages } from './locale.ts'
import { DESKTOP_PRODUCT_NAME, DESKTOP_SELF_UPDATE_ENABLED } from './product-identity.ts'
import { claimDesktopSingleInstance } from './single-instance.ts'
import { DesktopUpdateCoordinator } from './update-coordinator.ts'
import { prepareDesktopUpdateWindow } from './update-window.ts'
import { DesktopCommandManager } from './command-management.ts'
import { serveWebDocument, forwardWebRequest, removeLegacyHostCookies } from './web-document.ts'
import { CREDENTIALS_RESET_ARGUMENT, DesktopFatalRecovery, relaunchArguments } from './fatal-recovery.ts'
import { pruneCrashReports, RendererConsoleTail, writeCrashReport, type CrashReportSource } from './crash-report.ts'
import { OperationJournal } from './operation-journal.ts'
import { runOperationReportJob, type OperationReportJobResult } from './operation-report-job.ts'
import { openWelcomeWindow } from './welcome-window.ts'
import { WELCOME_IPC, needsWelcome, type WelcomeNotice } from './welcome-api.ts'
import { connectDesktopWelcome, type DesktopWelcomeBackend } from './welcome-backend.ts'
import { DesktopUpdateJournal } from './update-journal.ts'
import { DesktopUpdatePreparationError } from './update-error.ts'
import { DesktopUpdateSchedule, resolveDesktopUpdateScheduleConfig } from './update-schedule.ts'
import { desktopUpdateErrorSummary, presentDesktopUpdate } from './update-presentation.ts'
import { desktopErrorState } from './startup-error.ts'
import { resetCredentialsDocument } from '@deepseek-ai/dsh-credentials-local/document-recovery'
import { readDesktopLoginShellEnvironment, resolveDesktopLoginShellConfig } from './login-shell-environment.ts'
import { DesktopMandatoryUpdatePolicy, resolveDesktopPolicyConfig, type DesktopPolicyState } from './mandatory-update-policy.ts'
import { desktopClientMetadata, desktopClientVersion } from './client-metadata.ts'
import { DesktopMandatoryUpdateWindow } from './mandatory-update-window.ts'
import { DesktopPolicyTestAuth } from './policy-test-auth.ts'
import { readDesktopSettings } from './settings.ts'
import { readDesktopLocaleCache, writeDesktopLocaleCache } from './locale-cache.ts'
import { DesktopUpdateDialog, type UpdateDialogOptions } from './update-dialog.ts'
import { readDesktopRuntime } from './runtime-tree.ts'
import { DesktopBrowserGuests } from './browser-guests.ts'
import { installDesktopShortcuts } from './keyboard.ts'
import { DesktopUpdateOverlays } from './update-overlay.ts'
import { DesktopQuitConfirmation } from './quit-confirmation.ts'
import { hasLinuxTrayHost, hasLinuxTrayItem } from './linux-tray.ts'
import { DesktopTray } from './tray.ts'
import { DesktopBackgroundNotice } from './background-notice.ts'
import { inspectSharedDshHome } from './shared-dsh-home.ts'

let appImageWork = Promise.resolve()
let canMoveImage = (): boolean => true

function appImageDataHome(): string {
  const data = process.env.XDG_DATA_HOME
  return data && isAbsolute(data) ? data : join(app.getPath('home'), '.local', 'share')
}

let focusPrimaryWindow = (_secondLaunch?: boolean): void => {}
let stopForRecovery = async (): Promise<void> => { await stopOperationReports() }
let shuttingDown = false
/**
 * Set by quit entries that must not ask: crash recovery exit and restart, and the
 * development restart command. The installer handoff has its own before-quit branch.
 */
let skipQuitConfirmation = false
let windowsLanguage: string | undefined = readDesktopLocaleCache(app.getPath('userData'))
/**
 * Whether the backend has reached ready: false until the first ready, back to
 * false when a restart returns it to starting, frozen during shutdown so a
 * failure while tearing down a ready backend still reads as `running`.
 */
let backendReady = false
/** The profile targeted by Host launch preparation and fatal recovery; a project Host replaces the global default. */
const globalDesktopPaths = resolveDesktopPaths()
const profileSelection = new DesktopProfileSelection(globalDesktopPaths)
/** Error-level console output of the primary window, attached to crash reports. */
const rendererConsole = new RendererConsoleTail()

// Platform-conventional logs directory (macOS ~/Library/Logs/<name>, otherwise under userData);
// set before ready so the first fatal report already resolves under it.
app.setAppLogsPath()

if (process.platform === 'linux' && app.isPackaged) {
  app.on('browser-window-created', (_event, window) => {
    window.setIcon(join(process.resourcesPath, 'icon.png'))
  })
}

function currentDesktopLocale(): ReturnType<typeof resolveDesktopLocale> {
  return resolveDesktopLocale(windowsLanguage ?? app.getLocale())
}
/** Quit without the task confirmation; the caller has already decided the application must stop. */
function quitWithoutConfirmation(): void {
  skipQuitConfirmation = true
  app.quit()
}
const recovery = new DesktopFatalRecovery({
  messages: () => currentDesktopLocale().messages,
  show: options => dialog.showMessageBox(options),
  stop: () => { shuttingDown = true; return stopForRecovery() },
  disablePlugins: async () => {
    const manager = new DesktopProjectManager(profileSelection.paths, runtimeResources())
    const backupPath = await manager.disableAllPlugins()
    console.info('Desktop profile recovery completed:', { profilePatchBackup: backupPath ?? null, homePatch: 'unchanged' })
  },
  exit: () => { quitWithoutConfirmation() },
  restart: (notice) => {
    app.relaunch({ args: relaunchArguments(process.argv, notice) })
    quitWithoutConfirmation()
  },
  writeReport: (error, source) => persistCrashReport(error, source),
  revealReport: async (path) => { await access(path); shell.showItemInFolder(path) },
  revealCredentialsDocument: async (path) => { await access(path); shell.showItemInFolder(path) },
  resetCredentials: async (path) => {
    const backup = await resetCredentialsDocument(path)
    console.info('Desktop credentials recovery completed:', { credentialsBackup: backup ?? null })
    return backup
  },
})

let operationJournal: OperationJournal | undefined
let operationReportJob: Promise<OperationReportJobResult> | undefined
let operationReportAbort: AbortController | undefined
let operationReportsStopping = false
let operationReportStop: Promise<void> | undefined

/** Bound application shutdown waiting without claiming that an unresponsive Worker has exited. */
function stopOperationReports(): Promise<void> {
  operationReportStop ??= waitForOperationReports()
  return operationReportStop
}

async function waitForOperationReports(): Promise<void> {
  operationReportsStopping = true
  operationReportAbort?.abort()
  const job = operationReportJob
  if (job === undefined) return
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const exited = await Promise.race([job.then(() => true), new Promise<false>((resolve) => {
      timer = setTimeout(() => { resolve(false) }, 500)
    })])
    if (!exited) console.error('dsh desktop: operation report Worker has not exited; continuing shutdown')
  } finally { clearTimeout(timer) }
}

function persistCrashReport(error: unknown, source: CrashReportSource): Promise<string | undefined> {
  const directory = app.getPath('logs')
  const report = writeCrashReport(directory, {
    operationHistoryPlanned: !shuttingDown && !operationReportsStopping,
    source,
    phase: backendReady ? 'running' : 'startup',
    error,
    ...(error instanceof DesktopHostFatalError && error.diagnostic !== undefined ? { hostDiagnostic: error.diagnostic } : {}),
    rendererConsole: rendererConsole.snapshot(),
    app: {
      name: app.name, version: app.getVersion(), platform: process.platform, arch: process.arch,
      electron: process.versions.electron, node: process.versions.node, locale: currentDesktopLocale().id,
    },
    time: new Date(),
  })
  void report.then((path) => {
    if (path !== undefined && operationReportJob === undefined && !shuttingDown && !operationReportsStopping) {
      operationReportAbort = new AbortController()
      operationReportJob = runOperationReportJob({ reportPath: path, directory: join(app.getPath('userData'), 'plugin-operations'),
        limits: { bytes: 64 * 1024, recordBytes: 4096, records: 100, outputBytes: 64 * 1024 },
        journal: operationJournal?.status() ?? null,
      }, { timeoutMs: 500, cancellationGraceMs: 100 }, operationReportAbort.signal)
      void operationReportJob.finally(() => { operationReportJob = undefined; operationReportAbort = undefined })
    }
  }).catch((_error: unknown) => { /* Basic persistence failure is owned by fatal recovery. */ })
  return report
}

function reportFatal(error: unknown, source: CrashReportSource): void {
  console.error(error)
  if (shuttingDown) {
    // No dialog during shutdown, but the report still records what failed on the way out.
    void persistCrashReport(error, source)
    return
  }
  void recovery.report(error, source).catch(async (failure: unknown) => {
    console.error(failure)
    shuttingDown = true
    await stopOperationReports()
    app.exit(1)
  })
}

protocol.registerSchemesAsPrivileged([{
  scheme: SCHEME,
  privileges: {
    standard: true,
    secure: true,
    supportFetchAPI: true,
    corsEnabled: true,
    stream: true,
    codeCache: true,
  },
}])

interface RuntimeResources {
  readonly frameReceiverPath: string
  readonly nodeBin: string
  readonly node: string
  readonly pnpm: string
  readonly dsh: string
}

function runtimeResources(): RuntimeResources {
  const development = !app.isPackaged
  const node = process.execPath
  const nodeBin = development ? join(app.getAppPath(), 'scripts', 'node-bin') : join(process.resourcesPath, 'runtime', 'bin')
  const pnpm = (development ? process.env.DSH_DESKTOP_PNPM_ENTRY : undefined)
    ?? (development ? join(app.getAppPath(), 'node_modules', 'pnpm', 'bin', 'pnpm.mjs')
      : join(process.resourcesPath, 'runtime', 'primary-runtime', 'dependencies', 'pnpm', 'bin', 'pnpm.mjs'))
  const dsh = (development ? process.env.DSH_DESKTOP_DSH_DIR : undefined)
    ?? (development ? join(app.getAppPath(), '.desktop-build', 'development', 'project') : join(app.getAppPath(), 'dsh'))
  const nativeRoot = development ? app.getAppPath() : join(process.resourcesPath, 'app.asar.unpacked')
  const frameReceiverPath = join(nativeRoot, 'lib', 'native', `${process.platform}-${process.arch}`, 'frame-forwarding.node')
  return { node, nodeBin, pnpm, dsh, frameReceiverPath }
}

function developmentPrimaryRuntime(): string {
  const directory = process.env.DSH_DESKTOP_PRIMARY_RUNTIME_DIR
  if (directory === undefined || directory === '') {
    throw new Error('dsh desktop: DSH_DESKTOP_PRIMARY_RUNTIME_DIR is required for an unpackaged launch')
  }
  return directory
}

function developmentHostInspectPort(enabled: boolean): number | undefined {
  const configured = process.env.DSH_DESKTOP_HOST_INSPECT_PORT
  if (!enabled || configured === undefined || configured === '') return undefined
  const port = Number(configured)
  if (!Number.isSafeInteger(port) || port < 1 || port > 65_535) {
    throw new Error('dsh desktop: DSH_DESKTOP_HOST_INSPECT_PORT must be an integer from 1 through 65535')
  }
  return port
}

/**
 * Opaque chrome fallback matching the built-in sidebar palette (the resolved
 * `--dsw-static-neutral-bluish-900` / `-50` tokens). An approximation for
 * custom themes: Windows captions use the renderer's measured palette over
 * windowsAppearance IPC. The Windows workspace base stays opaque and follows
 * the effective light/dark theme; macOS uses it only while minimized or hidden.
 * @returns the sidebar fill hex for the effective application color scheme.
 */
function chromeFallbackFill(): string {
  return nativeTheme.shouldUseDarkColors ? '#1b1b1c' : '#f9fafb'
}

/**
 * Add the effective Desktop palette to a Platform authorization URL so the
 * login page opens in the application's theme. `system` resolves through
 * `nativeTheme.shouldUseDarkColors`, which follows the theme source the
 * application preload publishes.
 * @param authorizeUrl - validated Platform authorization URL.
 * @returns the authorization URL carrying `theme=light` or `theme=dark`.
 */
function platformLoginUrl(authorizeUrl: string): string {
  const url = new URL(authorizeUrl)
  url.searchParams.set('theme', nativeTheme.shouldUseDarkColors ? 'dark' : 'light')
  return url.href
}

function createWindow(preload: string, show = false, primary = false, additionalArguments: readonly string[] = []): BrowserWindow {
  const window = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 520,
    minHeight: 600,
    show,
    ...(process.platform === 'linux' && primary ? { frame: false, autoHideMenuBar: true } : {}),
    ...(process.platform === 'win32' && primary ? {
      backgroundColor: chromeFallbackFill(),
      titleBarStyle: 'hidden' as const,
      titleBarOverlay: { height: WINDOWS_TITLEBAR_HEIGHT, color: chromeFallbackFill(),
        symbolColor: nativeTheme.shouldUseDarkColors ? '#f9fafb' : '#0f1115' },
    } : {}),
    // hiddenInset places traffic lights inside the sidebar; sidebar vibrancy
    // needs a transparent window background to show through the page.
    ...(process.platform === 'darwin' ? {
      titleBarStyle: 'hiddenInset' as const,
      trafficLightPosition: { x: 16, y: 18 },
      vibrancy: 'sidebar' as const,
      // 'active' keeps the vibrancy material stable when the window blurs;
      // 'followWindow' washes the sidebar out behind an unfocused window.
      visualEffectState: 'active' as const,
      backgroundColor: '#00000000',
      // A click on an inactive window also reaches the page, so one click
      // both activates the window and performs the clicked action.
      acceptFirstMouse: true,
    } : {}),
    webPreferences: {
      preload,
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      webSecurity: true,
      webviewTag: primary,
      devTools: true,
      ...(additionalArguments.length === 0 ? {} : { additionalArguments: [...additionalArguments] }),
    },
  })
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (['http:', 'https:'].includes(new URL(url).protocol)) void shell.openExternal(url)
    return { action: 'deny' }
  })
  if (process.platform === 'darwin' || process.platform === 'win32' || primary) {
    // Fullscreen hides native window controls; overlays drop their caption clearance.
    const sendFullscreen = (): void => {
      if (!window.isDestroyed()) window.webContents.send(DESKTOP_IPC.windowFullscreen, window.isFullScreen())
    }
    window.on('enter-full-screen', sendFullscreen)
    window.on('leave-full-screen', sendFullscreen)
    // Reloads and navigations re-register the preload listener; resend the
    // current state so a fullscreen reload does not fall back to windowed CSS.
    window.webContents.on('did-finish-load', sendFullscreen)
  }
  if (process.platform === 'linux' && primary) {
    const sendMaximized = (): void => {
      if (!window.isDestroyed()) window.webContents.send(DESKTOP_IPC.linuxMaximized, window.isMaximized())
    }
    window.on('maximize', sendMaximized)
    window.on('unmaximize', sendMaximized)
    window.webContents.on('did-finish-load', sendMaximized)
  }
  if (process.platform === 'win32' && primary) {
    const updateBackground = (): void => {
      if (!window.isDestroyed()) window.setBackgroundColor(chromeFallbackFill())
    }
    nativeTheme.on('updated', updateBackground)
    window.once('closed', () => { nativeTheme.removeListener('updated', updateBackground) })
  }
  if (process.platform === 'darwin') {
    // Deminiaturize reattaches the NSVisualEffectView material late
    // (electron/electron#25368), so a transparent window shows the desktop
    // through the sidebar until then. Paint an opaque base while minimized or
    // hidden so the deminiaturize animation and the reattachment gap show a
    // solid fill; restoring flips back, and the null -> 'sidebar' transition
    // forces the material to reattach.
    const applyBackdrop = (): void => {
      if (window.isDestroyed()) return
      if (window.isMinimized() || !window.isVisible()) {
        window.setVibrancy(null)
        window.setBackgroundColor(chromeFallbackFill())
      } else {
        window.setVibrancy('sidebar')
        window.setBackgroundColor('#00000000')
      }
    }
    window.on('minimize', applyBackdrop)
    window.on('hide', applyBackdrop)
    window.on('restore', applyBackdrop)
    window.on('show', applyBackdrop)
  }
  window.webContents.on('context-menu', (_event, { isEditable, selectionText, editFlags }) => {
    const items: MenuItemConstructorOptions[] = []
    if (isEditable) {
      items.push(
        { role: 'undo', enabled: editFlags.canUndo },
        { role: 'redo', enabled: editFlags.canRedo },
        { type: 'separator' },
        { role: 'cut', enabled: editFlags.canCut },
        { role: 'copy', enabled: editFlags.canCopy },
        { role: 'paste', enabled: editFlags.canPaste },
        { type: 'separator' },
        { role: 'selectAll', enabled: editFlags.canSelectAll },
      )
    } else if (selectionText.length > 0) {
      items.push({ role: 'copy', enabled: editFlags.canCopy })
    }
    // Empty accelerators suppress Electron's default shortcut labels for native roles.
    if (items.length > 0) {
      const messages = currentDesktopLocale().messages
      Menu.buildFromTemplate(items.map(item => ({
        ...item,
        ...(process.platform === 'win32' && item.role !== undefined && item.role in messages
          ? { label: messages[item.role as keyof typeof messages] } : {}),
        accelerator: '',
      }))).popup({ window })
    }
  })
  window.webContents.on('will-navigate', (event, url) => {
    const destination = new URL(url)
    const current = new URL(window.webContents.getURL())
    if (destination.protocol !== `${SCHEME}:`
      && !(destination.protocol === 'http:' && destination.origin === current.origin)) {
      event.preventDefault()
      if (['http:', 'https:'].includes(destination.protocol)) void shell.openExternal(url)
    }
  })
  return window
}

async function main(): Promise<void> {
  const manifest: unknown = JSON.parse(await readFile(join(app.getAppPath(), 'package.json'), 'utf8'))
  const defaultChannel = typeof manifest === 'object' && manifest !== null
    && 'dshDesktopUpdateChannel' in manifest && manifest.dshDesktopUpdateChannel === 'develop' ? 'develop' : 'stable'
  const desktopSettings = await readDesktopSettings(app.getPath('userData'), defaultChannel)
  void pruneCrashReports(app.getPath('logs'))
  const journalDirectory = process.env.DSH_DESKTOP_UPDATE_JOURNAL_DIR
  const updateJournal = journalDirectory === undefined ? undefined : new DesktopUpdateJournal(journalDirectory, app.getVersion())
  const resources = runtimeResources()
  const development = !app.isPackaged
  const primaryRuntime = development
    ? developmentPrimaryRuntime()
    : join(process.resourcesPath, 'runtime', 'primary-runtime')
  // Dock and Finder launches inherit only launchd's environment; every Host shares one login-shell read.
  const loginShellRead = new AbortController()
  // The probe runs in its own process group, which outlives Desktop unless the read is aborted.
  app.on('will-quit', () => { loginShellRead.abort() })
  const loginShell = readDesktopLoginShellEnvironment(process.env, resolveDesktopLoginShellConfig(process.env), {
    signal: loginShellRead.signal,
  }).then((result) => {
    for (const failure of result.failures) console.warn(`desktop login shell: ${failure.shell} failed (${failure.reason})`)
    return result.environment
  })
  let hostEnvironment: NodeJS.ProcessEnv = process.env
  const prepareHostEnvironment = async (): Promise<void> => { hostEnvironment = await loginShell }
  const prepareDesktopProfile = async (): Promise<void> => {
    const project = profileSelection.project
    if (project === undefined) {
      await new DesktopProjectManager(profileSelection.paths, resources).applyRelease()
      return
    }
    await ensureProjectProfile(project)
  }
  let quitting = false
  /** A normal quit requested from the tray should also launch the app again after cleanup. */
  let relaunchOnNextQuit = false
  let startup: Promise<void> | undefined
  let workspaceRecovery: Promise<void> | undefined
  let mainWindow: BrowserWindow | undefined
  let welcomeWindow: BrowserWindow | undefined
  let projectProfilesWindow: BrowserWindow | undefined
  let openingProjectProfilesWindow: Promise<void> | undefined
  /**
   * Apply one persisted or Host-reported theme preference and keep the Windows caption in step with it.
   * The welcome document follows Electron's `prefers-color-scheme`, which `nativeTheme.themeSource` drives.
   * @param preference - Official theme preference for the active profile.
   */
  const applyThemePreference = (preference: DesktopThemePreference): void => {
    if (nativeTheme.themeSource === preference) return
    nativeTheme.themeSource = preference
    const window = mainWindow
    if (process.platform !== 'win32' || window === undefined || window.isDestroyed()) return
    window.setTitleBarOverlay({
      color: chromeFallbackFill(), symbolColor: nativeTheme.shouldUseDarkColors ? '#f9fafb' : '#0f1115',
    })
    window.setBackgroundColor(chromeFallbackFill())
  }
  /** @returns the official theme preference stored for the ordinary global Desktop profile. */
  const welcomeThemePreference = (): DesktopThemePreference =>
    readDesktopThemePreference(globalDesktopPaths.profile, resolveDshHome())
  const installFileDrag = (): (() => Promise<void>) => installDesktopFileDrag(
    event => assertProductSender(event),
    (address, signal) => {
      const host = backend.host
      if (host === undefined) return Promise.reject(new Error('File drag Host unavailable'))
      return host.resolveDragResource(address, signal)
    },
  )
  const fileDragCleanups = new Set([installFileDrag()])
  let fileDragStopped = false
  const disposeFileDrag = async (): Promise<void> => {
    fileDragStopped = true
    const results = await Promise.allSettled([...fileDragCleanups].map(async (release) => {
      await release()
      fileDragCleanups.delete(release)
    }))
    const failure = results.find(result => result.status === 'rejected')
    if (failure?.status === 'rejected') throw failure.reason
  }
  let enteredWorkspace = false
  type ProjectWelcomeAttempt =
    | { readonly kind: 'open'; readonly manifestPath: string }
    | { readonly kind: 'new'; readonly rootDir: string }
  interface ActiveProjectOperation {
    readonly id: number
    readonly operation: ProjectWelcomeOperation
    readonly manifestPath: string
    readonly rootDir: string | undefined
    cancelled: boolean
    timedOut: boolean
    readonly abort: AbortController
    readonly signal: AbortSignal
    readonly deadlineAt: number
    readonly done: Promise<void>
  }
  let projectWelcomeShown = false
  let projectWelcomeView: ProjectWelcomeView = { phase: 'launcher', recents: [] }
  let projectWelcomeOperationSequence = 0
  let activeProjectOperation: ActiveProjectOperation | undefined
  let lastProjectAttempt: ProjectWelcomeAttempt | undefined
  /** A Host stop failed and still blocks the next start until a retry proves the Host exited. */
  let projectCleanupBlocked = false
  let projectTeardown: Promise<void> | undefined
  let projectCloseRequest: Promise<void> | undefined
  /** Installation handoff freezes welcome actions after a Host-less update was approved. */
  let updateInstallInProgress = false
  let pendingGlobalSettings = false
  let settingsOpenTimer: ReturnType<typeof setTimeout> | undefined
  let settingsVerifyTimer: ReturnType<typeof setTimeout> | undefined
  let settingsOpenAttempts = 0
  let settingsOpenRetries = 0
  // NSIS passes --updated when it launches the application after installation.
  let raiseAfterUpdate = process.platform === 'win32' && process.argv.includes('--updated')
  let shellInstallerOwnsQuit = false
  let requireCleanStop = false
  let updateStoppedHost = false
  let updateStopFailure: DesktopHostUncleanExitError | undefined
  let updateState: DesktopUpdateState = { phase: 'idle' }
  let appImagePathLocked = false
  canMoveImage = () => !quitting && !shellInstallerOwnsQuit && !appImagePathLocked
  let channelState: DesktopChannelState | undefined
  const updatePresentation = (state: DesktopUpdateState) => ({ ...presentDesktopUpdate(state),
    ...(channelState?.error === undefined ? {} : { configurationError: channelState.error }) })
  const systemLanguages = app.getPreferredSystemLanguages()
  let locale = windowsLanguage === undefined
    ? resolveDesktopStartupLocale(null, systemLanguages) : resolveDesktopLocale(windowsLanguage)
  windowsLanguage = locale.id
  let mandatoryPolicy: DesktopMandatoryUpdatePolicy | undefined
  let mandatoryUI: DesktopMandatoryUpdateWindow | undefined
  let policyAuth: DesktopPolicyTestAuth | undefined
  let tray: DesktopTray | undefined
  /**
   * The operating system is ending the session: the quit skips its confirmation. Windows sets it
   * on the definitive session-end message. macOS sets it on the power-off notification, which
   * another application can still cancel, so the next focus or show of the main window clears it.
   */
  let sessionEnding = false
  const isQuitting = (): boolean => quitting
  const currentMainWindow = (): BrowserWindow | undefined => mainWindow
  const ordinaryDialogs = new Set<AbortController>()
  const currentDialogWindow = (): BrowserWindow | undefined => welcomeWindow ?? mainWindow
  const updateOverlays = new DesktopUpdateOverlays()
  const updateDialog = new DesktopUpdateDialog(fileURLToPath(new URL('./preload-update-dialog.cjs', import.meta.url)), () => locale, updateOverlays)
  const isMandatory = (): boolean => mandatoryPolicy?.state.blocking === true
  const ordinaryMessageBox = async (options: UpdateDialogOptions,
    parent = currentDialogWindow()): Promise<Electron.MessageBoxReturnValue> => {
    const controller = new AbortController()
    ordinaryDialogs.add(controller)
    try {
      if (parent === undefined) return { response: options.cancelId ?? 0, checkboxChecked: false }
      return await updateDialog.show(parent, { ...options, signal: controller.signal })
    }
    finally { ordinaryDialogs.delete(controller) }
  }
  // Copy comes from the same locale as the update prompts so the dialog
  // chrome and its content never mix languages.
  const showAbout = async (): Promise<void> => {
    await ordinaryMessageBox({ type: 'info', title: locale.messages.aboutMenu, message: locale.messages.aboutProduct,
      detail: formatDesktopMessage(locale.messages.aboutVersion, { version: app.getVersion() }),
      buttons: [locale.messages.updateAcknowledge], cancelId: 0 })
  }
  const commandManager = new DesktopCommandManager({
    resources: process.resourcesPath,
    isPackaged: app.isPackaged,
    isInstalledLocation: () => process.platform !== 'darwin' || app.isInApplicationsFolder(),
    isInstalling: () => updateState.phase === 'installing',
    isQuitting,
    messages: () => currentDesktopLocale().messages,
    show: ordinaryMessageBox,
  })
  const appPreload = fileURLToPath(new URL('./preload-app.cjs', import.meta.url))
  const applicationUrl = `${SCHEME}://app/`
  /** URL origin of shell-owned application documents; a custom scheme's URL `origin` serializes as null. */
  const applicationOrigin = `${SCHEME}://app`
  let hostUrl: string | undefined
  let hostCookie: string | undefined
  const browserGuests = new DesktopBrowserGuests(() => hostUrl)
  let injections: readonly unknown[] = []
  let welcomeBackend: DesktopWelcomeBackend | undefined
  let reportedLaunch = false
  let analyticsEnabled = false
  const track = async <K extends keyof ProductEventMap>(eventName: K, attributes: ProductEventMap[K]): Promise<void> => {
    const event = { eventName, attributes, timestamp: Date.now() } as ProductEvent
    try {
      if (analyticsEnabled) await welcomeBackend?.report(event)
    } catch (_error) { /* Analytics cannot interrupt native actions. */ }
  }
  let stopAccount: (() => void) | undefined
  let openedAttempt: string | undefined
  let returnedAttempt: string | undefined
  let pendingWelcomeNotice: WelcomeNotice | undefined = process.argv.includes(CREDENTIALS_RESET_ARGUMENT) ? 'credentials-reset' : undefined
  let previousAccountStatus: string | undefined
  const assertProductSender = (event: IpcMainInvokeEvent): BrowserWindow => {
    assertDesktopSender(event, ['app'])
    if (mainWindow === undefined || mainWindow.isDestroyed() || event.sender !== mainWindow.webContents
      || event.senderFrame === null || event.senderFrame !== mainWindow.webContents.mainFrame) {
      throw new Error('dsh desktop: rejected IPC from an unowned renderer')
    }
    return mainWindow
  }
  const textures = createDesktopSharedTextures(app.getAppPath(), () => mainWindow)
  app.on('child-process-gone', (_event, details) => {
    // A new GPU process can composite on another adapter.
    if (details.type === 'GPU') void textures.reset({ gpuProcessGone: true }).catch((error: unknown) => {
      console.error('Shared textures could not reset after GPU exit', error)
    })
  })
  let navigation: { window: BrowserWindow; url: string; promise: Promise<void> } | undefined
  const navigateMain = (url: string): Promise<void> => {
    const window = mainWindow
    if (quitting || window === undefined || window.isDestroyed()) return Promise.resolve()
    if (navigation?.window === window && navigation.url === url) return navigation.promise
    const next = { window, url, promise: Promise.resolve() }
    next.promise = window.loadURL(url).catch((error: unknown) => {
      if (quitting || shuttingDown || window.isDestroyed() || navigation !== next
        || (error instanceof Error && 'code' in error && error.code === 'ERR_ABORTED')) return
      navigation = undefined
      throw error
    })
    navigation = next
    return next.promise
  }
  const platformView = new DesktopPlatformView(join(app.getAppPath(), 'lib', 'preload-platform-account.cjs'),
    () => locale.id === 'zh-CN' ? 'zh_CN' : 'en_US', process.platform === 'win32' || process.platform === 'linux' ? process.platform : 'darwin',
    owner => isMandatory() || updateOverlays.input(owner).blocked)
  const backend = new DesktopBackendController((onFailure) => {
    const project = profileSelection.project
    const environment: NodeJS.ProcessEnv = {
      ...withoutProjectHostEnvironment(hostEnvironment),
      DSH_CLIENT_VERSION: desktopClientVersion(),
    }
    if (project !== undefined) Object.assign(environment, project.environment)
    const host = new DesktopHostProcess(resources.node, resources.dsh, project?.profileDir ?? profileSelection.paths.profile, {
      ...(project === undefined ? {} : { cwd: project.rootDir }),
      inspectPort: developmentHostInspectPort(development),
      environment,
      primaryRuntime,
      packageManager: resources,
      frameReceiverPath: resources.frameReceiverPath,
      channels: [textures.channel],
      onFailure(error) {
        void textures.dispose().catch((closeError: unknown) => { console.error('Shared texture cleanup failed', closeError) })
        onFailure(error)
      },
      onPlatformSession: (next) => { platformView.setSession(next) },
      onPluginOperation(record) {
        operationJournal ??= new OperationJournal(join(app.getPath('userData'), 'plugin-operations'), {
          segmentBytes: 256 * 1024, recordBytes: 4096, queuedBytes: 64 * 1024,
        })
        operationJournal.enqueue(JSON.stringify(record))
      },
    })
    return {
      start: async () => {
        const ready = await host.start()
        const cookie = ready.authenticationCookie
        hostCookie = cookie
        hostUrl = ready.url
        void removeLegacyHostCookies(session.defaultSession.cookies, ready.url)
          .catch((error: unknown) => { console.error('desktop: legacy Host cookie cleanup failed', error) })
        if (ready.injections === undefined) throw new Error('Desktop Host did not provide boot injections')
        injections = ready.injections
        welcomeBackend = connectDesktopWelcome(ready.url, cookie)
        analyticsEnabled = await welcomeBackend.analyticsEnabled().catch(() => false)
        if (!reportedLaunch) { reportedLaunch = true; void track('desktop_app_launch', {}) }
        stopAccount?.()
        const accountBackend = welcomeBackend.account
        stopAccount = accountBackend.watch((state) => {
          if (quitting) return
          if (welcomeWindow !== undefined && !welcomeWindow.isDestroyed()) welcomeWindow.webContents.send(WELCOME_IPC.state, state)
          const attempt = state.attempt
          if (attempt?.phase === 'waiting-browser' && attempt.authorizeUrl !== undefined && openedAttempt !== attempt.id) {
            openedAttempt = attempt.id
            void shell.openExternal(platformLoginUrl(attempt.authorizeUrl)).catch(() => undefined)
          }
          if ((attempt?.phase === 'failed' || attempt?.phase === 'expired') && returnedAttempt !== attempt.id) {
            returnedAttempt = attempt.id
            focusPrimaryWindow()
          }
          if (state.status === 'credential-stored' && attempt?.phase === 'succeeded' && welcomeWindow !== undefined) void enterWorkspace({ activate: false }).catch(() => undefined)
          if (previousAccountStatus === 'credential-stored' && state.status === 'signed-out') {
            void readWelcomeState().then(async (value) => {
              if (needsWelcome(value) && !quitting) {
                if (enteredWorkspace) {
                  enteredWorkspace = false
                  refreshApplicationMenu()
                }
                await showWelcome()
                if (welcomeWindow !== undefined && !welcomeWindow.isDestroyed()) welcomeWindow.webContents.send(WELCOME_IPC.state, state)
              }
              return undefined
            }).catch(() => undefined)
          }
          previousAccountStatus = state.status
        }, () => {
          // The stream reconnects; a transport failure does not change account state.
        }, () => {
          void readWelcomeState().then(async (value) => {
            if (!needsWelcome(value) || quitting) return
            pendingWelcomeNotice = 'session-expired'
            if (enteredWorkspace) {
              enteredWorkspace = false
              refreshApplicationMenu()
            }
            await showWelcome()
            const state = await accountBackend.state()
            if (welcomeWindow !== undefined && !welcomeWindow.isDestroyed()) welcomeWindow.webContents.send(WELCOME_IPC.state, state)
          }).catch(() => undefined)
        }, (enabled) => { analyticsEnabled = enabled })
      },
      stop: async () => {
        analyticsEnabled = false
        stopAccount?.()
        try { await host.stop(requireCleanStop) }
        catch (error) {
          if (!requireCleanStop || !(error instanceof DesktopHostUncleanExitError)) throw error
          // Installation still rejects the unsuccessful task teardown after resources are released.
          updateStopFailure = error
        } finally {
          // A cleanup failure must not replace the stop outcome.
          await textures.dispose().catch((error: unknown) => { console.error('Shared texture cleanup failed', error) })
        }
      },
      updateTasks: (action: 'inspect' | 'lock' | 'unlock') => host.updateTasks(action),
      inspectQuit: () => host.inspectQuit(),
      resolveDragResource: (address: string, signal?: AbortSignal) => host.resolveDragResource(address, signal),
    }
  }, (state) => {
    if (state.phase === 'error') {
      // A project welcome start owns its Host failure and reports it in the welcome view.
      if (activeProjectOperation === undefined) reportFatal(state.failure, 'host')
    } else if (!shuttingDown) backendReady = state.phase === 'ready'
    tray?.relabel()
  })

  const updateErrors = new WeakMap<DesktopUpdateState, Promise<void>>()
  const showUpdateFailure = (state: DesktopUpdateState): Promise<void> => {
    if (state.phase !== 'error') return Promise.resolve()
    if (isMandatory()) { mandatoryUI?.sync(); return Promise.resolve() }
    let shown = updateErrors.get(state)
    if (shown === undefined) {
      shown = ordinaryMessageBox({ type: 'error', title: locale.messages.updateFailedTitle,
        message: desktopUpdateErrorSummary(state, locale.messages),
        technicalDetails: state.technicalDetails ?? state.message ?? '' }).then(() => {})
      updateErrors.set(state, shown)
    }
    return shown
  }
  const publishUpdate = (state: DesktopUpdateState): DesktopUpdateState => {
    updateJournal?.state(state)
    updateState = state
    mandatoryUI?.sync()
    for (const window of BrowserWindow.getAllWindows()) {
      window.webContents.send(DESKTOP_IPC.updatesPresentation, updatePresentation(state))
    }
    if (state.phase === 'error' && state.failedOperation !== 'check' && state.failedOperation !== 'configuration') {
      if (state.failedOperation === 'install' && fileDragStopped && !quitting) {
        fileDragCleanups.add(installFileDrag())
        fileDragStopped = false
      }
      const restoreHost = state.failedOperation === 'install' && updateStoppedHost && !quitting
      if (state.failedOperation === 'install' && !quitting) {
        operationReportsStopping = shuttingDown
        operationReportStop = undefined
      }
      shellInstallerOwnsQuit = false
      updateStoppedHost = false
      updateInstallInProgress = false
      if (restoreHost) {
        // Only confirmed process exit permits replacement before another installation confirmation.
        const hostReady = backend.start(prepareHostEnvironment)
        startup = hostReady
        const recovery = hostReady.then(async () => {
          if (quitting) return
          // A replacement Host can have a new port, cookie, or boot injections even at the same URL.
          navigation = undefined
          await navigateMain(applicationUrl)
          if (backend.host !== undefined) updateJournal?.action('workspace-ready')
        })
        workspaceRecovery = recovery
        void recovery.catch((error: unknown) => { reportFatal(error, 'main') }).finally(() => {
          if (startup === hostReady) startup = undefined
          if (workspaceRecovery === recovery) workspaceRecovery = undefined
        })
      }
      void showUpdateFailure(state).catch((error: unknown) => { console.error(error) })
    }
    return state
  }

  const readWelcomeState = async () => {
    if (backend.host === undefined || welcomeBackend === undefined) throw new Error('desktop welcome: backend unavailable')
    return welcomeBackend.read()
  }
  stopForRecovery = async () => {
    const reports = stopOperationReports()
    try { await backend.close() }
    finally { await Promise.all([operationJournal?.drain(500), reports]) }
  }

  // The ordinary global Desktop profile startup, shared by the welcome page's default button
  // and the update-replacement path that resumes the original official behavior.
  const startDefaultDesktop = (): Promise<void> => {
    startup ??= (async () => {
      await navigateMain(applicationUrl)
      const compatibility = await inspectSharedDshHome(resolveDshHome())
      if (compatibility.kind === 'incompatible') {
        const { conflict } = compatibility
        pendingGlobalSettings = false
        projectWelcomeShown = true
        await showProjectWelcome({ reload: true })
        const message = formatDesktopMessage(locale.messages.defaultHomeConflictMessage, {
          domain: conflict.domain,
          found: conflict.found === undefined ? '?' : String(conflict.found),
          expected: String(conflict.expected),
          path: conflict.path,
        })
        const options = {
          type: 'warning' as const,
          title: locale.messages.defaultHomeConflictTitle,
          message,
          detail: formatDesktopMessage(locale.messages.defaultHomeConflictDetail, { path: conflict.path }),
          buttons: [locale.messages.defaultHomeConflictDismiss],
          defaultId: 0,
          cancelId: 0,
          noLink: true,
        }
        await (mainWindow === undefined || mainWindow.isDestroyed()
          ? dialog.showMessageBox(options)
          : dialog.showMessageBox(mainWindow, options))
        return
      }
      await backend.start(async () => {
        await Promise.all([prepareDesktopProfile(), prepareHostEnvironment()])
      })
      if (backend.host !== undefined) await openInitialWindow()
      if (backend.host !== undefined) updateJournal?.action('workspace-ready')
      // The existing Web document resumes through the boot IPC response.
    })().catch((error: unknown) => {
      updateJournal?.action('workspace-failed')
      reportFatal(error, 'main')
      throw error
    }).finally(() => { startup = undefined })
    return startup
  }

  const projectWelcomePagePath = join(app.getAppPath(), 'renderer', 'project-welcome.html')
  const projectWelcomePageUrl = pathToFileURL(projectWelcomePagePath).href
  const assertProjectWelcomeSender = (event: IpcMainInvokeEvent): void => {
    const window = mainWindow
    if (window === undefined || window.isDestroyed() || event.sender !== window.webContents
      || event.senderFrame === null || event.senderFrame !== window.webContents.mainFrame
      || event.senderFrame.url !== projectWelcomePageUrl) {
      throw /* plain-error: IPC sender validation is a security invariant outside the typed project-error domain. */ new Error('desktop project welcome: rejected IPC from an unowned frame')
    }
  }
  const readProjectWelcomeLauncher = async (): Promise<ProjectWelcomeView> => {
    try {
      const snapshot = await new RecentProjectsStore().read()
      const recents = snapshot.projects.map(project => ({
        manifestPath: project.manifestPath, name: project.name, lastOpenedAt: project.lastOpenedAt,
      }))
      return snapshot.problem === undefined
        ? { phase: 'launcher', recents }
        : { phase: 'launcher', recents, recentsProblem: snapshot.problem.kind }
    } catch (error) {
      console.warn('desktop project welcome: recent projects could not be read', error)
      return { phase: 'launcher', recents: [], recentsProblem: 'read' }
    }
  }
  const publishProjectWelcomeView = (view: ProjectWelcomeView): void => {
    projectWelcomeView = view
    const window = mainWindow
    if (window !== undefined && !window.isDestroyed()) window.webContents.send(PROJECT_WELCOME_IPC.state, view)
  }
  const resetProjectWelcomeLauncher = async (): Promise<void> => {
    publishProjectWelcomeView(await readProjectWelcomeLauncher())
  }
  const clearProjectHostState = (): void => {
    hostUrl = undefined
    hostCookie = undefined
    injections = []
    welcomeBackend = undefined
    analyticsEnabled = false
    navigation = undefined
    previousAccountStatus = undefined
    openedAttempt = undefined
    returnedAttempt = undefined
  }
  /** Official welcome windows closed by a deliberate project cancel must not be treated as a quit request. */
  const cancelledWelcomeWindows = new WeakSet<BrowserWindow>()
  const closeProjectWelcomeWindow = (): void => {
    const window = welcomeWindow
    if (window === undefined || window.isDestroyed()) return
    cancelledWelcomeWindows.add(window)
    window.close()
  }
  /**
   * Drop what a closed project document could still reach: shell-origin storage and legacy Host cookies.
   * Stopping its Host already removed the URL and credential; the window reloads the welcome document.
   * @param previousHostUrl - Host URL of the closed project, when one ran.
   */
  const clearProjectWebState = async (previousHostUrl: string | undefined): Promise<void> => {
    try {
      await session.defaultSession.clearStorageData({ origin: applicationOrigin })
    } catch (error) {
      console.warn('desktop project welcome: project page storage could not be cleared', error)
    }
    if (previousHostUrl !== undefined) {
      try { await removeLegacyHostCookies(session.defaultSession.cookies, previousHostUrl) } catch (error) {
        console.warn('desktop project welcome: legacy Host cookies could not be cleared', error)
      }
    }
  }
  const stopProjectHost = async (): Promise<string | undefined> => {
    const previousHostUrl = hostUrl
    let stopFailure: string | undefined
    try {
      await backend.stop()
    } catch (error) {
      stopFailure = desktopErrorState(error).message
      console.error('desktop project welcome: could not stop the project Host', error)
    }
    profileSelection.selectGlobal()
    clearProjectHostState()
    closeProjectWelcomeWindow()
    await clearProjectWebState(previousHostUrl)
    return stopFailure
  }
  const projectStopFailureView = (
    operation: ProjectWelcomeOperation, manifestPath: string | undefined, stopFailure: string,
  ): ProjectWelcomeView => ({
    phase: 'error', operation, ...(manifestPath === undefined ? {} : { manifestPath }),
    error: projectHostStopError(locale.messages, manifestPath, stopFailure), canRetry: true,
    heading: locale.messages.projectWelcomeErrorCloseTitle,
    description: locale.messages.projectWelcomeErrorCloseDescription,
  })
  const showProjectOperationFailure = async (operation: ActiveProjectOperation, error: ProjectWelcomeError): Promise<void> => {
    const stopFailure = await stopProjectHost()
    projectCleanupBlocked = stopFailure !== undefined
    if (quitting) return
    if (activeProjectOperation !== operation) return
    // A back press during the failure cleanup still returns to the launcher instead of an error view.
    if (operation.cancelled) {
      if (stopFailure === undefined) await showProjectWelcome({ reload: true })
      else await showProjectWelcome({
        view: projectStopFailureView(operation.operation, operation.manifestPath, stopFailure), reload: true,
      })
      return
    }
    let detail = error.detail
    if (stopFailure !== undefined) detail = detail === undefined ? stopFailure : `${detail}\n${stopFailure}`
    const failure = detail === undefined ? error : { ...error, detail }
    await showProjectWelcome({
      view: { phase: 'error', operation: operation.operation, manifestPath: operation.manifestPath, error: failure, canRetry: true },
      reload: true,
    })
  }
  const finishCancelledProjectOperation = async (operation: ActiveProjectOperation): Promise<void> => {
    const stopFailure = await stopProjectHost()
    projectCleanupBlocked = stopFailure !== undefined
    if (quitting || activeProjectOperation !== operation) return
    if (stopFailure !== undefined) {
      await showProjectWelcome({ view: projectStopFailureView(operation.operation, operation.manifestPath, stopFailure), reload: true })
      return
    }
    await showProjectWelcome({ reload: true })
  }
  const showProjectTimeoutFailure = async (operation: ActiveProjectOperation, manifestPath: string, error: unknown): Promise<void> => {
    operation.timedOut = true
    operation.abort.abort()
    await showProjectOperationFailure(operation, projectHostTimeoutError(error, locale.messages, manifestPath))
  }
  const recordRecentProject = async (context: ProjectHostContext): Promise<void> => {
    try {
      const snapshot = await new RecentProjectsStore().record({
        manifestPath: context.manifestPath, id: context.manifest.id, name: context.manifest.name, lastOpenedAt: Date.now(),
      })
      if (snapshot.problem !== undefined) console.warn('desktop project welcome: recent project was not recorded', snapshot.problem)
    } catch (error) {
      console.warn('desktop project welcome: recent project could not be recorded', error)
    }
  }
  const projectOperationCancelled = (operation: ActiveProjectOperation): boolean =>
    operation.cancelled || operation.timedOut || activeProjectOperation !== operation
  /** Read the shutdown flags through a call so a previous early return does not narrow them across awaits. */
  const projectStopped = (): boolean => quitting || shuttingDown
  /** Resolve with a promise unless the operation aborts first; the original work stays observed. */
  const abortableStep = <T>(value: Promise<T>, signal: AbortSignal): Promise<T> => new Promise<T>((resolve, reject) => {
    if (signal.aborted) {
      reject(/* plain-error: the abort race rejects a generic Promise, not a tool result. */ new Error('project open was cancelled'))
      return
    }
    const onAbort = (): void => {
      reject(/* plain-error: the abort race rejects a generic Promise, not a tool result. */ new Error('project open was cancelled'))
    }
    signal.addEventListener('abort', onAbort, { once: true })
    value.then((result) => { signal.removeEventListener('abort', onAbort); resolve(result) },
      (error: unknown) => {
        signal.removeEventListener('abort', onAbort)
        reject(error instanceof Error ? error
          : /* plain-error: the abort race keeps one generic rejection shape. */ new Error(String(error)))
      })
  })
  /** Apply the project's official persisted theme before its Host is ready so the loading view matches its workspace. */
  const applyProjectTheme = (context: ProjectHostContext): void => {
    applyThemePreference(readDesktopThemePreference(context.profileDir, resolveDshHome()))
  }
  const openProjectFromManifest = async (operation: ActiveProjectOperation, manifestPath: string): Promise<void> => {
    let context: ProjectHostContext
    try {
      context = await resolveProjectHostContext(manifestPath)
    } catch (error) {
      if (projectStopped()) return
      if (projectOperationCancelled(operation)) { await finishCancelledProjectOperation(operation); return }
      await showProjectOperationFailure(operation, describeProjectWelcomeError(error, locale.messages, manifestPath))
      return
    }
    if (projectStopped()) return
    if (projectOperationCancelled(operation)) { await finishCancelledProjectOperation(operation); return }
    applyProjectTheme(context)
    profileSelection.selectProject(context)
    try {
      await awaitProjectStep(operation, backend.start(async () => {
        const { signal } = operation.abort
        await Promise.all([
          abortableStep(ensureProjectProfile(context), signal),
          abortableStep(loginShell, signal).then((environment) => { hostEnvironment = environment }),
        ])
      }))
    } catch (error) {
      if (projectStopped()) return
      if (projectOperationCancelled(operation)) { await finishCancelledProjectOperation(operation); return }
      if (error instanceof ProjectOperationTimeoutError) { await showProjectTimeoutFailure(operation, manifestPath, error); return }
      await showProjectOperationFailure(operation, projectHostStartError(error, locale.messages, manifestPath))
      return
    }
    if (projectStopped()) return
    if (projectOperationCancelled(operation)) { await finishCancelledProjectOperation(operation); return }
    try {
      await awaitProjectStep(operation, openInitialWindow(() => projectOperationCancelled(operation)))
    } catch (error) {
      if (projectStopped()) return
      if (projectOperationCancelled(operation)) { await finishCancelledProjectOperation(operation); return }
      if (error instanceof ProjectOperationTimeoutError) { await showProjectTimeoutFailure(operation, manifestPath, error); return }
      await showProjectOperationFailure(operation, projectHostStartError(error, locale.messages, manifestPath))
      return
    }
    if (projectStopped()) return
    if (projectOperationCancelled(operation)) { await finishCancelledProjectOperation(operation); return }
    if (!enteredWorkspace && welcomeWindow === undefined) {
      if (projectStopped() || recovery.active) return
      // The Host can fail while its welcome preferences are read; openInitialWindow then returns without a window.
      const failure = backend.state.phase === 'error' ? backend.state.failure : 'Desktop Host is unavailable'
      await showProjectOperationFailure(operation, projectHostStartError(failure, locale.messages, manifestPath))
      return
    }
    await recordRecentProject(context)
    // A back press can still arrive while the successful open records its recent entry.
    if (projectOperationCancelled(operation) && !enteredWorkspace) { await finishCancelledProjectOperation(operation); return }
    lastProjectAttempt = undefined
  }
  const runProjectOperation = async (operation: ActiveProjectOperation): Promise<void> => {
    if (operation.operation === 'new' && operation.rootDir !== undefined) {
      const result = await initializeProject(operation.rootDir)
      if (quitting || shuttingDown) return
      if (operation.cancelled) { await finishCancelledProjectOperation(operation); return }
      if (result.kind === 'failed') {
        await showProjectOperationFailure(operation, describeProjectWelcomeError(result.error, locale.messages, operation.manifestPath))
        return
      }
      if (result.kind === 'exists') {
        await showProjectOperationFailure(operation, projectExistsError(locale.messages, result.layout.manifestPath))
        return
      }
      lastProjectAttempt = { kind: 'open', manifestPath: result.layout.manifestPath }
      await openProjectFromManifest(operation, result.layout.manifestPath)
      return
    }
    await openProjectFromManifest(operation, operation.manifestPath)
  }
  const beginProjectOperation = (operation: ProjectWelcomeOperation, manifestPath: string, rootDir?: string): void => {
    if (quitting || shuttingDown || enteredWorkspace || updateInstallInProgress) return
    const id = ++projectWelcomeOperationSequence
    let resolveDone!: () => void
    const done = new Promise<void>((resolve) => { resolveDone = resolve })
    const abort = new AbortController()
    const active: ActiveProjectOperation = {
      id, operation, manifestPath, rootDir, cancelled: false, timedOut: false,
      abort, signal: abort.signal, deadlineAt: Date.now() + PROJECT_OPEN_DEADLINE_MS, done,
    }
    activeProjectOperation = active
    publishProjectWelcomeView({ phase: 'loading', operation, manifestPath })
    void (async () => {
      try {
        await runProjectOperation(active)
      } catch (error) {
        if (projectStopped()) return
        if (active.cancelled) {
          await finishCancelledProjectOperation(active)
        } else if (activeProjectOperation === active) {
          await showProjectOperationFailure(active, describeProjectWelcomeError(error, locale.messages, manifestPath))
        }
      } finally {
        if (activeProjectOperation === active) {
          activeProjectOperation = undefined
          refreshApplicationMenu()
        }
        resolveDone()
      }
    })()
  }
  const waitForProjectWelcomeIdle = async (): Promise<boolean> => {
    for (;;) {
      const current = activeProjectOperation
      if (current !== undefined) {
        if (!current.cancelled && !current.timedOut) return false
        await current.done
        continue
      }
      if (projectTeardown !== undefined) {
        await projectTeardown
        continue
      }
      if (projectCloseRequest !== undefined) {
        await projectCloseRequest
        continue
      }
      return !quitting && !shuttingDown && !enteredWorkspace && !updateInstallInProgress
    }
  }
  const chooseProjectFile = async (): Promise<void> => {
    if (!await waitForProjectWelcomeIdle()) return
    const window = mainWindow
    if (window === undefined || window.isDestroyed()) return
    const selection = await dialog.showOpenDialog(window, {
      title: locale.messages.projectWelcomeDialogOpenTitle,
      defaultPath: PROJECT_MANIFEST_FILENAME,
      properties: ['openFile'],
      filters: [{ name: locale.messages.projectWelcomeDialogOpenFilter, extensions: ['json'] }],
    })
    if (selection.canceled) return
    const manifestPath = selection.filePaths[0]
    if (manifestPath === undefined) return
    if (!await waitForProjectWelcomeIdle()) return
    lastProjectAttempt = { kind: 'open', manifestPath }
    beginProjectOperation('open', manifestPath)
  }
  const createProject = async (): Promise<void> => {
    if (!await waitForProjectWelcomeIdle()) return
    const window = mainWindow
    if (window === undefined || window.isDestroyed()) return
    const selection = await dialog.showOpenDialog(window, {
      title: locale.messages.projectWelcomeDialogNewTitle,
      properties: ['openDirectory', 'createDirectory'],
    })
    if (selection.canceled) return
    const rootDir = selection.filePaths[0]
    if (rootDir === undefined) return
    if (!await waitForProjectWelcomeIdle()) return
    lastProjectAttempt = { kind: 'new', rootDir }
    beginProjectOperation('new', resolveProjectLayoutForRoot(rootDir).manifestPath, rootDir)
  }
  const openRecentProject = async (manifestPath: unknown): Promise<void> => {
    if (typeof manifestPath !== 'string' || manifestPath === '') return
    if (!await waitForProjectWelcomeIdle()) return
    lastProjectAttempt = { kind: 'open', manifestPath }
    beginProjectOperation('open', manifestPath)
  }
  const retryBlockedProjectCleanup = async (): Promise<boolean> => {
    try {
      await backend.stop()
    } catch (error) {
      projectCleanupBlocked = true
      const detail = desktopErrorState(error).message
      const current = projectWelcomeView
      if (activeProjectOperation === undefined && current.phase === 'error') {
        publishProjectWelcomeView({
          ...current,
          error: projectHostStopError(locale.messages, current.manifestPath, detail),
          canRetry: true,
        })
      }
      return false
    }
    projectCleanupBlocked = false
    return true
  }
  const retryProjectWelcome = async (): Promise<void> => {
    if (projectWelcomeView.phase !== 'error') return
    if (!await waitForProjectWelcomeIdle()) return
    if (projectCleanupBlocked) {
      if (!await retryBlockedProjectCleanup()) return
      const blockedAttempt = lastProjectAttempt
      if (blockedAttempt === undefined) { await showProjectWelcome({ reload: true }); return }
      if (blockedAttempt.kind === 'open') beginProjectOperation('open', blockedAttempt.manifestPath)
      else beginProjectOperation('new', resolveProjectLayoutForRoot(blockedAttempt.rootDir).manifestPath, blockedAttempt.rootDir)
      return
    }
    const attempt = lastProjectAttempt
    if (attempt === undefined) return
    if (attempt.kind === 'open') {
      beginProjectOperation('open', attempt.manifestPath)
    } else {
      beginProjectOperation('new', resolveProjectLayoutForRoot(attempt.rootDir).manifestPath, attempt.rootDir)
    }
  }
  const cancelCredentialGateProject = async (): Promise<void> => {
    const manifestPath = profileSelection.project?.manifestPath
    const stopFailure = await stopProjectHost()
    projectCleanupBlocked = stopFailure !== undefined
    if (quitting) return
    if (stopFailure !== undefined) {
      await showProjectWelcome({ view: projectStopFailureView('open', manifestPath, stopFailure), reload: true })
      return
    }
    await showProjectWelcome({ reload: true })
  }
  const trackProjectTeardown = (task: Promise<void>): Promise<void> => {
    const pending = task.catch((error: unknown) => {
      console.error('desktop project welcome: returning to welcome failed', error)
      reportFatal(error, 'renderer')
    }).finally(() => { if (projectTeardown === pending) projectTeardown = undefined })
    projectTeardown = pending
    return pending
  }
  const backToProjectWelcome = async (): Promise<void> => {
    const operation = activeProjectOperation
    if (operation !== undefined) {
      if (!operation.cancelled) {
        operation.cancelled = true
        operation.abort.abort()
        // The user abandoned this attempt; a later cleanup retry returns to the launcher rather than reopening.
        lastProjectAttempt = undefined
        // The cleanup can publish a stop-failure view while the recents are read; never overwrite it.
        const launcher = await readProjectWelcomeLauncher()
        if (activeProjectOperation === operation && !operation.timedOut && projectWelcomeView.phase === 'loading') {
          publishProjectWelcomeView(launcher)
        }
      }
      return
    }
    if (profileSelection.project !== undefined && !enteredWorkspace) {
      await trackProjectTeardown(cancelCredentialGateProject())
      return
    }
    if (projectCleanupBlocked) {
      if (await retryBlockedProjectCleanup()) await showProjectWelcome({ reload: true })
      return
    }
    await resetProjectWelcomeLauncher()
  }
  const scheduleSettingsOpen = (): void => {
    if (!pendingGlobalSettings || quitting || settingsVerifyTimer !== undefined) return
    if (settingsOpenTimer !== undefined) clearTimeout(settingsOpenTimer)
    if (settingsOpenAttempts >= 200) { pendingGlobalSettings = false; return }
    settingsOpenAttempts += 1
    settingsOpenTimer = setTimeout(() => {
      settingsOpenTimer = undefined
      if (!pendingGlobalSettings || quitting) return
      if (shortcuts.openSettings()) {
        settingsOpenRetries += 1
        verifySettingsOpened()
      } else scheduleSettingsOpen()
    }, 100)
  }
  const verifySettingsOpened = (): void => {
    if (!pendingGlobalSettings || quitting) return
    settingsVerifyTimer = setTimeout(() => {
      settingsVerifyTimer = undefined
      if (!pendingGlobalSettings || quitting) return
      const window = mainWindow
      if (window === undefined || window.isDestroyed()) return
      void window.webContents.executeJavaScript(
        'Boolean(document.querySelector(\'[data-shortcut-modal="settings"]\'))', true,
      ).then((open: boolean) => {
        if (!pendingGlobalSettings || quitting) return
        if (open) { pendingGlobalSettings = false; return }
        // First-run onboarding can close a settings panel opened during initial mount; open it again afterwards.
        if (settingsOpenRetries >= 4) { pendingGlobalSettings = false; return }
        scheduleSettingsOpen()
      }).catch((error: unknown) => {
        console.warn('desktop project welcome: settings dialog verification failed', error)
        pendingGlobalSettings = false
      })
    }, 1_800)
  }
  const startDefaultDesktopFromWelcome = (): void => {
    if (quitting || shuttingDown || enteredWorkspace || activeProjectOperation !== undefined || updateInstallInProgress) return
    if (profileSelection.project !== undefined) profileSelection.selectGlobal()
    projectWelcomeShown = false
    void startDefaultDesktop().catch(() => undefined)
  }
  const openGlobalSettingsFromWelcome = (): void => {
    if (quitting || shuttingDown || enteredWorkspace || activeProjectOperation !== undefined || updateInstallInProgress) return
    if (profileSelection.project !== undefined) profileSelection.selectGlobal()
    pendingGlobalSettings = true
    settingsOpenAttempts = 0
    settingsOpenRetries = 0
    projectWelcomeShown = false
    void startDefaultDesktop().catch(() => undefined)
  }
  const showProjectWelcome = async (options?: {
    readonly view?: ProjectWelcomeView
    readonly reload?: boolean
  }): Promise<void> => {
    if (isQuitting()) return
    const window = mainWindow ?? createMainWindow()
    if (window.isDestroyed()) return
    projectWelcomeShown = true
    applyThemePreference(welcomeThemePreference())
    const view = options?.view ?? await readProjectWelcomeLauncher()
    publishProjectWelcomeView(view)
    if (options?.reload === true || window.webContents.mainFrame.url !== projectWelcomePageUrl) {
      await window.loadFile(projectWelcomePagePath)
    }
    if (isQuitting() || window.isDestroyed()) return
    // Chromium keeps the current entry when clearing, so clear after the welcome document commits;
    // clearing before loadFile would leave the old project page reachable through Back.
    window.webContents.navigationHistory.clear()
    publishProjectWelcomeView(projectWelcomeView)
    window.show()
  }
  /** Assigned after the shared quit confirmation exists; the application menu invokes it only while a project is open. */
  let closeProjectFromWorkspace: () => Promise<void> = () => Promise.resolve()

  /** Snapshot of the active project's profile selection and discoverable profile directories. */
  const projectProfilesView = async (): Promise<ProjectProfilesView> => {
    const context = profileSelection.project
    if (context === undefined) throw new Error('desktop project profiles: no project is open')
    const names = await listProjectProfileNames(context.layout)
    if (!names.includes(context.profileName)) names.push(context.profileName)
    names.sort((left, right) => left.localeCompare(right))
    const profiles: ProjectProfilesEntry[] = names.map(name => ({ name, current: name === context.profileName }))
    return { projectName: context.manifest.name, current: context.profileName, profiles }
  }

  const createProjectProfileFromWindow = async (rawName: string): Promise<ProjectProfilesView> => {
    const context = profileSelection.project
    if (context === undefined) throw new Error('desktop project profiles: no project is open')
    const checked = checkProjectProfileName(rawName)
    if (checked.kind === 'invalid') throw new Error(locale.messages.projectProfileNameInvalid)
    const directory = projectProfileDirectory(context.layout, checked.name)
    let exists = true
    try {
      await access(directory)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      exists = false
    }
    if (exists) throw new Error(formatDesktopMessage(locale.messages.projectProfileNameExists, { name: checked.name }))
    await ensureProjectProfile({ ...context, profileName: checked.name, profileDir: directory })
    return await projectProfilesView()
  }

  const removeProjectProfileFromWindow = async (rawName: string): Promise<ProjectProfilesView> => {
    const context = profileSelection.project
    if (context === undefined) throw new Error('desktop project profiles: no project is open')
    const checked = checkProjectProfileName(rawName)
    if (checked.kind === 'invalid') throw new Error(locale.messages.projectProfileNameInvalid)
    if (checked.name === context.profileName) throw new Error(locale.messages.projectProfileDeleteCurrent)
    const directory = projectProfileDirectory(context.layout, checked.name)
    let directoryExists = false
    try {
      directoryExists = (await lstat(directory)).isDirectory()
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
    if (!directoryExists) throw new Error(locale.messages.projectProfileNotFound)
    const options = {
      type: 'warning' as const,
      title: locale.messages.aboutProduct,
      message: formatDesktopMessage(locale.messages.projectProfileDeleteTitle, { name: checked.name }),
      detail: locale.messages.projectProfileDeleteDetail,
      buttons: [locale.messages.projectProfileDeleteAction, locale.messages.cancel],
      defaultId: 0,
      cancelId: 1,
      noLink: true,
    }
    const owner = projectProfilesWindow
    const result = owner !== undefined && !owner.isDestroyed()
      ? await dialog.showMessageBox(owner, options)
      : await dialog.showMessageBox(options)
    if (result.response !== 0) return await projectProfilesView()
    await shell.trashItem(directory)
    return await projectProfilesView()
  }

  const activateProjectProfileFromWindow = async (rawName: string): Promise<void> => {
    const context = profileSelection.project
    if (context === undefined) throw new Error('desktop project profiles: no project is open')
    const checked = checkProjectProfileName(rawName)
    if (checked.kind === 'invalid') throw new Error(locale.messages.projectProfileNameInvalid)
    if (checked.name === context.profileName) return
    const names = await listProjectProfileNames(context.layout)
    if (!names.includes(checked.name)) throw new Error(locale.messages.projectProfileNotFound)
    if (!canRestartCurrentHost()) throw new Error('desktop project profiles: the project is busy')
    await writeProjectProfileSelection(context.layout, checked.name)
    void restartCurrentHost()
  }

  const openProjectProfilesManager = async (): Promise<void> => {
    if (profileSelection.project === undefined) return
    if (projectProfilesWindow !== undefined && !projectProfilesWindow.isDestroyed()) {
      projectProfilesWindow.show()
      projectProfilesWindow.focus()
      return
    }
    if (openingProjectProfilesWindow !== undefined) {
      await openingProjectProfilesWindow
      return
    }
    const opening = (async () => {
      const window = await openProjectProfilesWindow({
        parent: mainWindow,
        locale,
        view: projectProfilesView,
        create: createProjectProfileFromWindow,
        activate: activateProjectProfileFromWindow,
        remove: removeProjectProfileFromWindow,
      })
      projectProfilesWindow = window
      window.once('closed', () => {
        if (projectProfilesWindow === window) projectProfilesWindow = undefined
      })
    })()
    openingProjectProfilesWindow = opening
    try {
      await opening
    } finally {
      if (openingProjectProfilesWindow === opening) openingProjectProfilesWindow = undefined
    }
  }

  ipcMain.handle(PROJECT_WELCOME_IPC.bootstrap, (event) => {
    assertProjectWelcomeSender(event)
    return { locale: locale.id, messages: locale.messages, view: projectWelcomeView }
  })
  ipcMain.handle(PROJECT_WELCOME_IPC.chooseProjectFile, async (event) => { assertProjectWelcomeSender(event); await chooseProjectFile() })
  ipcMain.handle(PROJECT_WELCOME_IPC.openRecent, async (event, manifestPath: unknown) => {
    assertProjectWelcomeSender(event); await openRecentProject(manifestPath)
  })
  ipcMain.handle(PROJECT_WELCOME_IPC.createProject, async (event) => { assertProjectWelcomeSender(event); await createProject() })
  ipcMain.handle(PROJECT_WELCOME_IPC.useDefaultDesktop, (event) => {
    assertProjectWelcomeSender(event); startDefaultDesktopFromWelcome()
  })
  ipcMain.handle(PROJECT_WELCOME_IPC.openGlobalSettings, (event) => {
    assertProjectWelcomeSender(event); openGlobalSettingsFromWelcome()
  })
  ipcMain.handle(PROJECT_WELCOME_IPC.back, async (event) => { assertProjectWelcomeSender(event); await backToProjectWelcome() })
  ipcMain.handle(PROJECT_WELCOME_IPC.retry, async (event) => { assertProjectWelcomeSender(event); await retryProjectWelcome() })

  const channelSettings = new DesktopUpdateSettings(app.getPath('userData'), defaultChannel)
  const initialChannel = await channelSettings.load()
  let configVersion: DesktopUpdateConfigVersion = initialChannel.kind === 'ready' ? initialChannel.configVersion : '0'
  channelState = {
    channel: initialChannel.kind === 'ready' ? initialChannel.channel : null,
    unlocked: initialChannel.kind === 'ready' ? initialChannel.unlocked : false,
    changing: false,
    ...(initialChannel.kind === 'error' ? { error: configurationFailure(initialChannel.error) } : {}),
  }
  const updateChannel = initialChannel.kind === 'ready' ? initialChannel.channel : 'stable'
  let cachedBundledDshVersion: string | undefined
  const readBundledDshVersion = (): string =>
    cachedBundledDshVersion ??= app.isPackaged ? readDesktopRuntime(resources.dsh).release.version : app.getVersion()
  const updates = new DesktopUpdateCoordinator(
    publishUpdate,
    async () => {
      await commandManager.idle()
      await workspaceRecovery
      await startup?.catch(() => undefined)
      const host = backend.host
      // With no Host the welcome page has no task owner to inspect. A confirmed installation is safe
      // because nothing runs, so this state must not become a task-status failure.
      const hostlessWelcome = (): boolean => projectWelcomeShown && !enteredWorkspace
        && activeProjectOperation === undefined && profileSelection.project === undefined
      if (host === undefined && !hostlessWelcome()) {
        throw new DesktopUpdatePreparationError('tasks-unavailable', locale.messages.updateTasksUnavailable)
      }
      const warning = host === undefined ? undefined : desktopUpdateWarning(locale.messages, await host.updateTasks('inspect'))
      const parent = currentDialogWindow()
      if (parent === undefined || !await prepareDesktopUpdateWindow(parent, locale.messages.updateFullscreenTimeout)) return false
      const ready = desktopUpdateReadyConfirmation(locale.messages, updates.state.version ?? '', process.platform)
      const confirmation: Electron.MessageBoxOptions = {
        type: warning ? 'warning' : 'info', title: locale.messages.updateTitle,
        message: warning?.message ?? ready.message,
        detail: warning?.detail ?? ready.detail,
        buttons: warning ? [warning.primary, locale.messages.updateLater] : [locale.messages.installAndRestart],
        defaultId: 1, cancelId: 1,
      }
      if (isMandatory()) {
        if (!await mandatoryUI?.confirm(updates.state.version ?? '', warning)) return false
      } else {
        const result = await updateDialog.show(parent, confirmation)
        if (result.response !== 0 || isMandatory()) return false
      }
      // The update lock rejects new HTTP requests, including analytics intake.
      await track('desktop_upgrade_install_restart_click', {})
      if (backend.host !== host || (host === undefined && !hostlessWelcome())) {
        throw new DesktopUpdatePreparationError('tasks-unavailable', locale.messages.updateTasksUnavailable)
      }
      // Freeze new moves only after confirmation and drain moves accepted while the dialog was open.
      appImagePathLocked = true
      updateInstallInProgress = true
      try {
        if (launchIdentity) await appImageWork
        const stillActive = host === undefined ? null : await host.updateTasks('lock')
        mandatoryUI?.preparingRestart(stillActive !== null)
        // The embedded Platform document holds credentials issued by the Host that is about to stop.
        await platformView.closeAndWait()
        await disposeFileDrag().catch((error: unknown) => { console.error(error) })
        requireCleanStop = host !== undefined
        updateStopFailure = undefined
        await Promise.all([backend.stop(), stopOperationReports()])
        updateStoppedHost = host !== undefined
        // The backend's async cleanup callback can assign this after the reset above.
        const stopFailure = updateStopFailure as DesktopHostUncleanExitError | undefined
        if (stopFailure !== undefined) throw new DesktopUpdatePreparationError('stop-failed', locale.messages.updateStopFailed, stopFailure.message)
        await operationJournal?.drain(500)
        updateJournal?.action('install-confirmed')
        shellInstallerOwnsQuit = true
      } catch (error) {
        operationReportsStopping = shuttingDown
        operationReportStop = undefined
        if (!updateStoppedHost) await host?.updateTasks('unlock').catch((unlockError: unknown) => { console.error(unlockError) })
        throw error
      } finally {
        appImagePathLocked = false
        requireCleanStop = false
        // A successful handoff keeps welcome actions frozen until the installer quits this process.
        if (!shellInstallerOwnsQuit) updateInstallInProgress = false
      }
      return true
    },
    undefined, undefined, undefined,
    (success, reason) => { void track('desktop_upgrade_download_result', { is_success: success, ...reason === undefined ? {} : { error_reason: reason } }) },
    updateChannel,
    undefined,
    () => ({ configVersion, unlocked: channelState?.unlocked ?? false, bundledDshVersion: readBundledDshVersion() }),
    DESKTOP_SELF_UPDATE_ENABLED,
  )

  if (initialChannel.kind === 'error') updates.suspendConfiguration(initialChannel.error.path)
  const publishChannel = (state: DesktopChannelState): DesktopChannelState => {
    channelState = state
    for (const window of BrowserWindow.getAllWindows()) {
      window.webContents.send(DESKTOP_IPC.updatesChannelChanged, state)
      window.webContents.send(DESKTOP_IPC.updatesPresentation, updatePresentation(updates.state))
    }
    return state
  }

  const updateSchedule = new DesktopUpdateSchedule(updates, resolveDesktopUpdateScheduleConfig(process.env))

  const downloadUpdate = async (version: string, revision = updates.revision): Promise<DesktopUpdateState> => {
    void track('desktop_upgrade_click', {})
    updateJournal?.action('download-requested')
    const state = await updates.download(version, revision)
    if (state.phase !== 'ready' || quitting) return state
    // Only a completed user-driven download opens this prompt; cancelling installation does not reopen it.
    // A confirmation on a hidden window would go unseen, so it waits for the next show; the mandatory
    // flow keeps its own taskbar and Dock attention instead.
    if (!isMandatory()) await windowShown()
    // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- A quit can begin while the show is awaited.
    if (quitting) return state
    return updates.install(version, revision)
  }
  const windowShown = (): Promise<void> => new Promise((resolve) => {
    const window = currentDialogWindow()
    if (window === undefined || window.isDestroyed() || window.isVisible()) { resolve(); return }
    window.once('show', () => { resolve() })
    window.once('closed', () => { resolve() })
  })

  protocol.handle(SCHEME, (request) => {
    const url = new URL(request.url)
    // Shell-owned documents live in the application bundle and never pass through the Host.
    if (url.hostname === 'shell') return serveWebDocument(request, join(app.getAppPath(),
      url.pathname === '/design-platform.css' ? 'lib/welcome' : 'renderer'))
    if (url.hostname === 'app') {
      if (url.pathname === '/' || url.pathname === '/index.html' || url.pathname.startsWith('/assets/')
        || ['/favicon.svg', '/manifest.webmanifest'].includes(url.pathname)) {
        return serveWebDocument(request, join(resources.dsh, 'node_modules', '@deepseek-ai', 'dsh-web-frontend', 'dist'))
      }
      if (backend.host === undefined || hostUrl === undefined || hostCookie === undefined) {
        return Promise.resolve(new Response(null, { status: 503 }))
      }
      return forwardWebRequest(request, hostUrl, hostCookie)
    }
    return Promise.resolve(new Response(null, { status: 404 }))
  })

  installDesktopDirectoryPicker(() => mainWindow)
  installMicrophonePermissions(session.defaultSession, () => mainWindow?.webContents)
  const shortcuts = installDesktopShortcuts(() => mainWindow, app.getPath('userData'),
    process.platform === 'darwin' ? 'macos' : process.platform === 'win32' ? 'windows' : 'linux', () => { refreshApplicationMenu() }, window => updateOverlays.input(window),
    process.platform === 'linux' ? (window) => { dismissLinuxWindow(window, () => false) } : undefined,
    () => {
      if (!pendingGlobalSettings) return
      scheduleSettingsOpen()
    })
  app.on('will-quit', () => {
    if (settingsOpenTimer !== undefined) clearTimeout(settingsOpenTimer)
    if (settingsVerifyTimer !== undefined) clearTimeout(settingsVerifyTimer)
    shortcuts.dispose()
  })

  ipcMain.handle(DESKTOP_IPC.boot, async (event) => {
    assertDesktopSender(event, ['app'])
    await startup
    if (backend.host === undefined || hostUrl === undefined) throw new Error('Desktop Host is unavailable')
    return { injections, streamBaseUrl: new URL(hostUrl).origin }
  })

  ipcMain.handle(DESKTOP_IPC.bootFailed, (event, message: unknown) => {
    assertDesktopSender(event, ['app'])
    if (event.sender !== mainWindow?.webContents || event.senderFrame !== event.sender.mainFrame) {
      throw new Error('dsh desktop: rejected startup failure from a non-primary frame')
    }
    if (typeof message !== 'string') throw new Error('dsh desktop: startup failure must be text')
    reportFatal(new Error(message), 'web-boot')
  })

  ipcMain.handle(DESKTOP_IPC.browserAcquire, (event, workspace: unknown) => {
    assertProductSender(event)
    return browserGuests.acquire(event.sender, workspace)
  })
  ipcMain.handle(DESKTOP_IPC.browserRelease, (event, lease: unknown) => {
    assertProductSender(event)
    return browserGuests.release(event.sender, lease)
  })

  session.defaultSession.webRequest.onBeforeSendHeaders({ urls: ['ws://127.0.0.1/*', 'wss://127.0.0.1/*'] }, (details, callback) => {
    if (hostUrl === undefined || hostCookie === undefined || details.webContentsId !== mainWindow?.webContents.id) {
      callback({})
      return
    }
    const target = new URL(hostUrl)
    const requested = new URL(details.url)
    if (requested.host !== target.host || requested.protocol !== (target.protocol === 'https:' ? 'wss:' : 'ws:')) { callback({}); return }
    const headers = Object.fromEntries(Object.entries(details.requestHeaders).map(([name, value]) => [name.toLowerCase(), value]))
    if (headers.origin !== 'dsh-app://app') { callback({ cancel: true }); return }
    callback({ requestHeaders: { ...headers, origin: target.origin, cookie: hostCookie, 'sec-fetch-site': 'same-origin' } })
  })

  const assertMainApplication = (event: IpcMainInvokeEvent): BrowserWindow => {
    const owner = mainWindow
    if (owner === undefined || event.sender !== owner.webContents || event.senderFrame !== owner.webContents.mainFrame
      || !event.senderFrame.url.startsWith('dsh-app://app/')) throw new Error('Rejected Platform command')
    return owner
  }
  installFileActions(assertMainApplication, () => hostUrl)
  ipcMain.on(PLATFORM_IPC.bootstrap, (event) => {
    try { event.returnValue = platformView.bootstrap(event) }
    catch { event.returnValue = null }
  })
  ipcMain.handle(PLATFORM_IPC.open, (event, page: unknown, bounds: unknown) => {
    const owner = assertMainApplication(event)
    if (page !== 'usage' && page !== 'top-up') throw new Error('Invalid Platform page')
    return platformView.open(owner, page, platformBounds(bounds))
  })
  ipcMain.handle(PLATFORM_IPC.bounds, (event, bounds: unknown) => {
    assertMainApplication(event)
    platformView.setBounds(platformBounds(bounds))
  })
  ipcMain.handle(PLATFORM_IPC.close, (event) => { assertMainApplication(event); platformView.close() })
  // Only the main window may synchronize its palette with the native material.
  ipcMain.on(DESKTOP_IPC.nativeThemeSet, (event, source: unknown) => {
    if (mainWindow === undefined || event.sender !== mainWindow.webContents
      || event.senderFrame !== mainWindow.webContents.mainFrame
      || !event.senderFrame.url.startsWith(`${SCHEME}://app/`)) return
    if (source !== 'light' && source !== 'dark' && source !== 'system') return
    nativeTheme.themeSource = source
  })
  ipcMain.handle(DESKTOP_IPC.localeBootstrap, async (event) => {
    if (event.sender !== mainWindow?.webContents || event.senderFrame !== mainWindow.webContents.mainFrame
      || new URL(event.senderFrame.url).origin !== new URL(applicationUrl).origin) {
      throw new Error('desktop welcome: rejected locale request from an unowned frame')
    }
    if (welcomeBackend === undefined) throw new Error('desktop welcome: backend unavailable')
    return { languages: systemLanguages, preference: await welcomeBackend.readLocalePreference() }
  })
  ipcMain.on(DESKTOP_IPC.localeChanged, (event, next: unknown) => {
    const window = mainWindow
    if (window === undefined || event.sender !== window.webContents || event.senderFrame !== window.webContents.mainFrame
      || typeof next !== 'string') return
    const current = resolveDesktopStartupLocale(next, systemLanguages)
    writeDesktopLocaleCache(app.getPath('userData'), current.id)
    if (current.id === locale.id) return
    locale = current
    platformView.notifyLocaleChanged()
    windowsLanguage = locale.id
    refreshApplicationMenu()
  })
  ipcMain.handle(DESKTOP_IPC.updatesChannelGet, (event) => {
    assertProductSender(event)
    return channelState
  })
  let channelRequests = 0
  const changeChannel = async (channel: unknown, unlock: boolean): Promise<DesktopChannelChangeResult> => {
    if (!isDesktopUpdateChannel(channel)) throw new Error('desktop update: unsupported channel')
    if (channelState === undefined) throw new Error('desktop update: settings are not initialized')
    if (channel === 'nightly' && !channelState.unlocked && !unlock) {
      throw new Error('desktop update: nightly requires explicit confirmation')
    }
    channelRequests++
    publishChannel({ ...channelState, changing: true })
    try {
      const kind = await updates.switchChannel(channel, async () => {
        try {
          const unlocked = channelState?.unlocked === true || unlock
          await channelSettings.save(channel, unlocked)
          configVersion = '1'
          if (channelState !== undefined) channelState = { ...channelState, unlocked }
        } catch (error) {
          if (channelSaveFailure(error) === 'uncertain') {
            configVersion = '0'
            updates.suspendConfiguration('desktop update: settings save outcome is unknown')
            publishChannel({
              channel: updates.selectedChannel,
              unlocked: channelState?.unlocked ?? false,
              changing: true,
              error: 'read',
            })
          }
          throw error
        }
      })
      if (kind === 'applied') void mandatoryPolicy?.check('channel-change', true).catch((error: unknown) => { console.error(error) })
      return {
        kind,
        state: publishChannel({
          channel: updates.selectedChannel,
          unlocked: channelState.unlocked,
          changing: --channelRequests > 0,
        }),
      }
    } catch (error) {
      console.error('desktop update: channel change failed', error)
      const state = publishChannel({ ...channelState, changing: --channelRequests > 0,
        ...(updates.configurationFailure === 'cleanup' ? { error: 'cleanup' as const } : {}) })
      return { kind: 'failed', state, reason: channelSaveFailure(error) }
    }
  }
  ipcMain.handle(DESKTOP_IPC.updatesChannelSet, (event, channel: unknown) => {
    assertProductSender(event)
    return changeChannel(channel, false)
  })
  ipcMain.handle(DESKTOP_IPC.updatesChannelUnlock, (event) => {
    assertProductSender(event)
    return changeChannel('nightly', true)
  })
  ipcMain.handle(DESKTOP_IPC.updatesStatus, (event) => {
    assertProductSender(event)
    return updatePresentation(updates.state)
  })
  ipcMain.handle(DESKTOP_IPC.deviceInfo, (event) => {
    assertProductSender(event)
    return readDeviceInfo()
  })
  ipcMain.handle(DESKTOP_IPC.onboardingApiKey, async (event) => {
    assertProductSender(event)
    return (await readWelcomeState()).hasApiKey
  })
  const fromProductDocument = (event: IpcMainEvent): boolean => {
    const window = mainWindow
    return window !== undefined && !window.isDestroyed() && event.sender === window.webContents
      && event.senderFrame === window.webContents.mainFrame && event.senderFrame.url.startsWith(`${SCHEME}://app/`)
  }
  ipcMain.on(DESKTOP_IPC.onboardingActive, (event, active: unknown) => {
    const window = mainWindow
    if (window === undefined || !fromProductDocument(event) || typeof active !== 'boolean') return
    window.setMinimumSize(active ? 960 : 520, 600)
    if (active) {
      const { width, height } = window.getBounds()
      if (width < 960) window.setSize(960, height)
    }
  })
  ipcMain.on(DESKTOP_IPC.sharedTextureImported, (event, id: unknown, result: unknown) => {
    if (fromProductDocument(event) && typeof id === 'number') textures.rendererImported(id, result)
  })
  ipcMain.on(DESKTOP_IPC.sharedTextureReleased, (event, id: unknown) => {
    if (fromProductDocument(event) && typeof id === 'number') textures.rendererReleased(id)
  })
  ipcMain.handle(DESKTOP_IPC.updatesOpen, async (event) => {
    assertProductSender(event)
    await openUpdatePrompt()
  })

  let configurationPrompt: Promise<void> | undefined
  const showConfigurationError = (): Promise<void> => {
    configurationPrompt ??= Promise.resolve().then(async () => {
      while (channelState?.error !== undefined) {
        const result = await ordinaryMessageBox({ type: 'error', title: locale.messages.updateFailedTitle,
          message: configurationMessage(channelState.error, locale.messages),
          ...{ detail: channelSettings.path,
            buttons: [locale.messages.updateReloadSettings, locale.messages.updateShowSettingsFile, locale.messages.updateClose],
            defaultId: 0, cancelId: 2,
            keepOpenAction: { index: 1, run: () => { shell.showItemInFolder(channelSettings.path) } },
            action: { index: 0, run: async () => {
              if (channelRequests > 0 || channelState === undefined) return false
              channelRequests++
              publishChannel({ ...channelState, changing: true })
              try {
                const loaded = await channelSettings.load()
                if (loaded.kind === 'error') {
                  configVersion = '0'
                  publishChannel({ ...channelState, changing: true, error: configurationFailure(loaded.error) })
                  return false
                }
                configVersion = loaded.configVersion
                channelState = { ...channelState, unlocked: loaded.unlocked }
                await updates.switchChannel(loaded.channel, async () => {})
                publishChannel({
                  channel: updates.selectedChannel,
                  unlocked: loaded.unlocked,
                  changing: true,
                })
                return true
              } catch (error) {
                console.error('desktop update: settings reload failed', error)
                publishChannel({ ...channelState,
                  ...(updates.configurationFailure === 'cleanup' ? { error: 'cleanup' as const } : {}) })
                return false
              } finally {
                publishChannel({ ...channelState, changing: --channelRequests > 0 })
              }
            } } },
        }, mandatoryUI?.confirmationWindow ?? currentDialogWindow())
        if (result.response !== 0) return
      }
    }).finally(() => { configurationPrompt = undefined })
    return configurationPrompt
  }

  let promptOperation: Promise<void> | undefined
  let policyAuthenticationQueued = false
  /** Present check results only while their captured channel revision remains current. */
  const openUpdatePrompt = (manual = false): Promise<void> => {
    if (!updates.selfUpdateEnabled) return Promise.resolve()
    if (channelState?.error !== undefined) {
      return showConfigurationError()
    }
    if (authenticationOperation !== undefined) {
      policyAuth?.focus(); updateDialog.focus()
    }
    if (!isMandatory() && (updates.state.phase === 'downloading' || updates.state.phase === 'verifying')) {
      if (updateDialog.isOpen) {
        updateDialog.focus()
        return Promise.resolve()
      }
      const options = { type: 'info' as const, title: locale.messages.updateCheckTitle,
        message: updates.state.phase === 'downloading' ? locale.messages.updateDownloadInProgress : locale.messages.updateVerifying,
        detail: updates.state.phase === 'downloading' ? locale.messages.updateDownloadDetail : '', buttons: [locale.messages.updateClose], cancelId: 0,
      }
      return ordinaryMessageBox(options).then(() => {}).catch(async (error: unknown) => {
        console.error(error)
        try { await dialog.showMessageBox(options) }
        catch (nativeError) { console.error(nativeError) }
      })
    }
    let failedOperation: 'check' | 'download' | 'install' = 'check'
    promptOperation ??= Promise.resolve().then(async () => {
      if (manual) updateJournal?.action('check-requested')
      const joinedPolicyAuthentication = authenticationOperation !== undefined
      if (joinedPolicyAuthentication) await authenticatePolicy()
      if (isMandatory()) {
        mandatoryUI?.focus()
        if (manual) await Promise.all([checkPolicyManually(), updateSchedule.check(true)])
        return
      }
      let controller: AbortController | undefined
      let progress: Promise<unknown> | undefined
      try {
        let state = updates.state
        const revision = updates.revision
        if (manual || state.phase === 'idle' || (state.phase === 'error' && state.failedOperation === 'check')) {
          controller = new AbortController()
          ordinaryDialogs.add(controller)
          const parent = currentDialogWindow()
          progress = parent === undefined ? Promise.resolve() : updateDialog.show(parent, { type: 'info', title: locale.messages.updateCheckTitle,
            message: locale.messages.updateChecking, buttons: [locale.messages.later], cancelId: 0, signal: controller.signal })
          if (!joinedPolicyAuthentication) {
            void checkPolicyManually('deferred').catch((error: unknown) => { console.error(error) })
          }
          state = await updateSchedule.check(true)
        }
        if (revision !== updates.revision) return
        if (isMandatory()) { mandatoryUI?.focus(); return }
        if (state.phase === 'error' && state.failedOperation === 'check') { await showUpdateFailure(state); return }
        if (state.phase === 'idle') {
          await ordinaryMessageBox({ type: 'info', title: locale.messages.updateCheckTitle,
            message: locale.messages.updateCurrent,
            detail: formatDesktopMessage(locale.messages.updateCurrentDetail, { version: app.getVersion() }) })
          return
        }
        if (state.phase === 'ready' || (state.phase === 'error' && state.failedOperation === 'install')) {
          if (state.version !== undefined) {
            failedOperation = 'install'
            await showUpdateFailure(await updates.install(state.version, revision))
          }
          return
        }
        if (state.phase !== 'available' && !(state.phase === 'error' && state.failedOperation === 'download')) return
        if (manual) {
          const result = await ordinaryMessageBox({ title: locale.messages.updateCheckTitle,
            message: formatDesktopMessage(locale.messages.updateAvailable, { version: state.version ?? '' }),
            detail: locale.messages.updateDetail,
            buttons: [locale.messages.updateDownload], cancelId: 1 })
          if (result.response !== 0) return
        }
        if (!isMandatory() && state.version !== undefined) {
          controller?.abort()
          failedOperation = 'download'
          await showUpdateFailure(await downloadUpdate(state.version, revision))
        }
      } finally {
        controller?.abort()
        if (controller !== undefined) ordinaryDialogs.delete(controller)
        await progress
      }
    }).catch((error: unknown) => showUpdateFailure({ phase: 'error', failedOperation,
      message: desktopErrorState(error).message }))
      .finally(() => { promptOperation = undefined; flushQueuedPolicyAuthentication() })
    return promptOperation
  }

  let authenticationOperation: Promise<DesktopPolicyState | undefined> | undefined
  const authenticatePolicy = () => {
    if (authenticationOperation !== undefined) { policyAuth?.focus(); updateDialog.focus() }
    authenticationOperation ??= runPolicyAuthentication().finally(() => { authenticationOperation = undefined })
    return authenticationOperation
  }
  const flushQueuedPolicyAuthentication = (): void => {
    if (!policyAuthenticationQueued || promptOperation !== undefined || authenticationOperation !== undefined
      || isMandatory() || quitting) return
    policyAuthenticationQueued = false
    void authenticatePolicy().catch((error: unknown) => { console.error(error) })
  }
  const queuePolicyAuthentication = (): void => {
    if (!desktopSettings.updates.allowTestAuthPopupWindow) return
    if (authenticationOperation !== undefined) {
      policyAuth?.focus(); updateDialog.focus()
      return
    }
    policyAuthenticationQueued = true
    flushQueuedPolicyAuthentication()
  }
  const runPolicyAuthentication = async () => {
    if (!desktopSettings.updates.allowTestAuthPopupWindow
      || policyAuth === undefined || mandatoryPolicy === undefined || quitting) return undefined
    const parent = mandatoryUI?.confirmationWindow ?? currentDialogWindow()
    if (parent === undefined) return undefined
    const consent = await updateDialog.show(parent, { type: 'info', title: locale.messages.policyLoginTitle,
      message: locale.messages.policyLoginRequired, buttons: [locale.messages.policyLogin, locale.messages.later], cancelId: 1 })
    if (consent.response !== 0 || isQuitting()) return undefined
    const outcome = await policyAuth.login()
    if (isQuitting() || outcome === 'cancelled') return undefined
    if (outcome === 'failed') {
      await updateDialog.show(parent, { type: 'error', title: locale.messages.policyLoginTitle,
        message: locale.messages.policyLoginFailed, buttons: [locale.messages.updateAcknowledge], cancelId: 0 })
      return undefined
    }
    // Drain a pre-login request before asking the server to evaluate the new cookies.
    await mandatoryPolicy.check('login-return')
    if (isQuitting()) return undefined
    return mandatoryPolicy.check('login-return', true)
  }

  const checkPolicyManually = async (authentication: 'immediate' | 'deferred' = 'immediate') => {
    if (authenticationOperation !== undefined) return authenticatePolicy()
    const policy = await mandatoryPolicy?.check('manual', true)
    if (policy?.error !== 'authentication-required' || !desktopSettings.updates.allowTestAuthPopupWindow) return policy
    if (authentication === 'immediate') return authenticatePolicy()
    queuePolicyAuthentication()
    return policy
  }

  const automaticCheck = (): void => {
    if (!quitting) void mandatoryPolicy?.check('foreground-or-resume').catch((error: unknown) => { console.error(error) })
    if (updates.selfUpdateEnabled && !quitting) void updateSchedule.check().catch((error: unknown) => { console.error(error) })
  }
  powerMonitor.on('resume', automaticCheck)
  app.on('will-quit', () => {
    updateSchedule.dispose()
    powerMonitor.off('resume', automaticCheck)
    updates.dispose()
  })

  const applicationIconPath = development ? join(app.getAppPath(), 'resources', 'icon-windows.png')
    : join(process.resourcesPath, 'icon.png')
  app.setAboutPanelOptions({
    applicationName: DESKTOP_PRODUCT_NAME,
    applicationVersion: app.getVersion(),
    // The release has no separate build number; omit Electron's bundle version.
    version: '',
    copyright: '',
    iconPath: applicationIconPath,
  })
  // A custom application menu replaces Electron's default menu, so macOS needs
  // its standard menus and application hide commands declared explicitly.
  // Keep app.name stable: Electron derives its default userData directory from it.
  const darwin = process.platform === 'darwin'
  // A copy of Electron 44's macOS Edit menu that binds Paste and Match Style to Shift+Command+V
  // (#7782) and keeps Electron's Option+Shift+Command+V as a hidden alias.
  const macEditMenu = (messages: DesktopMessages): MenuItemConstructorOptions => ({ role: 'editMenu', submenu: [
    { role: 'undo' },
    { role: 'redo' },
    { type: 'separator' },
    { role: 'cut' },
    { role: 'copy' },
    { role: 'paste' },
    { role: 'pasteAndMatchStyle', accelerator: 'Shift+Command+V' },
    { role: 'pasteAndMatchStyle', accelerator: 'Option+Shift+Command+V', visible: false, acceleratorWorksWhenHidden: true },
    { role: 'delete' },
    { role: 'selectAll' },
    { type: 'separator' },
    { label: messages.substitutionsMenu, submenu: [
      { role: 'showSubstitutions' },
      { type: 'separator' },
      { role: 'toggleSmartQuotes' },
      { role: 'toggleSmartDashes' },
      { role: 'toggleTextReplacement' },
    ] },
    { label: messages.speechMenu, submenu: [{ role: 'startSpeaking' }, { role: 'stopSpeaking' }] },
  ] })
  const platformMenus = (): MenuItemConstructorOptions[] => darwin
    ? [shortcuts.fileMenu(currentDesktopLocale().messages), macEditMenu(currentDesktopLocale().messages), { role: 'windowMenu' }]
    : [{ role: 'editMenu' }]
  const hideCommands: MenuItemConstructorOptions[] = darwin
    ? [{ role: 'hide', label: currentDesktopLocale().messages.hideApplication },
      { role: 'hideOthers', label: currentDesktopLocale().messages.hideOtherApplications },
      { role: 'unhide', label: currentDesktopLocale().messages.showAllApplications }, { type: 'separator' }]
    : []
  const quitMenuItem = (): MenuItemConstructorOptions => {
    const { messages } = currentDesktopLocale()
    switch (process.platform) {
      case 'linux': return { role: 'quit', label: messages.quitApplication, accelerator: 'Ctrl+Q' }
      case 'darwin': return { role: 'quit', label: messages.quitApplication }
      case 'win32': return { role: 'quit', label: messages.exitApplication }
      default: return { role: 'quit' }
    }
  }
  /** Menu-only project lifecycle entry; the welcome page has no project to close. */
  const projectCloseMenuItems = (): MenuItemConstructorOptions[] => {
    if (!enteredWorkspace || profileSelection.project === undefined) return []
    return [{
      id: 'dsh-project-close',
      label: currentDesktopLocale().messages.closeProjectMenu,
      enabled: !isMandatory(),
      accelerator: 'CmdOrCtrl+Shift+W',
      click: () => { void closeProjectFromWorkspace() },
    }]
  }
  /** Leave an active project first, then run a New/Open Project picker from the Application menu. */
  const leaveProjectForProjectPicker = async (action: () => Promise<void>): Promise<void> => {
    if (enteredWorkspace) {
      await closeProjectFromWorkspace()
      if (profileSelection.project !== undefined || projectCleanupBlocked || projectWelcomeView.phase !== 'launcher') return
    }
    await action()
  }
  /** Project lifecycle commands at the top of the in-window Application menu. */
  const projectWorkflowItems = (): MenuItemConstructorOptions[] => {
    const messages = currentDesktopLocale().messages
    const project = profileSelection.project
    const baseEnabled = activeProjectOperation === undefined
      && projectCloseRequest === undefined && projectTeardown === undefined
      && !quitting && !shuttingDown && !updateInstallInProgress && !isMandatory()
    const projectPickerEnabled = baseEnabled && (!enteredWorkspace || project !== undefined)
    const workspaceEnabled = baseEnabled && enteredWorkspace && project !== undefined
    return [
      {
        id: 'dsh-project-new',
        label: messages.projectWelcomeNew,
        enabled: projectPickerEnabled,
        click: () => { void leaveProjectForProjectPicker(createProject) },
      },
      {
        id: 'dsh-project-open',
        label: messages.projectMenuOpen,
        enabled: projectPickerEnabled,
        click: () => { void leaveProjectForProjectPicker(chooseProjectFile) },
      },
      {
        id: 'dsh-project-profile',
        label: formatDesktopMessage(messages.profileMenuLabel, { name: project?.profileName ?? '—' }),
        enabled: workspaceEnabled,
        click: () => { void openProjectProfilesManager().catch((error: unknown) => { console.error(error) }) },
      },
      ...projectCloseMenuItems(),
      { type: 'separator' },
    ]
  }
  const applicationItems = (): MenuItemConstructorOptions[] => [
    process.platform === 'win32' || process.platform === 'linux'
      ? { label: currentDesktopLocale().messages.aboutMenu,
        click: () => { void showAbout().catch((error: unknown) => { console.error(error) }) } }
      : { label: currentDesktopLocale().messages.aboutMenu, role: 'about' },
    { type: 'separator' },
    ...projectWorkflowItems(),
    shortcuts.settingsMenuItem(currentDesktopLocale().messages.settingsMenu,
      enteredWorkspace && !isMandatory(), () => { focusPrimaryWindow() }),
    { type: 'separator' },
    ...(updates.selfUpdateEnabled
      ? [{ label: currentDesktopLocale().messages.checkUpdatesMenu, click: () => { void openUpdatePrompt(true) } }]
      : []),
    ...process.platform === 'darwin' || process.platform === 'win32'
      || (process.platform === 'linux' && app.isPackaged && process.env.APPIMAGE && process.getuid?.() !== 0)
      ? [{ label: currentDesktopLocale().messages.cliCommandMenu, click: () => { void commandManager.show() } }] : [],
    { type: 'separator' },
    ...development ? [
      { label: currentDesktopLocale().messages.reloadPageMenu, role: 'reload' as const },
      { label: currentDesktopLocale().messages.restartAppHostMenu, click: () => {
        if (quitting) return
        app.relaunch({ args: relaunchArguments(process.argv) })
        quitWithoutConfirmation()
      } },
    ] : [],
    { role: 'toggleDevTools', label: currentDesktopLocale().messages.toggleDevToolsMenu },
    { type: 'separator' },
    ...hideCommands,
    quitMenuItem(),
  ]
  const devToolsF12Shortcut: MenuItemConstructorOptions = { role: 'toggleDevTools', visible: false, accelerator: 'F12' }
  const windowsDevToolsShortcuts: MenuItemConstructorOptions[] = [
    { role: 'toggleDevTools', visible: false },
    devToolsF12Shortcut,
  ]
  const refreshApplicationMenu = (): void => {
    const items = (): MenuItemConstructorOptions[] => {
      if (process.platform === 'win32') {
        // The hidden item registers the project-close acceleration while the visible copy lives in the caption menu.
        return [...windowsDevToolsShortcuts,
          ...projectCloseMenuItems().map(item => ({ ...item, visible: false, acceleratorWorksWhenHidden: true }))]
      }
      // The hidden Quit menu item registers Ctrl+Q for the custom Linux caption.
      if (process.platform === 'linux') return [...windowsDevToolsShortcuts, { ...quitMenuItem(), visible: false }]
      return [{
        label: darwin ? app.name : currentDesktopLocale().messages.application,
        submenu: [...applicationItems(), devToolsF12Shortcut],
      }, ...platformMenus()]
    }
    Menu.setApplicationMenu(Menu.buildFromTemplate(items()))
    tray?.relabel()
  }
  refreshApplicationMenu()
  const trayIconPath = development ? join(app.getAppPath(), 'resources', 'tray-windows.ico') : join(process.resourcesPath, 'tray.ico')
  const createDesktopTray = (): void => {
    // The tray is the way back to a hidden window; without it, relaunching the application still focuses it.
    try {
      tray = new DesktopTray({ iconPath: process.platform === 'linux' ? applicationIconPath : trayIconPath, locale: currentDesktopLocale,
        open: () => { focusPrimaryWindow() }, quit: () => { app.quit() },
        hotReload: () => { void restartCurrentHost().catch((error: unknown) => { console.error(error) }) },
        canHotReload: () => canRestartCurrentHost(),
        quitAndRestart: () => { relaunchOnNextQuit = true; app.quit() } })
    } catch (error) { console.warn('desktop tray: unavailable', error) }
  }
  if (process.platform === 'win32' || (process.platform === 'linux' && desktopSettings.linuxTrayEnabled && await hasLinuxTrayHost())) createDesktopTray()
  const backgroundNotice = process.platform === 'win32'
    ? new DesktopBackgroundNotice({ markerPath: join(app.getPath('userData'), 'background-close-confirmed'),
      locale: () => locale, show: ordinaryMessageBox, focus: () => { updateDialog.focus() } })
    : undefined
  const quitConfirmation = new DesktopQuitConfirmation({
    locale: () => locale,
    inspect: () => backend.host?.inspectQuit(),
    show: (options) => {
      const owner = process.platform === 'linux' ? currentDialogWindow() : undefined
      if (owner && !owner.isDestroyed() && owner.isVisible() && !owner.isMinimized()) {
        return dialog.showMessageBox(owner, options)
      }
      return dialog.showMessageBox(options)
    },
    // macOS raises the open alert with the application; Electron exposes no handle to the Windows task
    // dialog, so a repeated request there only joins the open decision.
    focus: () => { if (process.platform === 'darwin') app.focus({ steal: true }) },
    // The task dialog draws its main icon at the system icon size; the multi-size ICO yields that
    // size directly, where the 1024 px PNG would be scaled down by GDI.
    ...(process.platform === 'win32' ? { icon: nativeImage.createFromPath(trayIconPath) } : {}),
    // Resize before GTK draws its 48 px message icon to avoid bilinear scaling from the full PNG.
    ...(process.platform === 'linux' ? { icon: nativeImage.createFromPath(applicationIconPath).resize({ width: 48, height: 48 }) } : {}),
  })

  /** The project a close action may target right now; a call keeps the checks out of control-flow narrowing. */
  const closeProjectTarget = (): ProjectHostContext | undefined => {
    if (projectStopped() || recovery.active || isMandatory() || !enteredWorkspace) return undefined
    if (activeProjectOperation !== undefined) return undefined
    return profileSelection.project
  }
  closeProjectFromWorkspace = async (): Promise<void> => {
    if (projectCloseRequest !== undefined) return projectCloseRequest
    if (closeProjectTarget() === undefined) return
    const close = (async () => {
      const copy = {
        title: locale.messages.closeProjectTitle,
        confirm: locale.messages.closeProjectConfirm,
        cancel: locale.messages.cancel,
        activeTasks: locale.messages.closeProjectActiveTasks,
        scheduledTasks: locale.messages.closeProjectScheduledTasks,
        activeAndScheduledTasks: locale.messages.closeProjectActiveAndScheduledTasks,
      }
      if (!await quitConfirmation.confirm(copy)) return
      if (closeProjectTarget() === undefined) return
      const manifestPath = profileSelection.project?.manifestPath
      const stopFailure = await stopProjectHost()
      projectCleanupBlocked = stopFailure !== undefined
      if (projectStopped()) return
      enteredWorkspace = false
      projectWelcomeShown = true
      pendingGlobalSettings = false
      if (settingsOpenTimer !== undefined) { clearTimeout(settingsOpenTimer); settingsOpenTimer = undefined }
      if (settingsVerifyTimer !== undefined) { clearTimeout(settingsVerifyTimer); settingsVerifyTimer = undefined }
      refreshApplicationMenu()
      if (stopFailure !== undefined) {
        await showProjectWelcome({ view: projectStopFailureView('open', manifestPath, stopFailure), reload: true })
        return
      }
      await showProjectWelcome({ reload: true })
    })().catch((error: unknown) => {
      console.error('desktop project welcome: closing the project failed', error)
      reportFatal(error, 'renderer')
    }).finally(() => { if (projectCloseRequest === close) projectCloseRequest = undefined })
    projectCloseRequest = close
    return close
  }

  /** Whether the tray's Hot Reload action may restart a ready Host without competing with another operation. */
  function canRestartCurrentHost(): boolean {
    return backend.state.phase === 'ready'
      && activeProjectOperation === undefined && projectCloseRequest === undefined && projectTeardown === undefined
      && !quitting && !shuttingDown && !updateInstallInProgress && !isMandatory()
  }

  /**
   * Restart the Host for the current project (using its selected profile) or for the global profile.
   * A project keeps its window and returns through the ordinary project-open transition, so a failure still
   * lands on the actionable welcome error view rather than a fatal process exit.
   */
  const restartCurrentHost = async (): Promise<void> => {
    if (!canRestartCurrentHost()) return
    const project = profileSelection.project
    if (project === undefined) {
      try {
        await backend.stop()
      } catch (error) {
        reportFatal(error, 'host')
        return
      }
      if (quitting || shuttingDown) return
      clearProjectHostState()
      await startDefaultDesktop().catch(() => undefined)
      return
    }
    const manifestPath = project.manifestPath
    const stopFailure = await stopProjectHost()
    projectCleanupBlocked = stopFailure !== undefined
    if (quitting || shuttingDown) return
    if (stopFailure !== undefined) {
      await showProjectWelcome({ view: projectStopFailureView('open', manifestPath, stopFailure), reload: true })
      return
    }
    // The next project-open transition reads the persisted selection again and prepares that profile.
    enteredWorkspace = false
    beginProjectOperation('open', manifestPath)
  }

  if (process.platform === 'win32' || process.platform === 'linux') {
    ipcMain.handle(DESKTOP_IPC.windowsMenu, (event, name: unknown, x: unknown, y: unknown) => {
      assertDesktopSender(event, ['app'])
      if (mainWindow === undefined || event.sender !== mainWindow.webContents
        || event.senderFrame !== mainWindow.webContents.mainFrame) throw new Error('desktop menu: rejected sender')
      if ((name !== 'application' && name !== 'edit' && !(name === 'terminal' && process.platform === 'linux'))
        || typeof x !== 'number' || typeof y !== 'number' || !Number.isFinite(x) || !Number.isFinite(y)
        || x < 0 || y < 0 || x > 100_000 || y > 100_000) throw new Error('desktop menu: invalid popup request')
      const window = mainWindow
      // Editor-owned history listens to key events rather than Chromium's native undo stack.
      const editItem = (label: string, keyCode: string, modifiers: Array<'control'>, accelerator?: string): MenuItemConstructorOptions => ({
        label,
        ...(accelerator === undefined ? {} : { accelerator }),
        click: () => {
          shortcuts.sendEditingKey(keyCode, modifiers)
        },
      })
      const { messages } = currentDesktopLocale()
      let items: MenuItemConstructorOptions[]
      if (name === 'application') items = applicationItems()
      else if (name === 'terminal') {
        // Synthetic editing keys can send control characters to the foreground process.
        items = [
          { role: 'copy', label: messages.copy },
          { role: 'paste', label: messages.paste },
          { label: messages.selectAll, click: () => { window.webContents.send(DESKTOP_IPC.terminalSelectAll) } },
        ]
      } else items = [
        editItem(messages.undo, 'Z', ['control'], 'Ctrl+Z'),
        editItem(messages.redo, 'Y', ['control'], 'Ctrl+Y'),
        { type: 'separator' },
        editItem(messages.cut, 'X', ['control'], 'Ctrl+X'),
        process.platform === 'linux'
          ? { role: 'copy', label: messages.copy, accelerator: 'Ctrl+C' }
          : editItem(messages.copy, 'C', ['control'], 'Ctrl+C'),
        editItem(messages.paste, 'V', ['control'], 'Ctrl+V'),
        editItem(messages.delete, 'Delete', []),
        { type: 'separator' },
        editItem(messages.selectAll, 'A', ['control'], 'Ctrl+A'),
      ]
      const zoom = mainWindow.webContents.getZoomFactor()
      return new Promise<void>((resolve) => {
        Menu.buildFromTemplate(items).popup({ window, x: Math.round(x * zoom), y: Math.round(y * zoom), callback: resolve })
      })
    })
  }
  if (process.platform === 'win32') {
    ipcMain.on(DESKTOP_IPC.windowsAppearance, (event, color: unknown, symbolColor: unknown) => {
      if (mainWindow === undefined || event.sender !== mainWindow.webContents
        || event.senderFrame !== mainWindow.webContents.mainFrame) return
      if (!event.senderFrame.url.startsWith(`${SCHEME}://app/`)) return
      // Document lang starts as English before Host locale bootstrap; only localeChanged owns shell language.
      // Empty colors precede client stylesheet installation; only CSS color values cross IPC.
      const validColor = (value: unknown): value is string => typeof value === 'string'
        && /^(?:#[\da-f]{3,8}|rgba?\([\d.,%\s]+\))$/iu.test(value)
      if (validColor(color) && validColor(symbolColor)) mainWindow.setTitleBarOverlay({ color, symbolColor })
    })
  }

  const hideMainWindow = (window: BrowserWindow): void => {
    if (process.platform === 'darwin' && window.isFullScreen()) {
      // Hiding a fullscreen window leaves an empty black space; leave fullscreen first.
      window.once('leave-full-screen', () => { if (!window.isDestroyed()) window.hide() })
      window.setFullScreen(false)
    } else {
      window.hide()
    }
  }
  const pendingLinuxCloses = new WeakMap<BrowserWindow, symbol>()
  const linuxCloseAllowed = (businessClose: () => boolean): boolean =>
    quitting || shellInstallerOwnsQuit || sessionEnding || recovery.active || businessClose()
  const dismissLinuxWindow = (window: BrowserWindow, businessClose: () => boolean): void => {
    if (linuxCloseAllowed(businessClose) || window.isDestroyed()) return
    if (updateDialog.isOpen) { updateDialog.focus(); return }
    if (!desktopSettings.linuxTrayEnabled) { window.minimize(); return }
    if (pendingLinuxCloses.has(window)) return
    const request = Symbol()
    pendingLinuxCloses.set(window, request)
    void (async () => {
      if (tray === undefined && await hasLinuxTrayHost()) {
        if (pendingLinuxCloses.get(window) !== request) return
        if (!linuxCloseAllowed(businessClose) && !window.isDestroyed()) createDesktopTray()
      }
      const registered = tray !== undefined && await hasLinuxTrayItem()
      if (pendingLinuxCloses.get(window) !== request) return
      pendingLinuxCloses.delete(window)
      if (linuxCloseAllowed(businessClose) || window.isDestroyed()) return
      if (updateDialog.isOpen) { updateDialog.focus(); return }
      if (registered) window.hide()
      else window.minimize()
    })()
  }
  const bindLinuxClose = (window: BrowserWindow, businessClose: () => boolean): void => {
    window.on('close', (event) => {
      if (linuxCloseAllowed(businessClose)) return
      event.preventDefault()
      if (updateDialog.isOpen) { updateDialog.focus(); return }
      app.quit()
    })
    const caption = (event: Electron.IpcMainEvent, action: unknown): void => {
      if (linuxCloseAllowed(businessClose) || window.isDestroyed() || event.sender !== window.webContents
        || event.senderFrame !== window.webContents.mainFrame) return
      if (action === 'maximize' && window === mainWindow) {
        if (window.isMaximized()) window.unmaximize()
        else window.maximize()
        return
      }
      if (action === 'minimize') { window.minimize(); return }
      if (action === 'dismiss') dismissLinuxWindow(window, businessClose)
    }
    ipcMain.on(DESKTOP_IPC.linuxCaption, caption)
    window.once('closed', () => { ipcMain.removeListener(DESKTOP_IPC.linuxCaption, caption) })
  }
  const createMainWindow = (): BrowserWindow => {
    const window = createWindow(appPreload, false, true, [`--dsh-shell-locale=${locale.id}`])
    mainWindow = window
    browserGuests.bind(window, (guest, name) => shortcuts.attachGuest(window, guest, name))
    shortcuts.attach(window)
    window.on('focus', automaticCheck)
    // Linux separates the caption button from compositor close requests.
    if (process.platform === 'linux') bindLinuxClose(window, () => false)
    else window.on('close', (event) => {
      if (quitting || shellInstallerOwnsQuit || sessionEnding) return
      event.preventDefault()
      if (updateDialog.isOpen) { updateDialog.focus(); return }
      const hide = (): void => {
        if (!quitting && !shellInstallerOwnsQuit && !sessionEnding && !window.isDestroyed()) hideMainWindow(window)
      }
      if (backgroundNotice === undefined) hide()
      else backgroundNotice.close(hide)
    })
    if (process.platform === 'win32') {
      // Shutdown, restart, and log-off must not wait on a confirmation. query-session-end is only a
      // question that another application can veto without any follow-up message, so it does not count.
      window.on('session-end', () => { sessionEnding = true })
    } else {
      // The macOS power-off notification arrives before the terminate request; a cancelled shutdown
      // leaves the process running, and user attention on the window shows the session continues.
      window.on('focus', () => { sessionEnding = false })
      window.on('show', () => { sessionEnding = false })
    }
    window.on('closed', () => {
      if (mainWindow !== window) return
      mainWindow = undefined
      void textures.reset().catch((error: unknown) => { console.error('Shared texture cleanup failed', error) })
    })
    window.webContents.on('console-message', (details) => {
      if (details.level !== 'error') return
      rendererConsole.push(`${details.sourceId}:${String(details.lineNumber)} ${details.message}`)
    })
    window.webContents.on('did-fail-load', (_event, code, description, url, isMainFrame) => {
      if (isMainFrame && code !== -3 && !quitting && !window.isDestroyed()) {
        reportFatal(new Error(`Desktop page failed to load: ${url} (${String(code)}: ${description})`), 'renderer')
      }
    })
    window.webContents.on('preload-error', (_event, _path, error) => {
      if (!quitting && !window.isDestroyed()) reportFatal(error, 'renderer')
    })
    // Only a committed cross-document navigation replaces the document; cancelled, intercepted, and same-document
    // navigations keep its textures.
    window.webContents.on('did-navigate', () => {
      void textures.reset().catch((error: unknown) => { console.error('Shared texture cleanup after navigation failed', error) })
    })
    window.webContents.on('render-process-gone', (_event, details) => {
      void textures.reset().catch((error: unknown) => { console.error('Shared texture cleanup failed', error) })
      navigation = undefined
      if (!quitting && !window.isDestroyed() && details.reason !== 'clean-exit') {
        reportFatal(new Error(`Desktop renderer exited: ${details.reason}`), 'renderer')
      }
    })
    return window
  }
  const enterWorkspace = async ({ activate = true, cancel }: {
    activate?: boolean
    /** Aborts the entry while its page load is still pending; nothing is committed afterwards. */
    cancel?: () => boolean
  } = {}): Promise<void> => {
    if (quitting || cancel?.()) return
    const window = mainWindow ?? createMainWindow()
    await navigateMain(applicationUrl)
    if (isQuitting() || recovery.active || window.isDestroyed() || cancel?.()) return
    if (process.platform === 'win32') window.setBackgroundColor(chromeFallbackFill())
    if (activate) window.show()
    else window.showInactive()
    const wasInWorkspace = enteredWorkspace
    enteredWorkspace = true
    projectWelcomeShown = false
    if (!wasInWorkspace) refreshApplicationMenu()
    if (welcomeWindow !== undefined) {
      welcomeWindow.close()
      window.webContents.send(DESKTOP_IPC.enterWorkspace)
    }
    welcomeWindow = undefined
    if (pendingGlobalSettings) scheduleSettingsOpen()
    if (raiseAfterUpdate) {
      raiseAfterUpdate = false
      window.moveTop()
      window.focus()
    }
    if (activate && development && process.env.DSH_DESKTOP_OPEN_DEVTOOLS !== '0') {
      window.webContents.openDevTools({ mode: 'detach' })
    }
  }
  let openingWelcome: Promise<void> | undefined
  const showWelcome = (cancel?: () => boolean): Promise<void> => {
    if (quitting || cancel?.()) return Promise.resolve()
    projectWelcomeShown = false
    if (welcomeWindow !== undefined && !welcomeWindow.isDestroyed()) {
      if (!welcomeWindow.isVisible()) void track('auth_page_view', {})
      welcomeWindow.show()
      welcomeWindow.focus()
      return Promise.resolve()
    }
    openingWelcome ??= (async () => {
      welcomeWindow = await openWelcomeWindow(locale, {
        analytics: track,
        analyticsEnabled: () => Promise.resolve(analyticsEnabled),
        takeNotice: () => {
          const notice = pendingWelcomeNotice
          pendingWelcomeNotice = undefined
          return Promise.resolve(notice)
        },
        startSignIn: async () => {
          if (welcomeBackend === undefined) throw new Error('desktop welcome: backend unavailable')
          return welcomeBackend.account.start(desktopClientMetadata(locale.id))
        },
        cancelSignIn: async (id) => {
          if (welcomeBackend === undefined) throw new Error('desktop welcome: backend unavailable')
          return welcomeBackend.account.cancel(id)
        },
        copySignInLink: async (id) => {
          const state = await welcomeBackend?.account.state()
          if (state?.attempt?.id !== id || state.attempt.phase !== 'waiting-browser' || state.attempt.authorizeUrl === undefined) {
            throw new Error('desktop welcome: login link is unavailable')
          }
          await clipboard.writeText(platformLoginUrl(state.attempt.authorizeUrl))
        },
        saveApiKey: async (apiKey) => {
          if (backend.host === undefined || welcomeBackend === undefined) return { ok: false }
          const saved = await welcomeBackend.save(apiKey)
          if (!saved.ok) return saved
          await enterWorkspace()
          return { ok: true }
        },
        skip: enterWorkspace,
      })
      const window = welcomeWindow
      if (process.platform === 'linux') bindLinuxClose(window, () => enteredWorkspace)
      window.once('closed', () => {
        void welcomeBackend?.account.state().then((state) => {
          if (state.attempt !== null && !enteredWorkspace) return welcomeBackend?.account.cancel(state.attempt.id)
          return undefined
        }).catch(() => undefined)
      })
      window.once('closed', () => {
        if (welcomeWindow === window) welcomeWindow = undefined
        if (enteredWorkspace || recovery.active || projectWelcomeShown || cancelledWelcomeWindows.has(window)
          || (process.platform === 'linux' && (quitting || shellInstallerOwnsQuit || sessionEnding))) return
        // Nothing runs before the workspace opens. macOS keeps the Dock convention and drops the
        // unused main window so the next activation rebuilds the welcome; elsewhere the close quits.
        if (process.platform === 'darwin') mainWindow?.destroy()
        else app.quit()
      })
      if (isQuitting() || recovery.active || enteredWorkspace || cancel?.()) {
        cancelledWelcomeWindows.add(window)
        window.close()
      }
      else mainWindow?.hide()
    })().finally(() => { openingWelcome = undefined })
    return openingWelcome
  }
  const openInitialWindow = async (cancel?: () => boolean): Promise<void> => {
    if (quitting || recovery.active || cancel?.()) return
    const state = await readWelcomeState()
    if (isQuitting() || backend.state.phase !== 'ready' || cancel?.()) return
    applyThemePreference(state.themePreference)
    locale = resolveDesktopStartupLocale(state.localePreference, systemLanguages)
    writeDesktopLocaleCache(app.getPath('userData'), locale.id)
    windowsLanguage = locale.id
    refreshApplicationMenu()
    if (cancel?.()) return
    if (!enteredWorkspace && needsWelcome({ loggedIn: state.loggedIn, hasApiKey: state.hasApiKey })) {
      // A later login must retain its own activation policy instead of replaying startup focus.
      raiseAfterUpdate = false
      await showWelcome(cancel)
    } else {
      await enterWorkspace(cancel === undefined ? {} : { cancel })
    }
  }
  if (process.platform === 'linux' && app.isPackaged && process.env.APPIMAGE) {
    appImageWork = appImageWork.then(async () => {
      if (process.env.APPIMAGE) await installLinuxAppImageEntry(appImageDataHome(), process.env.APPIMAGE, process.resourcesPath)
    }).catch((error: unknown) => {
      console.warn('Could not register the Linux AppImage desktop entry. Check desktop-file-utils (update-desktop-database) and XDG data directory permissions.', error)
    })
    await appImageWork
  } else if (app.isPackaged || process.env.DSH_DESKTOP_DEV_APP === '1') app.setAsDefaultProtocolClient('dsh')

  focusPrimaryWindow = (secondLaunch = false) => {
    if (quitting) return
    if (isMandatory()) {
      if (mainWindow) pendingLinuxCloses.delete(mainWindow)
      mandatoryUI?.focus()
      return
    }
    const window = welcomeWindow ?? mainWindow
    if (window === undefined || window.isDestroyed()) {
      try { createMainWindow() } catch (error) { reportFatal(error, 'main'); return }
      let resume: Promise<void>
      if (backend.state.phase === 'ready') resume = openInitialWindow()
      else if (projectWelcomeShown) resume = showProjectWelcome()
      else resume = navigateMain(applicationUrl)
      void resume.catch((error: unknown) => { reportFatal(error, 'main') })
      return
    }
    // Startup and sign-out select the visible window before activation may reveal the workspace.
    if (window === mainWindow && !enteredWorkspace && !projectWelcomeShown) return
    pendingLinuxCloses.delete(window)
    if (window.isMinimized()) window.restore()
    else if (secondLaunch && process.platform === 'linux' && app.commandLine.getSwitchValue('ozone-platform') === 'wayland'
      && window.isVisible() && !window.isFocused()) {
      // On Ubuntu Wayland, Electron 44.11.5 reports "wayland" here even without an explicit platform flag.
      // A compositor-minimized Wayland surface can still report isMinimized() === false.
      window.hide()
    }
    window.show()
    window.focus()
  }

  app.on('open-url', (event, url) => {
    event.preventDefault()
    if (url === 'dsh://open' || url === 'dsh://open/') focusPrimaryWindow()
  })

  app.on('activate', (_event, hasVisibleWindows) => {
    if (!hasVisibleWindows) focusPrimaryWindow()
  })
  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit()
  })
  if (process.platform !== 'win32') powerMonitor.on('shutdown', () => { sessionEnding = true })
  const finishQuit = (): void => {
    const relaunchAfterCleanup = relaunchOnNextQuit
    relaunchOnNextQuit = false
    quitting = true
    shuttingDown = true
    // Pending preparation must not delay the quit: stop() will wait only for the cancelled start to observe it.
    activeProjectOperation?.abort.abort()
    updateJournal?.action('quit-requested')
    quitConfirmation.dispose()
    backgroundNotice?.dispose()
    tray?.dispose()
    stopAccount?.()
    if (welcomeWindow !== undefined && !welcomeWindow.isDestroyed()) welcomeWindow.hide()
    if (mainWindow !== undefined && !mainWindow.isDestroyed()) mainWindow.hide()
    updateSchedule.dispose()
    updateDialog.dispose()
    mandatoryUI?.dispose()
    void Promise.all([stopOperationReports(), Promise.resolve(mandatoryPolicy?.dispose()).then(() => policyAuth?.dispose()),
      backend.close().then(async () => { await operationJournal?.drain(500) }, async (error: unknown) => {
        await operationJournal?.drain(500)
        throw error
      }),
      platformView.dispose(),
      disposeFileDrag(),
    ].map(cleanup => cleanup.catch((error: unknown) => { console.error(error) })))
      .then(() => {
        if (relaunchAfterCleanup) app.relaunch({ args: relaunchArguments(process.argv) })
        app.quit()
      })
  }
  app.on('before-quit', (event) => {
    if (shellInstallerOwnsQuit) {
      shuttingDown = true
      quitConfirmation.dispose()
      backgroundNotice?.dispose()
      updateJournal?.action('quit-requested')
      tray?.dispose()
      updateDialog.dispose()
      mandatoryUI?.dispose()
      // Installation preparation already awaited Platform storage cleanup.
      void platformView.dispose().catch((error: unknown) => { console.error(error) })
      return
    }
    if (quitting) return
    event.preventDefault()
    if (skipQuitConfirmation || sessionEnding) { finishQuit(); return }
    void quitConfirmation.confirm().then((approved) => {
      if (quitting || shellInstallerOwnsQuit) return
      if (approved) { finishQuit(); return }
      relaunchOnNextQuit = false
      // Keep a live Linux welcome window hidden or minimized when a tray quit is cancelled.
      if (process.platform === 'linux' && welcomeWindow !== undefined && !welcomeWindow.isDestroyed()) return
      if (!enteredWorkspace && !recovery.active) {
        if (projectWelcomeShown) {
          const window = mainWindow
          if (window !== undefined && !window.isDestroyed()) { window.show(); window.focus() }
        } else void showWelcome().catch((error: unknown) => { reportFatal(error, 'main') })
      }
    }).catch((error: unknown) => { console.error(error); if (!quitting && !shellInstallerOwnsQuit) finishQuit() })
  })

  // Apply the persisted official appearance before the first window measures its caption colors.
  applyThemePreference(welcomeThemePreference())
  mainWindow = createMainWindow()
  if (typeof manifest !== 'object' || manifest === null) throw new Error('desktop policy: invalid application manifest')
  const developmentPolicy = app.isPackaged ? undefined : process.env.DSH_DESKTOP_MANDATORY_UPDATE_CONFIG
  let policyInput: unknown = undefined
  if (updates.selfUpdateEnabled) {
    if (app.isPackaged) {
      policyInput = 'dshMandatoryUpdatePolicy' in manifest ? manifest.dshMandatoryUpdatePolicy : undefined
    } else if (developmentPolicy !== undefined) {
      policyInput = JSON.parse(developmentPolicy) as unknown
    }
  }
  const policyConfig = resolveDesktopPolicyConfig(policyInput, !app.isPackaged)
  if (policyConfig !== undefined) {
    if (policyConfig.authentication === 'feishu-test') {
      policyAuth = new DesktopPolicyTestAuth(policyConfig.origin, policyConfig.allowedAuthOrigins, locale,
        () => mandatoryUI?.confirmationWindow ?? currentDialogWindow(),
        (event) => { console.info(`desktop policy authentication: ${event}`); updateJournal?.action(`policy-login-${event}`) })
    }
    if ((process.platform !== 'win32' && process.platform !== 'darwin' && process.platform !== 'linux') || (process.arch !== 'x64' && process.arch !== 'arm64')) throw new Error('desktop policy: unsupported platform')
    let wasBlocking = false
    mandatoryPolicy = new DesktopMandatoryUpdatePolicy(policyConfig, {
      platform: process.platform, arch: process.arch,
      get channel() { return updates.selectedChannel },
      bundledDshVersion: readBundledDshVersion(),
    }, (state) => {
      if (state.error !== 'authentication-required') policyAuthenticationQueued = false
      if (state.blocking) {
        for (const controller of ordinaryDialogs) controller.abort()
        if (!wasBlocking) updateDialog.cancel()
      }
      mandatoryUI?.sync()
      if (state.blocking && !wasBlocking) void updateSchedule.check(false, true).catch((error: unknown) => { console.error(error) })
      if (state.blocking !== wasBlocking) {
        wasBlocking = state.blocking
        refreshApplicationMenu()
      }
    }, policyAuth?.request, () => desktopClientMetadata(locale.id))
    const policy = mandatoryPolicy
    mandatoryUI = new DesktopMandatoryUpdateWindow({
      overlays: updateOverlays,
      preload: fileURLToPath(new URL('./preload-mandatory.cjs', import.meta.url)), locale,
      allowedPageOrigins: policyConfig.allowedPageOrigins, parent: () => mainWindow,
      policy: () => policy.state, update: () => updates.state,
      refresh: async () => {
        if (channelState?.error !== undefined) await showConfigurationError()
        if (channelState?.error === undefined) await Promise.all([checkPolicyManually(), updateSchedule.check(true)])
      },
      download: downloadUpdate, install: version => updates.install(version),
    })
    void mandatoryPolicy.check('launch').then((state) => {
      if (app.isPackaged && state.error === 'authentication-required' && !isQuitting()) queuePolicyAuthentication()
    }).catch((error: unknown) => { console.error(error) })
  }
  automaticCheck()
  await showProjectWelcome().catch((error: unknown) => { reportFatal(error, 'main') })
  // Window lifecycle callbacks run while backend startup is pending.
  if (isQuitting()) return
  const window = currentMainWindow()
  if (window !== undefined && development && process.env.DSH_DESKTOP_OPEN_DEVTOOLS !== '0') {
    window.webContents.openDevTools({ mode: 'detach' })
  }
  publishUpdate(updateState)
}

const launchIdentity = process.platform === 'linux' && app.isPackaged && process.env.APPIMAGE
  ? { appImagePath: process.env.APPIMAGE, appVersion: app.getVersion() } : undefined
const ownsDesktopInstance = claimDesktopSingleInstance(app, (data) => {
  if (!launchIdentity || !data || !canMoveImage()) {
    focusPrimaryWindow(true)
    return
  }
  appImageWork = appImageWork.then(async () => {
    await adoptMovedAppImage(appImageDataHome(), launchIdentity.appVersion, data, process.env)
  }).catch((error: unknown) => {
    console.warn('Could not update the moved AppImage path.', error)
  })
  void appImageWork.then(() => { focusPrimaryWindow(true) })
}, launchIdentity)

if (ownsDesktopInstance) void app.whenReady().then(main).catch(async (error: unknown) => {
  const message = error instanceof Error ? error.message : String(error)
  console.error(error)
  const diagnosticFile = process.env.DSH_DESKTOP_DIAGNOSTIC_FILE
  if (diagnosticFile !== undefined) {
    await writeFile(diagnosticFile, `${error instanceof Error ? error.stack ?? message : message}\n`).catch(() => undefined)
  }
  reportFatal(error, 'main')
}).catch(async (error: unknown) => {
  console.error(error)
  shuttingDown = true
  await stopOperationReports()
  app.exit(1)
})
