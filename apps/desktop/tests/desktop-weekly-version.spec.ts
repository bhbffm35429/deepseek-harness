/** DSHs weekly product version and the semver-limited electron-builder fields derived from it. */
import { readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { AppInfo, Packager } from 'app-builder-lib'
import { expect, it } from 'vitest'
import { createElectronBuilderConfig } from '../scripts/electron-builder-config.mjs'
import { DESKTOP_BUILD_VERSION_ENV, resolveDesktopBuildVersion, validateDesktopBuildVersion } from '../scripts/desktop-build-version.mjs'
import {
  desktopWeeklyWindowsVersion,
  isDesktopWeeklyVersion,
  readDesktopWeeklyVersion,
  validateDesktopWeeklyVersion,
} from '../scripts/desktop-weekly-version.mjs'

const manifestPath = join(import.meta.dirname, '..', 'package.json')

it('reads the DSHs weekly product version separately from the dsh runtime version', () => {
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as { version: string; dshsVersion: string }
  expect(manifest.dshsVersion).toBe('26w52b')
  expect(manifest.version).not.toBe(manifest.dshsVersion)
  expect(readDesktopWeeklyVersion(manifestPath)).toBe(manifest.dshsVersion)
})

it.each(['26w52a', '27w01z', '26w53q'])('accepts %s as a weekly product version', (version) => {
  expect(isDesktopWeeklyVersion(version)).toBe(true)
  expect(validateDesktopWeeklyVersion(version)).toBe(version)
})

it.each(['', '26w5a', '26w54a', '26w52', '26w52A', '26.52.0', 'v26w52a'])('rejects %j as a weekly product version', (version) => {
  expect(isDesktopWeeklyVersion(version)).toBe(false)
  expect(() => validateDesktopWeeklyVersion(version)).toThrow(/is not a DSHs weekly version/u)
})

it('derives a four-part numeric Windows version for the weekly version', () => {
  expect(desktopWeeklyWindowsVersion('26w52a')).toEqual({ buildNumber: '5201', version: '26.0.0.5201' })
})

it('accepts the weekly version as the default build version while keeping semver build overrides', () => {
  expect(validateDesktopBuildVersion('26w52a', '0.4.0-alpha.1')).toBe('26w52a')
  expect(resolveDesktopBuildVersion({}, '0.4.0-alpha.1', '26w52a')).toBe('26w52a')
  expect(resolveDesktopBuildVersion({ [DESKTOP_BUILD_VERSION_ENV]: '26w52a' }, '0.4.0-alpha.1')).toBe('26w52a')
  expect(resolveDesktopBuildVersion(
    { [DESKTOP_BUILD_VERSION_ENV]: '0.4.0-alpha.1.20260921.1' }, '0.4.0-alpha.1', '26w52a',
  )).toBe('0.4.0-alpha.1.20260921.1')
})

it('uses the weekly version for packaged metadata and numeric Windows fields', () => {
  const version = readDesktopWeeklyVersion(manifestPath)
  const windowsVersion = desktopWeeklyWindowsVersion(version)
  const config = createElectronBuilderConfig({
    DSH_DESKTOP_APP_ID: 'com.example.weekly-version', DSH_DESKTOP_UNSIGNED: '1',
  }, 'win32', 'arm64')
  expect(config.extraMetadata.version).toBe(version)
  expect(config.extraMetadata.shortVersion).toBe(windowsVersion.version)
  expect(config.extraMetadata.shortVersionWindows).toBe(windowsVersion.version)
  expect(config.buildVersion).toBe(version)
  expect(config.buildNumber).toBe(windowsVersion.buildNumber)
  expect(config.artifactName).toBe('DSHs-${version}-${os}-${arch}-unsigned.${ext}')

  const metadata = { ...JSON.parse(readFileSync(manifestPath, 'utf8')) as object, ...config.extraMetadata }
  const packager = new Packager({ projectDir: tmpdir() })
  Object.defineProperties(packager, {
    config: { value: config },
    metadata: { value: metadata },
  })
  const appInfo = new AppInfo(packager, undefined)
  expect(appInfo.version).toBe(version)
  expect(appInfo.shortVersion).toBe(windowsVersion.version)
  expect(appInfo.shortVersionWindows).toBe(windowsVersion.version)
  expect(appInfo.getVersionInWeirdWindowsForm()).toBe(windowsVersion.version)
})
