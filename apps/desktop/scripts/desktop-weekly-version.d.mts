/** Validate a DSHs weekly product version, `YYwWW<revision>`. */
export function validateDesktopWeeklyVersion(version: string): string

/** Test whether a value has the DSHs weekly product-version form. */
export function isDesktopWeeklyVersion(version: unknown): version is string

/** Read the validated desktop product version from the manifest's `dshsVersion` field. */
export function readDesktopWeeklyVersion(manifestPath: string): string

/**
 * Derive the numeric Windows version fields for a DSHs weekly version.
 * @param version - DSHs weekly product version.
 * @returns The numeric build field and its four-part representation.
 */
export function desktopWeeklyWindowsVersion(version: string): { readonly buildNumber: string; readonly version: string }
