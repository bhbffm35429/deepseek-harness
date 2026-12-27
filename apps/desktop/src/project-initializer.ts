/** New-project initialization: project data directories and a manifest, without touching existing files. */

import { randomUUID } from 'node:crypto'
import { lstat, mkdir, open, rmdir, stat, unlink } from 'node:fs/promises'
import type { FileHandle } from 'node:fs/promises'
import { basename, resolve } from 'node:path'
import { HarnessError } from '@deepseek-ai/dsh-error'
import { assertNever } from '@deepseek-ai/dsh-util-values'
import { resolveProjectLayoutForRoot, type ProjectLayout } from './project-layout.ts'
import {
  checkProjectName,
  PROJECT_MANIFEST_FORMAT_VERSION,
  PROJECT_NAME_MAX_LENGTH,
  serializeProjectManifest,
  type ProjectManifest,
  type ProjectNameIssue,
} from './project-manifest.ts'
import { defaultProjectProfileName, projectProfileDirectory } from './project-profiles.ts'

/** Typed failure that prevents creating a new project; cleanup lists paths the attempt could not remove. */
export type ProjectInitializationProblem =
  | { readonly kind: 'root-missing'; readonly rootDir: string }
  | { readonly kind: 'root-not-directory'; readonly rootDir: string }
  | { readonly kind: 'root-inaccessible'; readonly rootDir: string }
  | { readonly kind: 'invalid-name'; readonly name: string; readonly reason: ProjectNameIssue }
  | { readonly kind: 'layout-conflict'; readonly path: string }
  | { readonly kind: 'layout-inaccessible'; readonly path: string }
  | { readonly kind: 'write-failed'; readonly manifestPath: string }

/** Machine-routable failure codes carried by {@link ProjectInitializationError}. */
export const PROJECT_INITIALIZATION_ERROR_CODES = [
  'PROJECT_INITIALIZATION_ROOT_MISSING',
  'PROJECT_INITIALIZATION_ROOT_NOT_DIRECTORY',
  'PROJECT_INITIALIZATION_ROOT_INACCESSIBLE',
  'PROJECT_INITIALIZATION_INVALID_NAME',
  'PROJECT_INITIALIZATION_LAYOUT_CONFLICT',
  'PROJECT_INITIALIZATION_LAYOUT_INACCESSIBLE',
  'PROJECT_INITIALIZATION_WRITE_FAILED',
] as const

/** One machine-routable project initialization failure code. */
export type ProjectInitializationErrorCode = typeof PROJECT_INITIALIZATION_ERROR_CODES[number]

function initializationErrorCode(problem: ProjectInitializationProblem): ProjectInitializationErrorCode {
  switch (problem.kind) {
    case 'root-missing':
      return 'PROJECT_INITIALIZATION_ROOT_MISSING'
    case 'root-not-directory':
      return 'PROJECT_INITIALIZATION_ROOT_NOT_DIRECTORY'
    case 'root-inaccessible':
      return 'PROJECT_INITIALIZATION_ROOT_INACCESSIBLE'
    case 'invalid-name':
      return 'PROJECT_INITIALIZATION_INVALID_NAME'
    case 'layout-conflict':
      return 'PROJECT_INITIALIZATION_LAYOUT_CONFLICT'
    case 'layout-inaccessible':
      return 'PROJECT_INITIALIZATION_LAYOUT_INACCESSIBLE'
    case 'write-failed':
      return 'PROJECT_INITIALIZATION_WRITE_FAILED'
    default:
      return assertNever(problem)
  }
}

function initializationProblemMessage(problem: ProjectInitializationProblem, leftovers: readonly string[]): string {
  let message: string
  switch (problem.kind) {
    case 'root-missing':
      message = `project root does not exist: ${problem.rootDir}`
      break
    case 'root-not-directory':
      message = `project root is not a directory: ${problem.rootDir}`
      break
    case 'root-inaccessible':
      message = `project root cannot be read: ${problem.rootDir}`
      break
    case 'invalid-name':
      switch (problem.reason) {
        case 'empty':
          message = 'project name must not be empty'
          break
        case 'too-long':
          message = `project name must be at most ${String(PROJECT_NAME_MAX_LENGTH)} characters`
          break
        case 'control':
          message = 'project name must not contain control characters'
          break
        default:
          message = assertNever(problem.reason)
      }
      break
    case 'layout-conflict':
      message = `project data path is not a directory: ${problem.path}`
      break
    case 'layout-inaccessible':
      message = `project data path cannot be accessed: ${problem.path}`
      break
    case 'write-failed':
      message = `could not write project manifest: ${problem.manifestPath}`
      break
    default:
      return assertNever(problem)
  }
  if (leftovers.length === 0) return message
  return `${message} (cleanup left: ${leftovers.join(', ')})`
}

/** Project initialization failure with a stable classification and any unremoved attempt-owned paths. */
export class ProjectInitializationError extends HarnessError {
  override readonly code: ProjectInitializationErrorCode

  /**
   * @param problem - Stable failure classification.
   * @param leftovers - Paths this attempt created but could not remove after a later failure.
   * @param options - Original filesystem error, when one exists.
   */
  constructor(
    readonly problem: ProjectInitializationProblem,
    readonly leftovers: readonly string[] = [],
    options?: ErrorOptions,
  ) {
    const code = initializationErrorCode(problem)
    super(initializationProblemMessage(problem, leftovers), code, options)
    this.name = 'ProjectInitializationError'
    this.code = code
  }
}

/** Outcome of attempting to create a new project at a directory. */
export type ProjectInitializationResult =
  | { readonly kind: 'created'; readonly layout: ProjectLayout; readonly manifest: ProjectManifest }
  | { readonly kind: 'exists'; readonly layout: ProjectLayout }
  | { readonly kind: 'failed'; readonly error: ProjectInitializationError }

/** Optional metadata for a new project; omission takes the directory name. */
export interface InitializeProjectOptions {
  /** Display name; omitted uses the root directory name. Supplied values are trimmed before validation. */
  readonly name?: string
}

/** Internal failure carrying the intended public classification through rollback. */
class InitializationFailure extends HarnessError {
  constructor(readonly problem: ProjectInitializationProblem, options?: ErrorOptions) {
    super('project initialization failed', initializationErrorCode(problem), options)
  }
}

function failed(error: ProjectInitializationError): ProjectInitializationResult {
  return { kind: 'failed', error }
}

/** Remove only paths this attempt created; `rmdir` never removes non-empty directories. */
async function cleanupCreatedPaths(
  manifestPath: string,
  createdDirectories: readonly string[],
  createdManifest: boolean,
): Promise<string[]> {
  const leftovers: string[] = []
  if (createdManifest) {
    try {
      await unlink(manifestPath)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') leftovers.push(manifestPath)
    }
  }
  for (let index = createdDirectories.length - 1; index >= 0; index -= 1) {
    const directory = createdDirectories[index]
    if (directory === undefined) continue
    try {
      await rmdir(directory)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') leftovers.push(directory)
    }
  }
  return leftovers
}

/**
 * Initialize a new project inside an existing directory.
 * Creates the missing `<root>/.dsh` directory skeleton (including an empty project profile directory)
 * and a new `dshs.project.json`. Never overwrites an existing manifest, never writes inside existing
 * files, and never creates a profile manifest, workspace, DSH_HOME entry, or registry item.
 * On failure, only empty directories this call created and a partially written manifest are removed.
 * @param rootDir - Existing project root directory; source files may already be present.
 * @param options - Optional project display name.
 * @returns created manifest and layout, existing manifest detection, or a typed failure.
 */
export async function initializeProject(
  rootDir: string,
  options: InitializeProjectOptions = {},
): Promise<ProjectInitializationResult> {
  const root = resolve(rootDir)
  let rootInfo
  try {
    rootInfo = await stat(root)
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'ENOENT' || code === 'ENOTDIR') {
      return failed(new ProjectInitializationError({ kind: 'root-missing', rootDir: root }, [], { cause: error }))
    }
    return failed(new ProjectInitializationError({ kind: 'root-inaccessible', rootDir: root }, [], { cause: error }))
  }
  if (!rootInfo.isDirectory()) {
    return failed(new ProjectInitializationError({ kind: 'root-not-directory', rootDir: root }))
  }

  const layout = resolveProjectLayoutForRoot(root)
  try {
    await lstat(layout.manifestPath)
    return { kind: 'exists', layout }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      return failed(new ProjectInitializationError({ kind: 'layout-inaccessible', path: layout.manifestPath }, [], { cause: error }))
    }
  }

  const candidateName = options.name ?? basename(root)
  const name = checkProjectName(candidateName)
  if (name.kind === 'invalid') {
    return failed(new ProjectInitializationError({ kind: 'invalid-name', name: candidateName, reason: name.reason }))
  }

  const createdDirectories: string[] = []
  let createdManifest = false
  try {
    const defaultProfileDir = projectProfileDirectory(layout, defaultProjectProfileName(name.name))
    const directories = [
      layout.dataDir,
      layout.profilesDir,
      defaultProfileDir,
      layout.sessionsDir,
      layout.storagesDir,
      layout.attachmentsDir,
      layout.skillsDir,
    ]
    for (const directory of directories) {
      try {
        await mkdir(directory, { mode: 0o700 })
        createdDirectories.push(directory)
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') {
          throw new InitializationFailure({ kind: 'layout-inaccessible', path: directory }, { cause: error })
        }
      }
      let info
      try {
        info = await stat(directory)
      } catch (error) {
        throw new InitializationFailure({ kind: 'layout-inaccessible', path: directory }, { cause: error })
      }
      if (!info.isDirectory()) {
        throw new InitializationFailure({ kind: 'layout-conflict', path: directory })
      }
    }

    const now = Date.now()
    const manifest: ProjectManifest = {
      formatVersion: PROJECT_MANIFEST_FORMAT_VERSION,
      id: randomUUID(),
      name: name.name,
      createdAt: now,
      updatedAt: now,
    }

    let handle: FileHandle
    try {
      handle = await open(layout.manifestPath, 'wx', 0o600)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') return { kind: 'exists', layout }
      throw new InitializationFailure({ kind: 'write-failed', manifestPath: layout.manifestPath }, { cause: error })
    }
    createdManifest = true
    let writeError: unknown
    try {
      await handle.writeFile(serializeProjectManifest(manifest), 'utf8')
    } catch (error) {
      writeError = error
    }
    try {
      await handle.close()
    } catch (error) {
      if (writeError === undefined) writeError = error
    }
    if (writeError !== undefined) {
      throw new InitializationFailure({ kind: 'write-failed', manifestPath: layout.manifestPath }, { cause: writeError })
    }
    return { kind: 'created', layout, manifest }
  } catch (thrown) {
    const leftovers = await cleanupCreatedPaths(layout.manifestPath, createdDirectories, createdManifest)
    if (thrown instanceof InitializationFailure) {
      let errorOptions: ErrorOptions | undefined
      if (thrown.cause !== undefined) errorOptions = { cause: thrown.cause }
      return failed(new ProjectInitializationError(thrown.problem, leftovers, errorOptions))
    }
    throw thrown
  }
}
