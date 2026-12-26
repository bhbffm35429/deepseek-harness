/** The Desktop profile currently selected for Host startup, profile preparation, and fatal recovery. */

import { desktopPathsForProfile, type DesktopPaths } from './paths.ts'
import type { ProjectHostContext } from './project-host-context.ts'

/** Owns whether the shell targets the global Desktop profile or an active project profile. */
export class DesktopProfileSelection {
  #project: ProjectHostContext | undefined

  /** @param globalPaths - Paths of the ordinary, machine-global Desktop profile. */
  constructor(private readonly globalPaths: DesktopPaths) {}

  /** Active project context; absent while the global Desktop profile is selected. */
  get project(): ProjectHostContext | undefined {
    return this.#project
  }

  /** Profile paths for the selected project, or the global Desktop profile when no project is selected. */
  get paths(): DesktopPaths {
    return this.#project === undefined ? this.globalPaths : desktopPathsForProfile(this.#project.profileDir)
  }

  /**
   * Select a project profile for the next Host startup and for fatal recovery.
   * @param context - Validated project Host context whose profile may receive recovery writes.
   */
  selectProject(context: ProjectHostContext): void {
    this.#project = context
  }

  /** Return to the ordinary global Desktop profile. */
  selectGlobal(): void {
    this.#project = undefined
  }
}
