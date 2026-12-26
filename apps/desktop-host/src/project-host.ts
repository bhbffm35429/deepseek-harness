/** Project-owned Desktop Host settings: data roots, working directory, and the first Workspace. */

import { realpath } from 'node:fs/promises'
import { basename, isAbsolute, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { EnvironmentId } from '@deepseek-ai/dsh-workspace/types'

/** Environment variable carrying the project's `<root>/.dsh` data directory. */
export const PROJECT_HOST_HOME_ENV = 'DSHS_PROJECT_HOME'
/** Environment variable carrying the canonical project root. */
export const PROJECT_HOST_ROOT_ENV = 'DSHS_PROJECT_ROOT'
/** Environment variable carrying the project display name. */
export const PROJECT_HOST_NAME_ENV = 'DSHS_PROJECT_NAME'

/** Validated project mode supplied by the Desktop shell to the Host child. */
export interface ProjectHostScope {
  /** Canonical `<root>/.dsh` data directory. */
  readonly home: string
  /** Canonical project root and required child working directory. */
  readonly root: string
  /** Project display name; absent uses the root directory name when a Workspace is created. */
  readonly name: string | undefined
}

/** The workspace identity read by the first-use project Workspace check. */
export interface ProjectWorkspace {
  /** Environment whose main directory identifies the workspace's starting directory. */
  readonly defaultEnvironmentId: EnvironmentId
}

/** Workspace registry operations needed to establish the project root Workspace. */
export interface ProjectWorkspaceRegistry {
  /** @param path - Existing directory path. @returns the first Workspace starting there, if any. */
  resolveByPath(path: string): Promise<ProjectWorkspace | undefined>
  /** @param resolveDirectory - Directory resolver used only for eligible first-use creation. @returns the default or undefined. */
  initializeDefault(resolveDirectory: () => Promise<string>): Promise<ProjectWorkspace | undefined>
  /** @param id - Environment identity. @returns the environment's canonical main directory. */
  readonly environments: { mainDirectory(id: EnvironmentId): string }
  /**
   * @param path - Existing directory path.
   * @param title - Optional title used only for a new Workspace.
   * @returns the existing or newly persisted project Workspace.
   */
  create(path: string, title?: string): Promise<ProjectWorkspace>
}

function samePath(left: string, right: string): boolean {
  const leftPath = process.platform === 'win32' ? left.toLowerCase() : left
  const rightPath = process.platform === 'win32' ? right.toLowerCase() : right
  return leftPath === rightPath
}

function launchError(message: string, options?: ErrorOptions): Error {
  return /* plain-error: terminal Host launch misconfiguration is reported verbatim by the supervisor. */ new Error(message, options)
}

/**
 * Read the project Host launch scope from the environment and verify the child working directory.
 * No project variables means the ordinary Desktop Host. A partial or inconsistent project scope fails
 * before any project data is touched, so the overlay's environment expressions can never silently
 * fall back to a global DSH home.
 * @param environment - Host process environment.
 * @param cwd - Child working directory, defaults to `process.cwd()`.
 * @returns the validated project scope, or undefined for the ordinary Desktop Host.
 * @throws When only part of the project scope is set, a path is not absolute, the data root is not
 * `<root>/.dsh`, or the working directory is not the project root.
 */
export function readProjectHostScope(
  environment: NodeJS.ProcessEnv = process.env,
  cwd: string = process.cwd(),
): ProjectHostScope | undefined {
  const home = environment[PROJECT_HOST_HOME_ENV]
  const root = environment[PROJECT_HOST_ROOT_ENV]
  const hasHome = home !== undefined && home !== ''
  const hasRoot = root !== undefined && root !== ''
  if (!hasHome && !hasRoot) return undefined
  if (!hasHome || !hasRoot) {
    throw launchError(`${PROJECT_HOST_HOME_ENV} and ${PROJECT_HOST_ROOT_ENV} must both be set for a project Host`)
  }
  if (!isAbsolute(home) || !isAbsolute(root)) {
    throw launchError(`${PROJECT_HOST_HOME_ENV} and ${PROJECT_HOST_ROOT_ENV} must be absolute paths`)
  }
  const resolvedHome = resolve(home)
  const resolvedRoot = resolve(root)
  if (!samePath(resolvedHome, resolve(resolvedRoot, '.dsh'))) {
    throw launchError(`${PROJECT_HOST_HOME_ENV} must be <project root>/.dsh for a project Host`)
  }
  if (!samePath(resolve(cwd), resolvedRoot)) {
    throw launchError(`project Host working directory must be the project root: ${resolvedRoot} (got ${resolve(cwd)})`)
  }
  const name = environment[PROJECT_HOST_NAME_ENV]
  return { home: resolvedHome, root: resolvedRoot, name: name === undefined || name === '' ? undefined : name }
}

/**
 * Absolute path of the application-owned overlay that routes the three project data roots.
 * The file lives beside the installed Desktop Host package, not inside the project, so project files
 * cannot replace it.
 * @returns absolute path to the project root overlay.
 */
export function projectOverlayPath(): string {
  return fileURLToPath(new URL('../project-overlay.yml', import.meta.url))
}

/**
 * Resolve or create the Workspace whose main directory is the project root.
 * On an empty registry the official default-Workspace path is used with the project root as its resolver,
 * so `workspaceController.initializeDefault` never needs to look up the system Documents directory.
 * @param registry - Official workspace registry service.
 * @param rootDir - Project root directory.
 * @param title - Project display name for a newly created Workspace; omitted uses the registry's directory title.
 * @returns the existing or newly created project Workspace.
 */
export async function ensureProjectWorkspace(
  registry: ProjectWorkspaceRegistry,
  rootDir: string,
  title?: string,
): Promise<ProjectWorkspace> {
  const canonicalRoot = await realpath(rootDir)
  const existing = await registry.resolveByPath(canonicalRoot)
  if (existing !== undefined) return existing
  const initialized = await registry.initializeDefault(() => Promise.resolve(canonicalRoot))
  if (initialized !== undefined
    && samePath(registry.environments.mainDirectory(initialized.defaultEnvironmentId), canonicalRoot)) {
    return initialized
  }
  return title === undefined
    ? await registry.create(canonicalRoot)
    : await registry.create(canonicalRoot, title)
}

/** Default Workspace title for a project scope when the manifest supplied no name. */
export function projectWorkspaceTitle(scope: ProjectHostScope): string {
  return scope.name ?? basename(scope.root)
}
