/** Private IPC and typed state shared by the project profile window, its preload, and main. */

import type { DesktopMessages } from './locale.ts'

/** Private project-profile channels, available only to the local project-profile document. */
export const PROJECT_PROFILES_IPC = {
  bootstrap: 'dshs-project-profiles:bootstrap',
  create: 'dshs-project-profiles:create',
  activate: 'dshs-project-profiles:activate',
  remove: 'dshs-project-profiles:remove',
  close: 'dshs-project-profiles:close',
} as const

/** One profile directory shown by the project profile window. */
export interface ProjectProfilesEntry {
  /** Profile directory name, exactly as stored under `<project>/.dsh/profiles`. */
  readonly name: string
  /** Whether this is the profile the project currently starts with. */
  readonly current: boolean
}

/** Current project profile choice and all usable profile directories for that project. */
export interface ProjectProfilesView {
  /** Project display name from its manifest. */
  readonly projectName: string
  /** Current profile name. */
  readonly current: string
  /** All usable profile names, sorted by name. The current name is always included. */
  readonly profiles: readonly ProjectProfilesEntry[]
}

/** First payload pulled by the project-profile document after it loads. */
export interface ProjectProfilesBootstrap {
  /** Selected shell locale id. */
  readonly locale: string
  /** Complete shell copy so the document never embeds product strings. */
  readonly messages: DesktopMessages
  /** Current state of the project whose profile window is open. */
  readonly view: ProjectProfilesView
}

/** Narrow operations exposed to the sandboxed project-profile document. */
export interface ProjectProfilesApi {
  /** @returns current localized copy and profile state. */
  bootstrap(): Promise<ProjectProfilesBootstrap>
  /** Create a new project-owned profile and return the updated list. */
  create(name: string): Promise<ProjectProfilesView>
  /** Switch the project to an existing profile and restart its Host with that profile. */
  activate(name: string): Promise<void>
  /** Ask for confirmation, then move an unused profile folder to the system trash. */
  remove(name: string): Promise<ProjectProfilesView>
  /** Close this profile window without changing the selected profile. */
  close(): Promise<void>
}
