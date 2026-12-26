/** Private IPC and typed state shared by the project welcome document, its preload, and main. */

import type { DesktopMessages } from './locale.ts'

/** Private project-welcome channels, available only to the local welcome document. */
export const PROJECT_WELCOME_IPC = {
  bootstrap: 'dshs-project-welcome:bootstrap',
  state: 'dshs-project-welcome:state',
  chooseProjectFile: 'dshs-project-welcome:choose-project-file',
  openRecent: 'dshs-project-welcome:open-recent',
  createProject: 'dshs-project-welcome:create-project',
  useDefaultDesktop: 'dshs-project-welcome:use-default-desktop',
  openGlobalSettings: 'dshs-project-welcome:open-global-settings',
  back: 'dshs-project-welcome:back',
  retry: 'dshs-project-welcome:retry',
} as const

/** Project action whose loading or failure state the welcome page reports. */
export type ProjectWelcomeOperation = 'open' | 'new'

/** One remembered project as displayed by the welcome page; opening it re-reads the manifest. */
export interface ProjectWelcomeRecent {
  /** Absolute manifest path. */
  readonly manifestPath: string
  /** Name shown from the recent-project cache; never used as manifest validation. */
  readonly name: string
  /** Unix milliseconds of the last successful open. */
  readonly lastOpenedAt: number
}

/** Non-fatal degradation of the recent-project index, without diagnostics or file contents. */
export type ProjectWelcomeRecentProblem =
  | 'read'
  | 'invalid-json'
  | 'invalid-document'
  | 'unsupported-version'
  | 'write'

/** Failure summary rendered by the welcome page; message is already localized by main. */
export interface ProjectWelcomeError {
  /** Stable machine-routable classification for tests and diagnostics. */
  readonly code: string
  /** Localized actionable summary. */
  readonly message: string
  /** Raw diagnostic text from the typed failure, shown as secondary detail. */
  readonly detail?: string
  /** Manifest or data path involved in the failure. */
  readonly path?: string
}

/** Snapshot rendered by the local project welcome document. */
export type ProjectWelcomeView =
  | {
    readonly phase: 'launcher'
    readonly recents: readonly ProjectWelcomeRecent[]
    readonly recentsProblem?: ProjectWelcomeRecentProblem
  }
  | {
    readonly phase: 'loading'
    readonly operation: ProjectWelcomeOperation
    readonly manifestPath?: string
  }
  | {
    readonly phase: 'error'
    readonly operation: ProjectWelcomeOperation
    readonly manifestPath?: string
    readonly error: ProjectWelcomeError
    readonly canRetry: boolean
    /** Localized heading overriding the default open-failure heading, for example after a failed close. */
    readonly heading?: string
    /** Localized description overriding the default open-failure description. */
    readonly description?: string
  }

/** First payload pulled by the welcome document after it loads. */
export interface ProjectWelcomeBootstrap {
  /** Selected shell locale id. */
  readonly locale: string
  /** Complete shell copy so the document never embeds product strings. */
  readonly messages: DesktopMessages
  /** Current state; later changes arrive through {@link ProjectWelcomeApi.onState}. */
  readonly view: ProjectWelcomeView
}

/** Narrow operations exposed to the sandboxed project welcome document. */
export interface ProjectWelcomeApi {
  /** @returns current localized copy and view. */
  bootstrap(): Promise<ProjectWelcomeBootstrap>
  /** @param listener - receives each view change. @returns subscription disposer. */
  onState(listener: (view: ProjectWelcomeView) => void): () => void
  /** Open the native project-file dialog and start the selected project when it validates. */
  chooseProjectFile(): Promise<void>
  /** @param manifestPath - cached manifest path; main re-reads and validates it before use. */
  openRecent(manifestPath: string): Promise<void>
  /** Choose a project folder, initialize a v1 manifest there, and start it. */
  createProject(): Promise<void>
  /** Start the ordinary global Desktop profile under the unchanged DSH_HOME. */
  useDefaultDesktop(): Promise<void>
  /** Start the global Desktop workspace and open its settings when the Web UI is ready. */
  openGlobalSettings(): Promise<void>
  /** Return to the launcher, cancelling an in-flight project start at any startup stage. */
  back(): Promise<void>
  /** Retry the last failed open, new-project attempt, or blocked Host cleanup. */
  retry(): Promise<void>
}
