/** Per-project Desktop profiles: naming, discovery, and the persisted current selection. */

import { readdir, readFile, rename, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { ProjectLayout } from './project-layout.ts'

/** File inside `<project>/.dsh` recording the last profile selected for this project. */
export const PROJECT_PROFILE_SELECTION_FILENAME = 'desktop-profile.json'
/** Format version of {@link PROJECT_PROFILE_SELECTION_FILENAME}. */
export const PROJECT_PROFILE_SELECTION_VERSION = 1
/** Directory used by the initial project implementation before named profiles existed. */
export const PROJECT_PROFILE_LEGACY_NAME = 'project'
/** Suffix appended to a project display name for its first generated profile. */
export const PROJECT_PROFILE_DEFAULT_SUFFIX = '_desktop'
/** Longest accepted profile directory name in Unicode code points. */
export const PROJECT_PROFILE_NAME_MAX_LENGTH = 120

/** Why a requested profile name cannot be used as one directory segment. */
export type ProjectProfileNameProblem =
  | 'empty'
  | 'too-long'
  | 'control'
  | 'invalid-character'
  | 'trailing'
  | 'reserved'

/** Outcome of validating one user-supplied profile name. */
export type ProjectProfileNameCheck =
  | { readonly kind: 'valid'; readonly name: string }
  | { readonly kind: 'invalid'; readonly reason: ProjectProfileNameProblem }

/** Control or Windows-forbidden file-name characters are never accepted in a profile directory name. */
const INVALID_PROFILE_CHARACTER = /[<>:"/\\|?*\u0000-\u001f\u007f]/u
const INVALID_PROFILE_CHARACTER_GLOBAL = /[<>:"/\\|?*\u0000-\u001f\u007f]/gu

/**
 * Validate a user-supplied project profile name.
 * Leading and trailing whitespace is trimmed; the returned name is the value used as the directory segment.
 * The rules are the portable subset safe on Windows and POSIX filesystems: one path segment, no reserved
 * dependency directory name, no control characters, and no trailing dot or space.
 * @param value - candidate profile name.
 * @returns the normalized name, or the first violated rule.
 */
export function checkProjectProfileName(value: string): ProjectProfileNameCheck {
  const name = value.trim()
  if (name.length === 0) return { kind: 'invalid', reason: 'empty' }
  if (name === '.' || name === '..' || name === 'node_modules') return { kind: 'invalid', reason: 'reserved' }
  if (/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/u.test(name)) return { kind: 'invalid', reason: 'control' }
  if (INVALID_PROFILE_CHARACTER.test(name)) return { kind: 'invalid', reason: 'invalid-character' }
  if (name.endsWith('.') || name.endsWith(' ')) return { kind: 'invalid', reason: 'trailing' }
  if (Array.from(name).length > PROJECT_PROFILE_NAME_MAX_LENGTH) return { kind: 'invalid', reason: 'too-long' }
  return { kind: 'valid', name }
}

/**
 * Generate the documented default profile name for a project: `<project display name>_desktop`.
 * File-name-forbidden characters in the display name become underscores; trailing dots and spaces are removed
 * so the result always satisfies {@link checkProjectProfileName}. Ordinary names are preserved exactly.
 * @param projectName - validated project display name.
 * @returns one valid profile directory name.
 */
export function defaultProjectProfileName(projectName: string): string {
  let stem = projectName.trim()
    .replace(INVALID_PROFILE_CHARACTER_GLOBAL, '_')
    .replace(/[. ]+$/u, '')
  if (stem === '' || stem === '.' || stem === '..') stem = 'project'
  let name = `${stem}${PROJECT_PROFILE_DEFAULT_SUFFIX}`
  if (Array.from(name).length > PROJECT_PROFILE_NAME_MAX_LENGTH) {
    const suffix = Array.from(PROJECT_PROFILE_DEFAULT_SUFFIX)
    const head = Array.from(stem).slice(0, PROJECT_PROFILE_NAME_MAX_LENGTH - suffix.length).join('')
    name = `${head.replace(/[. ]+$/u, '')}${PROJECT_PROFILE_DEFAULT_SUFFIX}`
  }
  const checked = checkProjectProfileName(name)
  return checked.kind === 'valid' ? checked.name : `${PROJECT_PROFILE_LEGACY_NAME}${PROJECT_PROFILE_DEFAULT_SUFFIX}`
}

/**
 * Absolute directory of one profile inside a project's data directory.
 * Callers validate the name first; this helper only joins the validated segment to the project's profile root.
 * @param layout - project layout.
 * @param name - validated profile name.
 * @returns `<project>/.dsh/profiles/<name>`.
 */
export function projectProfileDirectory(layout: ProjectLayout, name: string): string {
  return join(layout.profilesDir, name)
}

/** Path of the project-local selection state. */
function profileSelectionPath(layout: ProjectLayout): string {
  return join(layout.dataDir, PROJECT_PROFILE_SELECTION_FILENAME)
}

/**
 * Read the persisted current profile for a project.
 * A missing or malformed state file means no explicit choice yet; it does not invalidate the project.
 * @param layout - project layout.
 * @returns a valid persisted name, or undefined when absent/not usable.
 */
export async function readProjectProfileSelection(layout: ProjectLayout): Promise<string | undefined> {
  let raw: string
  try {
    raw = await readFile(profileSelectionPath(layout), 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw error
  }
  let value: unknown
  try {
    value = JSON.parse(raw)
  } catch {
    return undefined
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined
  const record = value as Record<string, unknown>
  if (record.formatVersion !== PROJECT_PROFILE_SELECTION_VERSION || typeof record.selected !== 'string') return undefined
  const checked = checkProjectProfileName(record.selected)
  return checked.kind === 'valid' && checked.name === record.selected ? checked.name : undefined
}

/**
 * Persist the selected project profile, replacing the small state file atomically.
 * @param layout - project layout.
 * @param name - a valid profile name.
 */
export async function writeProjectProfileSelection(layout: ProjectLayout, name: string): Promise<void> {
  const checked = checkProjectProfileName(name)
  if (checked.kind === 'invalid' || checked.name !== name) throw new Error(`invalid project profile name: ${JSON.stringify(name)}`)
  const path = profileSelectionPath(layout)
  const temporary = `${path}.${String(process.pid)}.tmp`
  await writeFile(temporary, `${JSON.stringify({ formatVersion: PROJECT_PROFILE_SELECTION_VERSION, selected: name }, undefined, 2)}\n`, { encoding: 'utf8', mode: 0o600 })
  await rename(temporary, path)
}

async function isDirectory(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory()
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'ENOENT' || code === 'ENOTDIR') return false
    throw error
  }
}

/**
 * List the usable profile directories directly under `<project>/.dsh/profiles`.
 * Missing profile root is an empty list; non-directories and names that do not satisfy the profile rules are ignored.
 * @param layout - project layout.
 * @returns sorted profile names.
 */
export async function listProjectProfileNames(layout: ProjectLayout): Promise<string[]> {
  let entries
  try {
    entries = await readdir(layout.profilesDir, { withFileTypes: true })
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'ENOENT' || code === 'ENOTDIR') return []
    throw error
  }
  return entries
    .filter(entry => entry.isDirectory())
    .map(entry => entry.name)
    .filter((name) => {
      const checked = checkProjectProfileName(name)
      return checked.kind === 'valid' && checked.name === name
    })
    .sort((left, right) => left.localeCompare(right))
}

/**
 * Resolve the profile a project should start with.
 * An explicit persisted choice always wins. Without one, use the generated `<name>_desktop`; an existing
 * legacy `project` directory remains usable when the generated default does not exist yet.
 * @param layout - project layout.
 * @param projectName - validated project display name.
 * @returns a valid profile name whose directory may still need initializing.
 */
export async function resolveProjectProfileName(layout: ProjectLayout, projectName: string): Promise<string> {
  const selected = await readProjectProfileSelection(layout)
  if (selected !== undefined) return selected
  const preferred = defaultProjectProfileName(projectName)
  if (!await isDirectory(projectProfileDirectory(layout, preferred))
    && await isDirectory(projectProfileDirectory(layout, PROJECT_PROFILE_LEGACY_NAME))) {
    return PROJECT_PROFILE_LEGACY_NAME
  }
  return preferred
}
