/** Filesystem ownership for the Electron-managed desktop installation. */

import { join } from 'node:path'
import { resolveDshHome } from '@deepseek-ai/dsh-home-paths'

/** Stable desktop installation paths under the shared Harness home. */
export interface DesktopPaths {
  readonly profile: string
  readonly lock: string
}

/**
 * Resolve every Electron-owned path without changing the shared data roots.
 * @param dshHome - Harness home shared with npm-installed dsh.
 * @returns immutable desktop path set.
 */
export function resolveDesktopPaths(dshHome: string = resolveDshHome()): DesktopPaths {
  return {
    profile: join(dshHome, 'profiles', 'desktop'),
    lock: join(dshHome, 'profiles', 'desktop', 'lock'),
  }
}

/**
 * Resolve the Desktop-owned state paths for an explicitly located profile, such as a project profile.
 * @param profileDir - Profile directory owned by this Desktop shell.
 * @returns the profile directory and its recovery lock path.
 */
export function desktopPathsForProfile(profileDir: string): DesktopPaths {
  return {
    profile: profileDir,
    lock: join(profileDir, 'lock'),
  }
}
