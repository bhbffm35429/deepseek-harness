/** Validated Host launch inputs for one project: canonical layout, working directory, and environment. */

import { stat } from 'node:fs/promises'
import { resolve } from 'node:path'
import { HarnessError } from '@deepseek-ai/dsh-error'
import { assertNever } from '@deepseek-ai/dsh-util-values'
import { isPathWithin, resolveCanonicalProjectLayout, resolveCanonicalProjectPath, type ProjectLayout } from './project-layout.ts'
import {
  readProjectManifest,
  type ProjectManifest,
  type ProjectManifestError,
} from './project-manifest.ts'
import { projectProfileDirectory, resolveProjectProfileName } from './project-profiles.ts'

/** Environment variable carrying the project's `<root>/.dsh` data directory. */
export const PROJECT_HOST_HOME_ENV = 'DSHS_PROJECT_HOME'
/** Environment variable carrying the canonical project root. */
export const PROJECT_HOST_ROOT_ENV = 'DSHS_PROJECT_ROOT'
/** Environment variable carrying the project display name. */
export const PROJECT_HOST_NAME_ENV = 'DSHS_PROJECT_NAME'

/** Every environment variable owned by the project Host launch channel. */
export const PROJECT_HOST_ENVIRONMENT_KEYS = [
  PROJECT_HOST_HOME_ENV,
  PROJECT_HOST_ROOT_ENV,
  PROJECT_HOST_NAME_ENV,
] as const

/** One variable owned by the project Host launch channel. */
export type ProjectHostEnvironmentKey = typeof PROJECT_HOST_ENVIRONMENT_KEYS[number]

/** Values injected into a project Host so its data roots and first Workspace stay inside the project. */
export type ProjectHostEnvironment = Readonly<Record<ProjectHostEnvironmentKey, string>>

/** Host launch inputs derived from a validated manifest and the current manifest location. */
export interface ProjectHostContext {
  /** Validated project manifest. */
  readonly manifest: ProjectManifest
  /** Canonical manifest file path. */
  readonly manifestPath: string
  /** Canonical project layout; every data directory was checked to resolve inside the project root. */
  readonly layout: ProjectLayout
  /** Canonical project root. */
  readonly rootDir: string
  /** Canonical project data root (`<root>/.dsh`). */
  readonly dataDir: string
  /** Selected project-owned profile name (one segment under `layout.profilesDir`). */
  readonly profileName: string
  /** Selected project-owned Desktop profile directory (`layout.profilesDir/<profileName>`). */
  readonly profileDir: string
  /** Host child working directory; always the project root. */
  readonly cwd: string
  /** Environment variables consumed by the project-aware Host. */
  readonly environment: ProjectHostEnvironment
}

/** Stable failure classification for a project Host launch context. */
export type ProjectHostContextProblem =
  | { readonly kind: 'manifest-missing'; readonly manifestPath: string }
  | { readonly kind: 'manifest-invalid'; readonly manifestPath: string; readonly error: ProjectManifestError }
  | { readonly kind: 'data-root-escape'; readonly path: string; readonly rootDir: string }
  | { readonly kind: 'data-root-not-directory'; readonly path: string }
  | { readonly kind: 'layout-inaccessible'; readonly path: string; readonly code?: string }

/** Machine-routable codes carried by {@link ProjectHostContextError}. */
export const PROJECT_HOST_CONTEXT_ERROR_CODES = [
  'PROJECT_HOST_CONTEXT_MANIFEST_MISSING',
  'PROJECT_HOST_CONTEXT_MANIFEST_INVALID',
  'PROJECT_HOST_CONTEXT_DATA_ROOT_ESCAPE',
  'PROJECT_HOST_CONTEXT_DATA_ROOT_NOT_DIRECTORY',
  'PROJECT_HOST_CONTEXT_LAYOUT_INACCESSIBLE',
] as const

/** One machine-routable project Host context failure code. */
export type ProjectHostContextErrorCode = typeof PROJECT_HOST_CONTEXT_ERROR_CODES[number]

function contextErrorCode(problem: ProjectHostContextProblem): ProjectHostContextErrorCode {
  switch (problem.kind) {
    case 'manifest-missing':
      return 'PROJECT_HOST_CONTEXT_MANIFEST_MISSING'
    case 'manifest-invalid':
      return 'PROJECT_HOST_CONTEXT_MANIFEST_INVALID'
    case 'data-root-escape':
      return 'PROJECT_HOST_CONTEXT_DATA_ROOT_ESCAPE'
    case 'data-root-not-directory':
      return 'PROJECT_HOST_CONTEXT_DATA_ROOT_NOT_DIRECTORY'
    case 'layout-inaccessible':
      return 'PROJECT_HOST_CONTEXT_LAYOUT_INACCESSIBLE'
    default:
      return assertNever(problem)
  }
}

function contextErrorMessage(problem: ProjectHostContextProblem): string {
  switch (problem.kind) {
    case 'manifest-missing':
      return `project manifest does not exist: ${problem.manifestPath}`
    case 'manifest-invalid':
      return `project manifest cannot be used: ${problem.error.message}`
    case 'data-root-escape':
      return `project data path resolves outside the project root: ${problem.path} (root: ${problem.rootDir})`
    case 'data-root-not-directory':
      return `project data path is not a directory: ${problem.path}`
    case 'layout-inaccessible':
      return problem.code === undefined
        ? `project data path cannot be accessed: ${problem.path}`
        : `project data path cannot be accessed (${problem.code}): ${problem.path}`
    default:
      return assertNever(problem)
  }
}

/** Failure to derive a safe Host context from a project manifest or its data layout. */
export class ProjectHostContextError extends HarnessError {
  override readonly code: ProjectHostContextErrorCode

  /**
   * @param problem - Stable failure classification.
   * @param options - Original filesystem or manifest error, when one exists.
   */
  constructor(readonly problem: ProjectHostContextProblem, options?: ErrorOptions) {
    const code = contextErrorCode(problem)
    super(contextErrorMessage(problem), code, options)
    this.name = 'ProjectHostContextError'
    this.code = code
  }
}

function errorCode(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException).code
}

async function requireContainedDataPath(layout: ProjectLayout, path: string): Promise<void> {
  let canonical: string
  try {
    canonical = await resolveCanonicalProjectPath(path)
  } catch (error) {
    const code = errorCode(error)
    throw new ProjectHostContextError({
      kind: 'layout-inaccessible',
      path,
      ...(code === undefined ? {} : { code }),
    }, { cause: error })
  }
  if (!isPathWithin(layout.rootDir, canonical)) {
    throw new ProjectHostContextError({ kind: 'data-root-escape', path, rootDir: layout.rootDir })
  }
  let info
  try {
    info = await stat(canonical)
  } catch (error) {
    const code = errorCode(error)
    if (code === 'ENOENT') return
    throw new ProjectHostContextError({
      kind: 'layout-inaccessible',
      path,
      ...(code === undefined ? {} : { code }),
    }, { cause: error })
  }
  if (!info.isDirectory()) {
    throw new ProjectHostContextError({ kind: 'data-root-not-directory', path })
  }
}

/**
 * Resolve and validate the Host launch context for a project manifest.
 * The manifest path is re-read on every call and the layout is derived from its current location.
 * Existing project data paths that resolve through a link outside the canonical project root are rejected;
 * missing data directories are allowed here and are created by the profile preparation step.
 * @param manifestPath - Project manifest file path.
 * @returns canonical launch context for the project Host.
 * @throws {ProjectHostContextError} when the manifest is missing/invalid or a data root escapes the project.
 */
export async function resolveProjectHostContext(manifestPath: string): Promise<ProjectHostContext> {
  const absoluteManifest = resolve(manifestPath)
  const read = await readProjectManifest(absoluteManifest)
  if (read.kind === 'missing') {
    throw new ProjectHostContextError({ kind: 'manifest-missing', manifestPath: absoluteManifest })
  }
  if (read.kind === 'error') {
    throw new ProjectHostContextError(
      { kind: 'manifest-invalid', manifestPath: absoluteManifest, error: read.error },
      { cause: read.error },
    )
  }
  const layout = await resolveCanonicalProjectLayout(absoluteManifest)
  for (const path of [
    layout.dataDir,
    layout.profilesDir,
    layout.sessionsDir,
    layout.storagesDir,
    layout.attachmentsDir,
    layout.skillsDir,
  ]) {
    await requireContainedDataPath(layout, path)
  }
  const profileName = await resolveProjectProfileName(layout, read.manifest.name)
  const profileDir = projectProfileDirectory(layout, profileName)
  await requireContainedDataPath(layout, profileDir)
  return {
    manifest: read.manifest,
    manifestPath: layout.manifestPath,
    layout,
    rootDir: layout.rootDir,
    dataDir: layout.dataDir,
    profileName,
    profileDir,
    cwd: layout.rootDir,
    environment: {
      [PROJECT_HOST_HOME_ENV]: layout.dataDir,
      [PROJECT_HOST_ROOT_ENV]: layout.rootDir,
      [PROJECT_HOST_NAME_ENV]: read.manifest.name,
    },
  }
}

/**
 * Copy an environment without the variables that switch the Desktop Host into project mode.
 * The default Desktop Host must not inherit a stale project context from its parent environment.
 * @param environment - Environment to copy.
 * @returns a new environment without the project Host launch variables.
 */
export function withoutProjectHostEnvironment(environment: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const next = { ...environment }
  delete next.DSHS_PROJECT_HOME
  delete next.DSHS_PROJECT_ROOT
  delete next.DSHS_PROJECT_NAME
  return next
}
