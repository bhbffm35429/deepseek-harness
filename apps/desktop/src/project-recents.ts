/** Global recent-project index under DSH_HOME; malformed caches degrade without hiding valid records. */

import { mkdir, readFile } from 'node:fs/promises'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { withFileLock, writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'
import { resolveDshHome } from '@deepseek-ai/dsh-home-paths'
import { projectPathKey } from './project-layout.ts'
import { checkProjectName, isProjectId } from './project-manifest.ts'

/** Current global recent-project index format version. */
export const RECENT_PROJECTS_FORMAT_VERSION = 1

/** Default maximum number of remembered projects. */
export const RECENT_PROJECTS_LIMIT = 20

/**
 * Resolve the global recent-project index path without creating anything.
 * @param dshHome - Shared DSH home; defaults to the configured DSH_HOME or `~/.dsh`.
 * @returns `<dshHome>/dshs/projects.json`.
 */
export function resolveRecentProjectsPath(dshHome: string = resolveDshHome()): string {
  return join(resolve(dshHome), 'dshs', 'projects.json')
}

/** One remembered project; the manifest path is the deduplication key. */
export interface RecentProjectRecord {
  readonly manifestPath: string
  readonly id: string
  readonly name: string
  readonly lastOpenedAt: number
}

/** Non-fatal condition encountered while reading or updating the index. */
export type RecentProjectsProblem =
  | { readonly kind: 'read' }
  | { readonly kind: 'invalid-json' }
  | { readonly kind: 'invalid-document' }
  | { readonly kind: 'unsupported-version'; readonly formatVersion: number }
  | { readonly kind: 'write'; readonly operation: 'record' | 'remove' }

/** Valid recent projects plus any degradation or write failure; no cache error is an exception. */
export interface RecentProjectsSnapshot {
  /** Valid records, newest first, deduplicated by manifest path and capped at the store limit. */
  readonly projects: readonly RecentProjectRecord[]
  /** Malformed record entries ignored during the most recent read; 0 after a clean write. */
  readonly skipped: number
  /** When present, why the cache could not be read or updated; present records remain usable. */
  readonly problem?: RecentProjectsProblem
}

/** Recent-project store options; both fields are explicit for tests and alternate hosts. */
export interface RecentProjectsStoreOptions {
  /** Index file path; omitted uses {@link resolveRecentProjectsPath}. */
  readonly path?: string
  /** Maximum retained records; omitted uses {@link RECENT_PROJECTS_LIMIT}. Must be a positive safe integer. */
  readonly limit?: number
}

function snapshot(
  projects: readonly RecentProjectRecord[],
  skipped: number,
  problem?: RecentProjectsProblem,
): RecentProjectsSnapshot {
  if (problem === undefined) return { projects, skipped }
  return { projects, skipped, problem }
}

function isJsonObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function readRecord(value: unknown): RecentProjectRecord | undefined {
  if (!isJsonObject(value)) return undefined
  const manifestPath = value.manifestPath
  if (typeof manifestPath !== 'string' || !isAbsolute(manifestPath)) return undefined
  const id = value.id
  if (!isProjectId(id)) return undefined
  const name = value.name
  if (typeof name !== 'string') return undefined
  const checkedName = checkProjectName(name)
  if (checkedName.kind === 'invalid') return undefined
  const lastOpenedAt = value.lastOpenedAt
  if (typeof lastOpenedAt !== 'number' || !Number.isSafeInteger(lastOpenedAt) || lastOpenedAt < 0) return undefined
  return { manifestPath: resolve(manifestPath), id: id.toLowerCase(), name: checkedName.name, lastOpenedAt }
}

function inspectRecentProjects(raw: string, limit: number): RecentProjectsSnapshot {
  let document: unknown
  try {
    document = JSON.parse(raw.startsWith('\uFEFF') ? raw.slice(1) : raw)
  } catch (_error) {
    // Index contents are untrusted cache data; diagnostics keep only the failure category.
    return snapshot([], 0, { kind: 'invalid-json' })
  }
  if (!isJsonObject(document)) return snapshot([], 0, { kind: 'invalid-document' })
  const formatVersion = document.formatVersion
  if (typeof formatVersion !== 'number' || !Number.isSafeInteger(formatVersion)) {
    return snapshot([], 0, { kind: 'invalid-document' })
  }
  if (formatVersion !== RECENT_PROJECTS_FORMAT_VERSION) {
    return snapshot([], 0, { kind: 'unsupported-version', formatVersion })
  }
  if (!Array.isArray(document.projects)) return snapshot([], 0, { kind: 'invalid-document' })

  const valid: RecentProjectRecord[] = []
  let skipped = 0
  for (const candidate of document.projects) {
    const record = readRecord(candidate)
    if (record === undefined) {
      skipped += 1
      continue
    }
    valid.push(record)
  }
  valid.sort((left, right) => right.lastOpenedAt - left.lastOpenedAt)
  const seen = new Set<string>()
  const projects: RecentProjectRecord[] = []
  for (const record of valid) {
    const key = projectPathKey(record.manifestPath)
    if (seen.has(key)) continue
    seen.add(key)
    projects.push(record)
    if (projects.length === limit) break
  }
  return snapshot(projects, skipped)
}

function serializeRecentProjects(projects: readonly RecentProjectRecord[]): string {
  return `${JSON.stringify({ formatVersion: RECENT_PROJECTS_FORMAT_VERSION, projects }, undefined, 2)}\n`
}

/**
 * Read, update, and remove entries in the global recent-project cache.
 * Reads never throw for missing, corrupt, or unreadable files; they return an empty or partial
 * snapshot with a problem. Updates use a cross-process writer lock and atomic replacement.
 * Invalid JSON or a malformed document is repaired by the next successful update; an unsupported
 * index format version is never overwritten.
 */
export class RecentProjectsStore {
  readonly path: string
  readonly limit: number

  /** @param options - Explicit index path and retention limit; omitted values use the global defaults. */
  constructor(options: RecentProjectsStoreOptions = {}) {
    this.path = resolve(options.path ?? resolveRecentProjectsPath())
    const limit = options.limit ?? RECENT_PROJECTS_LIMIT
    if (!Number.isSafeInteger(limit) || limit < 1) {
      throw /* plain-error: limit is an in-process caller option; an invalid value is a programming error. */ new RangeError(
        `recent projects: limit must be a positive safe integer, got ${String(limit)}`,
      )
    }
    this.limit = limit
  }

  /**
   * Read the index without creating or repairing its file.
   * @returns valid projects in newest-first order and any non-fatal problem.
   */
  async read(): Promise<RecentProjectsSnapshot> {
    let raw: string
    try {
      raw = await readFile(this.path, 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return snapshot([], 0)
      return snapshot([], 0, { kind: 'read' })
    }
    return inspectRecentProjects(raw, this.limit)
  }

  /**
   * Insert or replace one project by manifest path, then keep the newest entries up to the store limit.
   * Unreadable or unsupported-version indexes are left untouched and returned as a problem.
   * @param entry - Complete recent-project record; its manifest path is resolved before deduplication.
   * @returns the updated list, or the prior valid snapshot with a problem when reading or writing fails.
   */
  async record(entry: RecentProjectRecord): Promise<RecentProjectsSnapshot> {
    const next: RecentProjectRecord = {
      manifestPath: resolve(entry.manifestPath),
      id: entry.id.toLowerCase(),
      name: entry.name,
      lastOpenedAt: entry.lastOpenedAt,
    }
    return this.mutate('record', (projects) => {
      const key = projectPathKey(next.manifestPath)
      const merged = [next, ...projects.filter(project => projectPathKey(project.manifestPath) !== key)]
      merged.sort((left, right) => right.lastOpenedAt - left.lastOpenedAt)
      return merged.slice(0, this.limit)
    })
  }

  /**
   * Remove one project by manifest path.
   * @param manifestPath - Manifest path to forget; matching uses the same normalized key as recording.
   * @returns the remaining list, or the prior valid snapshot with a problem when reading or writing fails.
   */
  async remove(manifestPath: string): Promise<RecentProjectsSnapshot> {
    const key = projectPathKey(resolve(manifestPath))
    return this.mutate('remove', projects => projects.filter(project => projectPathKey(project.manifestPath) !== key))
  }

  private async mutate(
    operation: 'record' | 'remove',
    update: (projects: readonly RecentProjectRecord[]) => readonly RecentProjectRecord[],
  ): Promise<RecentProjectsSnapshot> {
    const before = await this.read()
    if (before.problem !== undefined) {
      const kind = before.problem.kind
      if (kind !== 'invalid-json' && kind !== 'invalid-document') return before
    }
    try {
      await mkdir(dirname(this.path), { recursive: true, mode: 0o700 })
      return await withFileLock(this.path, async () => {
        const current = await this.read()
        if (current.problem !== undefined) {
          const kind = current.problem.kind
          if (kind !== 'invalid-json' && kind !== 'invalid-document') return current
        }
        const projects = update(current.projects)
        await writeFileAtomic(this.path, serializeRecentProjects(projects), { mode: 0o600, dirMode: 0o700 })
        return snapshot(projects, 0)
      })
    } catch (_error) {
      return snapshot(before.projects, before.skipped, { kind: 'write', operation })
    }
  }
}
