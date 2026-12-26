/**
 * Rasterize the committed DSHs Desktop placeholder icon sources into the packaging PNGs
 * and the multi-size Windows tray ICO.
 *
 * Run from `apps/desktop`: `pnpm run render:app-icons`.
 */

import { readFile, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import sharp from 'sharp'
import { packIco, renderTrayIconEntries, TRAY_ICON_PATHS } from './render-tray-icon.ts'

/** Square edges of the placeholder packaging PNGs. */
export const APP_ICON_PNG_SIZE = 1024

/** Committed PNG targets rendered from `resources/icon.svg`. */
export const APP_ICON_PNG_PATHS = {
  source: fileURLToPath(new URL('../resources/icon.svg', import.meta.url)),
  windows: fileURLToPath(new URL('../resources/icon-windows.png', import.meta.url)),
  macOS: fileURLToPath(new URL('../resources/icon-macos.png', import.meta.url)),
  icon: fileURLToPath(new URL('../resources/icon.png', import.meta.url)),
} as const

/** Installer banner and sidebar PNGs rendered from the committed placeholder SVGs. */
export const INSTALLER_ASSET_PATHS = {
  lightSource: fileURLToPath(new URL('../installer/assets/brand-light.svg', import.meta.url)),
  darkSource: fileURLToPath(new URL('../installer/assets/brand-dark.svg', import.meta.url)),
  sidebarSource: fileURLToPath(new URL('../installer/assets/uninstaller-sidebar.svg', import.meta.url)),
  light: fileURLToPath(new URL('../installer/assets/brand.png', import.meta.url)),
  light2x: fileURLToPath(new URL('../installer/assets/brand-2x.png', import.meta.url)),
  dark: fileURLToPath(new URL('../installer/assets/brand-dark.png', import.meta.url)),
  dark2x: fileURLToPath(new URL('../installer/assets/brand-dark-2x.png', import.meta.url)),
  sidebar: fileURLToPath(new URL('../installer/assets/uninstaller-sidebar.png', import.meta.url)),
} as const

/**
 * Rasterize one square SVG source into a PNG.
 * @param svg - SVG document.
 * @param size - Output edge length in pixels.
 * @returns PNG bytes.
 */
export async function renderAppIconPng(svg: Buffer, size: number = APP_ICON_PNG_SIZE): Promise<Buffer> {
  return sharp(svg, { density: 72 }).resize(size, size).png().toBuffer()
}

/**
 * Rasterize one SVG source at an exact pixel size (the installer banners use 1x and 2x files).
 * @param svg - SVG document.
 * @param width - Output width in pixels.
 * @param height - Output height in pixels.
 * @returns PNG bytes.
 */
export async function renderInstallerAsset(svg: Buffer, width: number, height: number): Promise<Buffer> {
  return sharp(svg, { density: 72 }).resize(width, height).png().toBuffer()
}

async function main(): Promise<void> {
  const appIcon = await readFile(APP_ICON_PNG_PATHS.source)
  const png = await renderAppIconPng(appIcon)
  await Promise.all([
    writeFile(APP_ICON_PNG_PATHS.windows, png),
    writeFile(APP_ICON_PNG_PATHS.macOS, png),
    writeFile(APP_ICON_PNG_PATHS.icon, png),
  ])
  const entries = await renderTrayIconEntries(await readFile(TRAY_ICON_PATHS.source))
  await writeFile(TRAY_ICON_PATHS.output, packIco(entries))
  const [light, dark, sidebar] = await Promise.all([
    readFile(INSTALLER_ASSET_PATHS.lightSource),
    readFile(INSTALLER_ASSET_PATHS.darkSource),
    readFile(INSTALLER_ASSET_PATHS.sidebarSource),
  ])
  await Promise.all([
    writeFile(INSTALLER_ASSET_PATHS.light, await renderInstallerAsset(light, 600, 196)),
    writeFile(INSTALLER_ASSET_PATHS.light2x, await renderInstallerAsset(light, 1200, 392)),
    writeFile(INSTALLER_ASSET_PATHS.dark, await renderInstallerAsset(dark, 600, 196)),
    writeFile(INSTALLER_ASSET_PATHS.dark2x, await renderInstallerAsset(dark, 1200, 392)),
    writeFile(INSTALLER_ASSET_PATHS.sidebar, await renderInstallerAsset(sidebar, 164, 314)),
  ])
  console.info(`app icons: wrote ${APP_ICON_PNG_SIZE}px PNGs, ${entries.length} tray ICO bitmaps, and installer placeholder art`)
}

if (process.argv[1] !== undefined && import.meta.filename === process.argv[1]) await main()
