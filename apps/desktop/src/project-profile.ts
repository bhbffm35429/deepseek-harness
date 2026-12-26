/** Fill a project-owned Desktop profile directory without overwriting user files or dependencies. */

import { mkdir } from 'node:fs/promises'
import { HarnessError } from '@deepseek-ai/dsh-error'
import { assertNever } from '@deepseek-ai/dsh-util-values'
import { readProfileManifest } from '@deepseek-ai/dsh-app-boot'
import type { ProjectHostContext } from './project-host-context.ts'
import { createPluginProfile, DESKTOP_BUNDLES } from './project-manager.ts'

/** Stable failure classification for project profile preparation. */
export type ProjectProfileProblem =
  | { readonly kind: 'initialization-failed'; readonly profileDir: string }
  | { readonly kind: 'missing-bundles'; readonly profileDir: string; readonly missing: readonly string[] }

/** Machine-routable codes carried by {@link ProjectProfileError}. */
export const PROJECT_PROFILE_ERROR_CODES = [
  'PROJECT_PROFILE_INITIALIZATION_FAILED',
  'PROJECT_PROFILE_MISSING_BUNDLES',
] as const

/** One machine-routable project profile failure code. */
export type ProjectProfileErrorCode = typeof PROJECT_PROFILE_ERROR_CODES[number]

function profileErrorCode(problem: ProjectProfileProblem): ProjectProfileErrorCode {
  switch (problem.kind) {
    case 'initialization-failed':
      return 'PROJECT_PROFILE_INITIALIZATION_FAILED'
    case 'missing-bundles':
      return 'PROJECT_PROFILE_MISSING_BUNDLES'
    default:
      return assertNever(problem)
  }
}

function profileErrorMessage(problem: ProjectProfileProblem): string {
  switch (problem.kind) {
    case 'initialization-failed':
      return `could not initialize the project Desktop profile: ${problem.profileDir}`
    case 'missing-bundles':
      return `project Desktop profile is missing required bundle(s) ${problem.missing.join(', ')}: ${problem.profileDir}`
    default:
      return assertNever(problem)
  }
}

/** Failure to prepare a project-owned Desktop profile. */
export class ProjectProfileError extends HarnessError {
  override readonly code: ProjectProfileErrorCode

  /**
   * @param problem - Stable failure classification.
   * @param options - Original filesystem or profile manifest error, when one exists.
   */
  constructor(readonly problem: ProjectProfileProblem, options?: ErrorOptions) {
    const code = profileErrorCode(problem)
    super(profileErrorMessage(problem), code, options)
    this.name = 'ProjectProfileError'
    this.code = code
  }
}

/**
 * Ensure every project data directory exists and the project profile contains the official Desktop bundles.
 * Existing profile files, dependencies, bundle order, and user patches are preserved by the official
 * `initProfile`/`createPluginProfile` behavior. A profile that already lacks base or Web bundles is not
 * rewritten; it is reported as a missing-bundle error instead.
 * @param context - Validated project Host context whose layout was checked to stay inside the project root.
 * @returns Completion of directory and profile preparation.
 * @throws {ProjectProfileError} when a data directory cannot be created, the profile cannot be initialized,
 * or the resulting profile does not list every required Desktop bundle.
 */
export async function ensureProjectProfile(context: ProjectHostContext): Promise<void> {
  const { layout } = context
  try {
    for (const directory of [
      layout.dataDir,
      layout.profileDir,
      layout.sessionsDir,
      layout.storagesDir,
      layout.attachmentsDir,
      layout.skillsDir,
    ]) {
      await mkdir(directory, { recursive: true, mode: 0o700 })
    }
  } catch (error) {
    throw new ProjectProfileError({ kind: 'initialization-failed', profileDir: layout.profileDir }, { cause: error })
  }
  try {
    createPluginProfile(layout.profileDir)
  } catch (error) {
    throw new ProjectProfileError({ kind: 'initialization-failed', profileDir: layout.profileDir }, { cause: error })
  }
  let bundles: readonly string[] | undefined
  try {
    bundles = readProfileManifest('dsh', layout.profileDir).dsh?.profile?.bundles
  } catch (error) {
    throw new ProjectProfileError({ kind: 'initialization-failed', profileDir: layout.profileDir }, { cause: error })
  }
  const missing = DESKTOP_BUNDLES.filter(bundle => !bundles?.includes(bundle))
  if (missing.length > 0) {
    throw new ProjectProfileError({ kind: 'missing-bundles', profileDir: layout.profileDir, missing })
  }
}
