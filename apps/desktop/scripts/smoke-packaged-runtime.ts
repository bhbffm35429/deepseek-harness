/** Validate the assembled application, including native Office conversion outside ASAR. */
import { dirname, join, relative } from 'node:path'
import { parseArgs } from 'node:util'
import { desktopArtifactOutput, resolveDesktopBuildTarget, resolveDesktopTargetBuildPaths, unpackedDesktopPaths } from './desktop-build-paths.mjs'
import { readDesktopRuntime, verifyDesktopRuntime } from '../src/runtime-tree.ts'
import { verifyWindowsCode } from './windows-runtime-signature.mjs'
import { smokePreparedRuntime } from './smoke-prepared-runtime.ts'
import { withWindowsShortPathCopy } from './smoke-short-path.ts'
import { resolveDesktopPackageTarget } from './package-target.ts'

const paths = resolveDesktopTargetBuildPaths()
const { values } = parseArgs({ options: { unsigned: { type: 'boolean', default: false }, 'skip-notarization': { type: 'boolean', default: false } }, allowPositionals: false })
const target = resolveDesktopBuildTarget()
const windows = target.startsWith('win-')
const artifacts = desktopArtifactOutput(paths, { unsigned: values.unsigned, skipNotarization: values['skip-notarization'] }).directory
const { executable, resources } = unpackedDesktopPaths(artifacts, target)
const descriptor = await verifyDesktopRuntime(paths.dsh, readDesktopRuntime(paths.dsh).release.version,
  resolveDesktopPackageTarget(target))
if (windows && !values.unsigned) await verifyWindowsCode(dirname(executable))
const packagedRoot = dirname(resources)
const runSmoke = (root: string) => smokePreparedRuntime(
  join(root, relative(packagedRoot, resources), 'app.asar', 'dsh'),
  join(root, relative(packagedRoot, executable)),
  join(root, relative(packagedRoot, resources), 'runtime'),
  descriptor,
)
if (windows && process.platform === 'win32' && descriptor.platform === 'win32' && descriptor.arch === process.arch) {
  // Python's lxml DLL loader enforces MAX_PATH for site-packages in the build-output tree.
  // Smoke a SHA-256-verified copy at a short temporary path, then remove only that copy.
  await withWindowsShortPathCopy(packagedRoot, runSmoke)
} else {
  await runSmoke(packagedRoot)
}
