/** Product identity and distribution policy for the DSHs Desktop shell. */

/** User-facing application name shown by Electron's about panel and shell-owned dialogs. */
export const DESKTOP_PRODUCT_NAME = 'DSHs Desktop'

/**
 * DSHs Desktop ships without self-update: packaged builds never contact the upstream
 * DeepSeek Harness release feed, check versions, download packages, or run installers.
 */
export const DESKTOP_SELF_UPDATE_ENABLED = false
