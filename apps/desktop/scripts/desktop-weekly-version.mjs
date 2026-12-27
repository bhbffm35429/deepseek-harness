/** DSHs desktop product versions use ISO-week identifiers such as `26w52a`. */
import { readFileSync } from 'node:fs'

const WEEKLY_VERSION_PATTERN = /^(?<year>\d{2})w(?<week>0[1-9]|[1-4]\d|5[0-3])(?<revision>[a-z])$/u

/**
 * Validate a DSHs weekly product version.
 * @param version - Product version expected to use `YYwWW<revision>`.
 * @returns The same version after validation.
 */
export function validateDesktopWeeklyVersion(version) {
  if (typeof version !== 'string' || !WEEKLY_VERSION_PATTERN.test(version)) {
    throw new Error(`desktop version: ${String(version)} is not a DSHs weekly version (YYwWW<revision>)`)
  }
  return version
}

/**
 * Test whether a value has the DSHs weekly product-version form.
 * @param version - Candidate version.
 * @returns True for `YYwWW<revision>`.
 */
export function isDesktopWeeklyVersion(version) {
  return typeof version === 'string' && WEEKLY_VERSION_PATTERN.test(version)
}

/**
 * Read the desktop product version from the manifest's `dshsVersion` field.
 * @param manifestPath - Path to `apps/desktop/package.json`.
 * @returns The validated DSHs weekly product version.
 */
export function readDesktopWeeklyVersion(manifestPath) {
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
  if (typeof manifest.dshsVersion !== 'string' || manifest.dshsVersion.trim() === '') {
    throw new Error(`desktop version: ${manifestPath} has no dshsVersion`)
  }
  return validateDesktopWeeklyVersion(manifest.dshsVersion.trim())
}

/**
 * Derive the four-part numeric Windows version that electron-builder can place in PE resources.
 * The major field is the two-digit year; the build field is `WW` followed by the revision ordinal
 * (`a` = 1), so `26w52a` becomes `26.0.0.5201`.
 * @param version - DSHs weekly product version.
 * @returns The numeric build field and its dot-separated four-part representation.
 */
export function desktopWeeklyWindowsVersion(version) {
  validateDesktopWeeklyVersion(version)
  const parts = WEEKLY_VERSION_PATTERN.exec(version)
  const buildNumber = String(Number(parts.groups.week) * 100 + parts.groups.revision.charCodeAt(0) - 96)
  return { buildNumber, version: `${Number(parts.groups.year)}.0.0.${buildNumber}` }
}
