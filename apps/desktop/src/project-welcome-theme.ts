/** Read the official persisted ui-theme preference without starting a Host. */

import { join } from 'node:path'
import { loadOptionalPatches } from '@deepseek-ai/dsh-app-boot'

/** Theme choices accepted by the official ui-theme settings namespace. */
export type DesktopThemePreference = 'light' | 'dark' | 'system'

/** Settings namespace and field that own the application appearance preference. */
const THEME_NAMESPACE = 'ui-theme'
const THEME_FIELD = 'preference'
const PATCH_FILE = 'cordis.patch.yml'

function isThemePreference(value: unknown): value is DesktopThemePreference {
  return value === 'light' || value === 'dark' || value === 'system'
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

type PatchRow = NonNullable<ReturnType<typeof loadOptionalPatches>>[number]

/** The fields of a patch row or inserted entry that carry a settings preference. */
interface ThemeRow {
  readonly id?: unknown
  readonly config?: unknown
  readonly insert?: readonly unknown[]
}

/**
 * Read the preference carried by one patch row or inserted entry.
 * @param row - Patch row, possibly targeting the ui-theme entry.
 * @returns the chosen preference, or undefined when the row does not describe ui-theme.
 */
function rowPreference(row: ThemeRow): DesktopThemePreference | undefined {
  if (row.id !== THEME_NAMESPACE) return undefined
  const config: unknown = row.config
  const value = isRecord(config) ? config[THEME_FIELD] : undefined
  if (isThemePreference(value)) return value
  if (value !== undefined) console.warn('desktop theme: invalid ui-theme preference; using system appearance')
  // A ui-theme override replaces the whole config, and the schema defaults a missing preference to system.
  return 'system'
}

/**
 * Scan patch rows in application order; the last ui-theme row wins.
 * @param rows - Patch rows of one layer.
 * @param current - Preference inherited from earlier layers.
 * @returns the effective preference after this layer.
 */
function layerPreference(
  rows: readonly ThemeRow[] | undefined,
  current: DesktopThemePreference | undefined,
): DesktopThemePreference | undefined {
  if (rows === undefined) return current
  let found = current
  for (const row of rows) {
    const direct = rowPreference(row)
    if (direct !== undefined) found = direct
    if (Array.isArray(row.insert)) {
      for (const entry of row.insert) {
        if (!isRecord(entry)) continue
        const inserted = rowPreference({ id: entry.id, config: entry.config })
        if (inserted !== undefined) found = inserted
      }
    }
  }
  return found
}

function readLayer(file: string): PatchRow[] | undefined {
  try {
    return loadOptionalPatches('dshs desktop theme', file)
  } catch (error) {
    console.warn(`desktop theme: ignoring theme settings in ${file}`, error)
    return undefined
  }
}

/**
 * Read the official persisted ui-theme preference from a profile patch and the home patch that overrides it.
 * The profile patch and home patch are the same settings document the Host reads; no separate Desktop preference exists.
 * @param profileDir - Profile whose settings document applies.
 * @param dshHome - Shared DSH home carrying the home-level patch.
 * @returns persisted preference, or `system` when no valid preference is present or a patch cannot be read.
 */
export function readDesktopThemePreference(profileDir: string, dshHome: string): DesktopThemePreference {
  const inherited = layerPreference(readLayer(join(profileDir, PATCH_FILE)), undefined)
  const effective = layerPreference(readLayer(join(dshHome, PATCH_FILE)), inherited)
  return effective ?? 'system'
}
