/** Protect a shared DSH_HOME from DSHs 0.4 upgrading storage that DSH NEXT still reads. */

import { access, readFile } from 'node:fs/promises'
import { join } from 'node:path'

/** Storage domains whose 0.4 layout is newer than DSH NEXT 2.0.29-next can read. */
const SHARED_STORAGE_DOMAINS = [
  { domain: 'workspace', filename: 'workspace.json', expected: 3 },
  { domain: 'schedule', filename: 'schedule.json', expected: 3 },
] as const

/** A shared home that DSHs 0.4 would silently migrate out from under DSH NEXT. */
export interface SharedDshHomeConflict {
  readonly domain: 'workspace' | 'schedule'
  readonly path: string
  readonly found: number | undefined
  readonly expected: number
}

/** Result of checking the ordinary global Desktop DSH_HOME before launching its Host. */
export type SharedDshHomeCheck =
  | { readonly kind: 'compatible' }
  | { readonly kind: 'incompatible'; readonly conflict: SharedDshHomeConflict }

function numericVersion(value: unknown): number | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined
  const unit = (value as Record<string, unknown>).unit
  if (typeof unit !== 'object' || unit === null || Array.isArray(unit)) return undefined
  const version = (unit as Record<string, unknown>).version
  return typeof version === 'number' && Number.isSafeInteger(version) ? version : undefined
}

/**
 * Inspect the default JSON storage domains that 0.4 upgrades in place.
 * A missing file or a file already at the version DSHs expects is compatible. Any other stored version
 * blocks the global Host before it can write. Project Hosts redirect these roots and stay usable.
 * @param dshHome - resolved Harness home that the global Desktop Host would use.
 * @returns compatibility verdict, including the first incompatible domain.
 */
export async function inspectSharedDshHome(dshHome: string): Promise<SharedDshHomeCheck> {
  for (const { domain, filename, expected } of SHARED_STORAGE_DOMAINS) {
    const path = join(dshHome, 'storages', filename)
    try {
      await access(path)
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (code === 'ENOENT' || code === 'ENOTDIR') continue
      throw error
    }
    let raw: string
    try {
      raw = await readFile(path, 'utf8')
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (code === 'ENOENT' || code === 'ENOTDIR') continue
      throw error
    }
    let value: unknown
    try {
      value = JSON.parse(raw)
    } catch {
      // Let the Host's own storage validation report malformed JSON; DSHs must not launch and overwrite it.
      return { kind: 'incompatible', conflict: { domain, path, found: undefined, expected } }
    }
    const version = numericVersion(value)
    if (version !== expected) return { kind: 'incompatible', conflict: { domain, path, found: version, expected } }
  }
  return { kind: 'compatible' }
}
