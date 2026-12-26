/** Fixed product identity for the DSHs Desktop fork. */

/** Display product name used by Electron, installers, and user-facing shell copy. */
export const DESKTOP_PRODUCT_NAME = 'DSHs Desktop'

/** Electron application identifier shared by packaged platforms. */
export const DESKTOP_APP_ID = 'com.dshs.desktop'

/** Windows executable base name, without the `.exe` suffix. */
export const DESKTOP_WINDOWS_EXECUTABLE_NAME = 'DSHs'

/** Linux executable and desktop-entry base name. */
export const DESKTOP_LINUX_EXECUTABLE_NAME = 'dshs'

/** Artifact filename prefix (`DSHs-<version>-<os>-<arch>...`). */
export const DESKTOP_ARTIFACT_PREFIX = 'DSHs'

/** DSHs builds never read an update feed, download updates, or install them. */
export const DESKTOP_SELF_UPDATE_ENABLED = false
