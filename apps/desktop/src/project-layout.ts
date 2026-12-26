/** Project directory layout derived from a manifest path or project root, plus path containment helpers. */

import { realpath } from 'node:fs/promises'
import { basename, dirname, join, posix, resolve, win32 } from 'node:path'
import { PROJECT_MANIFEST_FILENAME } from './project-manifest.ts'

/** Directory under the project root that holds project-owned DSH data. */
export const PROJECT_DATA_DIRNAME = '.dsh'

/** Project-owned paths; identities come from arguments and the host OS, never from a fixed absolute path. */
export interface ProjectLayout {
  /** Manifest file at the project root. */
  readonly manifestPath: string
  /** Directory containing the manifest and the project's source files. */
  readonly rootDir: string
  /** `<root>/.dsh`: the project's DSH data root. */
  readonly dataDir: string
  /** `<root>/.dsh/profiles/project`: the project-owned profile directory. */
  readonly profileDir: string
  /** `<root>/.dsh/sessions`: Session log root. */
  readonly sessionsDir: string
  /** `<root>/.dsh/storages`: JSON storage root. */
  readonly storagesDir: string
  /** `<root>/.dsh/attachments`: attachment store root. */
  readonly attachmentsDir: string
  /** `<root>/.dsh/skills`: project skill directory. */
  readonly skillsDir: string
}

/** Path syntax and case rules for pure comparison helpers. */
export type ProjectPathPlatform = 'win32' | 'posix'

/** Options selecting path semantics independent of the host platform. */
export interface ProjectPathOptions {
  /** Path syntax and case rules; omitted uses the host platform. */
  readonly platform?: ProjectPathPlatform
}

function hostPathPlatform(): ProjectPathPlatform {
  return process.platform === 'win32' ? 'win32' : 'posix'
}

function layoutAt(rootDir: string, manifestPath: string): ProjectLayout {
  const dataDir = join(rootDir, PROJECT_DATA_DIRNAME)
  return {
    manifestPath,
    rootDir,
    dataDir,
    profileDir: join(dataDir, 'profiles', 'project'),
    sessionsDir: join(dataDir, 'sessions'),
    storagesDir: join(dataDir, 'storages'),
    attachmentsDir: join(dataDir, 'attachments'),
    skillsDir: join(dataDir, 'skills'),
  }
}

/**
 * Derive the project layout lexically from a manifest path; the containing directory is the project root.
 * The path is resolved and normalized but no filesystem entry is inspected.
 * @param manifestPath - Manifest file path, absolute or relative to the current working directory.
 * @returns absolute project paths derived from the manifest's current directory.
 */
export function resolveProjectLayout(manifestPath: string): ProjectLayout {
  const absoluteManifest = resolve(manifestPath)
  return layoutAt(dirname(absoluteManifest), absoluteManifest)
}

/**
 * Derive the project layout lexically from a project root directory.
 * The manifest path is `<root>/dshs.project.json`; no filesystem entry is inspected.
 * @param rootDir - Project root directory, absolute or relative to the current working directory.
 * @returns absolute project paths derived from the root.
 */
export function resolveProjectLayoutForRoot(rootDir: string): ProjectLayout {
  const absoluteRoot = resolve(rootDir)
  return layoutAt(absoluteRoot, join(absoluteRoot, PROJECT_MANIFEST_FILENAME))
}

/** Resolve the longest existing prefix through links, keeping non-existing trailing segments lexical. */
async function canonicalizePath(path: string): Promise<string> {
  const missing: string[] = []
  let current = path
  for (;;) {
    try {
      const real = await realpath(current)
      return missing.length === 0 ? real : join(real, ...missing)
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (code !== 'ENOENT' && code !== 'ENOTDIR') throw error
      const parent = dirname(current)
      if (parent === current) return path
      missing.unshift(basename(current))
      current = parent
    }
  }
}

/**
 * Resolve one path through symbolic links and Windows junctions in its longest existing prefix.
 * Missing trailing components remain lexical under the canonical existing ancestor.
 * @param path - Path to canonicalize, absolute or relative to the current working directory.
 * @returns the canonical path with a missing tail attached below its existing ancestor.
 */
export async function resolveCanonicalProjectPath(path: string): Promise<string> {
  return canonicalizePath(resolve(path))
}

/**
 * Derive the project layout after following symbolic links and Windows junctions in the existing prefix.
 * A missing trailing component stays under the canonical existing ancestor. Filesystem errors other
 * than a missing component are rethrown.
 * @param manifestPath - Manifest file path, absolute or relative to the current working directory.
 * @returns project paths rooted at the canonical manifest directory.
 */
export async function resolveCanonicalProjectLayout(manifestPath: string): Promise<ProjectLayout> {
  const canonicalManifest = await resolveCanonicalProjectPath(manifestPath)
  return layoutAt(dirname(canonicalManifest), canonicalManifest)
}

/**
 * Normalize a path to an absolute, platform-comparison key: Windows keys use lowercase and native separators.
 * Relative paths resolve against the current working directory under the selected platform's rules.
 * @param path - Path to normalize.
 * @param options - Optional explicit platform semantics; defaults to the host platform.
 * @returns absolute comparison key for deduplication and segment-wise containment checks.
 */
export function projectPathKey(path: string, options: ProjectPathOptions = {}): string {
  const platform = options.platform ?? hostPathPlatform()
  if (platform === 'win32') return win32.resolve(path).toLowerCase()
  return posix.resolve(path)
}

/**
 * Whether a candidate path is the parent itself or a descendant of it, compared by path segment.
 * The comparison is lexical: paths are normalized with respect to separators, dot segments, and
 * platform case rules, but links are not followed. Canonicalize both sides first when links matter.
 * @param parent - Directory path that may contain the candidate.
 * @param candidate - Path to test against the parent.
 * @param options - Optional explicit platform semantics; defaults to the host platform.
 * @returns true for the same path or a descendant; false for prefixes, siblings, and escape paths.
 */
export function isPathWithin(parent: string, candidate: string, options: ProjectPathOptions = {}): boolean {
  const platform = options.platform ?? hostPathPlatform()
  const paths = platform === 'win32' ? win32 : posix
  const parentKey = projectPathKey(parent, { platform })
  const candidateKey = projectPathKey(candidate, { platform })
  if (parentKey === candidateKey) return true
  const relativePath = paths.relative(parentKey, candidateKey)
  if (relativePath === '' || paths.isAbsolute(relativePath)) return relativePath === ''
  return relativePath !== '..' && !relativePath.startsWith(`..${paths.sep}`)
}
