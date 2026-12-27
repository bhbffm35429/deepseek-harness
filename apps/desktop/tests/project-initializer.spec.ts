import { access, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import * as fs from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, sep } from 'node:path'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import { initializeProject } from '../src/project-initializer.ts'
import { PROJECT_DATA_DIRNAME } from '../src/project-layout.ts'
import {
  PROJECT_MANIFEST_FILENAME,
  PROJECT_MANIFEST_FORMAT_VERSION,
  isProjectId,
  readProjectManifest,
  serializeProjectManifest,
} from '../src/project-manifest.ts'

vi.mock('node:fs/promises', async original => ({ ...await original<typeof import('node:fs/promises')>() }))
afterEach(() => { vi.restoreAllMocks() })

async function fixtureRoot(name = 'project'): Promise<{ base: string; root: string }> {
  const base = await mkdtemp(join(tmpdir(), 'dshs-project-init-'))
  onTestFinished(() => rm(base, { recursive: true, force: true }))
  const root = join(base, name)
  await mkdir(root)
  return { base, root }
}

async function names(path: string): Promise<string[]> {
  return (await readdir(path)).sort()
}

it('creates the directory skeleton and a canonical manifest for an empty directory', async () => {
  const { base, root } = await fixtureRoot('My Project')
  const globalHome = join(base, 'global-home')
  await mkdir(globalHome)
  vi.stubEnv('DSH_HOME', globalHome)
  onTestFinished(() => { vi.unstubAllEnvs() })

  const before = Date.now()
  const result = await initializeProject(root)
  const after = Date.now()
  expect(result.kind).toBe('created')
  if (result.kind !== 'created') return
  expect(result.manifest).toMatchObject({
    formatVersion: PROJECT_MANIFEST_FORMAT_VERSION,
    name: 'My Project',
  })
  expect(isProjectId(result.manifest.id)).toBe(true)
  expect(result.manifest.createdAt).toBe(result.manifest.updatedAt)
  expect(result.manifest.createdAt).toBeGreaterThanOrEqual(before)
  expect(result.manifest.createdAt).toBeLessThanOrEqual(after)
  expect(result.layout.rootDir).toBe(root)
  expect(result.layout.manifestPath).toBe(join(root, PROJECT_MANIFEST_FILENAME))

  const raw = await readFile(result.layout.manifestPath, 'utf8')
  expect(raw.endsWith('\n')).toBe(true)
  expect(raw).toBe(serializeProjectManifest(result.manifest))
  expect(await readProjectManifest(result.layout.manifestPath)).toEqual({
    kind: 'ready', manifest: result.manifest, manifestPath: result.layout.manifestPath, rootDir: root,
  })

  expect(await names(root)).toEqual([PROJECT_DATA_DIRNAME, PROJECT_MANIFEST_FILENAME].sort())
  expect(await names(result.layout.dataDir)).toEqual(['attachments', 'profiles', 'sessions', 'skills', 'storages'])
  expect(await names(result.layout.profilesDir)).toEqual(['My Project_desktop'])
  expect(await names(join(result.layout.profilesDir, 'My Project_desktop'))).toEqual([])
  expect(await names(result.layout.sessionsDir)).toEqual([])
  expect(await names(result.layout.storagesDir)).toEqual([])
  expect(await names(result.layout.attachmentsDir)).toEqual([])
  expect(await names(result.layout.skillsDir)).toEqual([])
  expect(await names(globalHome)).toEqual([])
})

it('preserves existing source files and existing .dsh content while adding only what is missing', async () => {
  const { root } = await fixtureRoot('existing')
  await mkdir(join(root, 'src'), { recursive: true })
  await mkdir(join(root, PROJECT_DATA_DIRNAME, 'skills'), { recursive: true })
  await writeFile(join(root, 'README.md'), 'readme\n')
  await writeFile(join(root, 'src', 'main.ts'), 'export const ready = true\n')
  await writeFile(join(root, PROJECT_DATA_DIRNAME, 'skills', 'team.md'), 'existing skill\n')

  const result = await initializeProject(root, { name: '  Renamed Project  ' })
  expect(result.kind).toBe('created')
  if (result.kind !== 'created') return
  expect(result.manifest.name).toBe('Renamed Project')
  expect(await readFile(join(root, 'README.md'), 'utf8')).toBe('readme\n')
  expect(await readFile(join(root, 'src', 'main.ts'), 'utf8')).toBe('export const ready = true\n')
  expect(await readFile(join(root, PROJECT_DATA_DIRNAME, 'skills', 'team.md'), 'utf8')).toBe('existing skill\n')
  expect(await names(result.layout.dataDir)).toEqual(['attachments', 'profiles', 'sessions', 'skills', 'storages'])
  expect(await names(join(root, 'src'))).toEqual(['main.ts'])
})

it('accepts a trailing separator and resolves the root to the same directory', async () => {
  const { root } = await fixtureRoot('trailing')
  const result = await initializeProject(root + sep)
  expect(result.kind).toBe('created')
  if (result.kind === 'created') expect(result.layout.rootDir).toBe(root)
})

it.each([
  ['', 'empty'],
  ['   ', 'empty'],
  ['line\nbreak', 'control'],
  ['tab\tname', 'control'],
  ['x'.repeat(121), 'too-long'],
])('rejects an invalid explicit name %j without creating anything', async (name, reason) => {
  const { root } = await fixtureRoot()
  const result = await initializeProject(root, { name })
  expect(result).toMatchObject({ kind: 'failed', error: { problem: { kind: 'invalid-name', reason }, leftovers: [] } })
  expect(await names(root)).toEqual([])
})

it('reports a missing root and a non-directory root without writing anything', async () => {
  const base = await mkdtemp(join(tmpdir(), 'dshs-project-init-'))
  onTestFinished(() => rm(base, { recursive: true, force: true }))
  const missing = join(base, 'missing')
  expect(await initializeProject(missing)).toMatchObject({
    kind: 'failed',
    error: {
      name: 'ProjectInitializationError',
      code: 'PROJECT_INITIALIZATION_ROOT_MISSING',
      problem: { kind: 'root-missing', rootDir: missing },
      leftovers: [],
    },
  })
  const fileRoot = join(base, 'file-root')
  await writeFile(fileRoot, 'not a directory\n')
  expect(await initializeProject(fileRoot)).toMatchObject({
    kind: 'failed', error: { problem: { kind: 'root-not-directory', rootDir: fileRoot }, leftovers: [] },
  })
  expect(await readFile(fileRoot, 'utf8')).toBe('not a directory\n')
})

it('never overwrites an existing manifest and leaves its directory untouched', async () => {
  const { root } = await fixtureRoot()
  const manifestPath = join(root, PROJECT_MANIFEST_FILENAME)
  const original = '{ "marker": true }\n'
  await writeFile(manifestPath, original)

  const first = await initializeProject(root)
  expect(first).toMatchObject({ kind: 'exists' })
  expect(await readFile(manifestPath, 'utf8')).toBe(original)
  expect(await names(root)).toEqual([PROJECT_MANIFEST_FILENAME])
  expect(await names(join(root, PROJECT_DATA_DIRNAME)).catch(() => [])).toEqual([])

  const second = await initializeProject(root, { name: 'ignored' })
  expect(second).toMatchObject({ kind: 'exists' })
  expect(await readFile(manifestPath, 'utf8')).toBe(original)
  expect(await initializeProject(root, { name: '   ' })).toMatchObject({ kind: 'exists' })
})

it('treats a second initialization as an existing project and leaves the manifest bytes unchanged', async () => {
  const { root } = await fixtureRoot()
  const first = await initializeProject(root)
  expect(first.kind).toBe('created')
  if (first.kind !== 'created') return
  const original = await readFile(first.layout.manifestPath, 'utf8')
  expect(await initializeProject(root, { name: 'Another Name' })).toEqual({ kind: 'exists', layout: first.layout })
  expect(await readFile(first.layout.manifestPath, 'utf8')).toBe(original)
})

it('rejects a conflicting .dsh path without creating a manifest or touching the existing file', async () => {
  const { root } = await fixtureRoot()
  const conflict = join(root, PROJECT_DATA_DIRNAME)
  await writeFile(conflict, 'user file\n')
  const result = await initializeProject(root)
  expect(result).toMatchObject({
    kind: 'failed', error: { problem: { kind: 'layout-conflict', path: conflict }, leftovers: [] },
  })
  expect(await readFile(conflict, 'utf8')).toBe('user file\n')
  expect(await names(root)).toEqual([PROJECT_DATA_DIRNAME])
  await expect(access(join(root, PROJECT_MANIFEST_FILENAME))).rejects.toMatchObject({ code: 'ENOENT' })
})

it('rolls back only the empty directories it created after a later directory conflict', async () => {
  const { root } = await fixtureRoot()
  const dataDir = join(root, PROJECT_DATA_DIRNAME)
  const sessionsFile = join(dataDir, 'sessions')
  const keepFile = join(dataDir, 'keep.txt')
  await mkdir(dataDir)
  await writeFile(sessionsFile, 'user sessions file\n')
  await writeFile(keepFile, 'keep me\n')

  const result = await initializeProject(root)
  expect(result).toMatchObject({
    kind: 'failed', error: { problem: { kind: 'layout-conflict', path: sessionsFile }, leftovers: [] },
  })
  expect(await readFile(sessionsFile, 'utf8')).toBe('user sessions file\n')
  expect(await readFile(keepFile, 'utf8')).toBe('keep me\n')
  expect(await names(dataDir)).toEqual(['keep.txt', 'sessions'])
  expect(await names(root)).toEqual([PROJECT_DATA_DIRNAME])
  await expect(access(join(root, PROJECT_MANIFEST_FILENAME))).rejects.toMatchObject({ code: 'ENOENT' })
})

it('cleans up created directories when opening the manifest for exclusive creation fails', async () => {
  const { root } = await fixtureRoot()
  const manifestPath = join(root, PROJECT_MANIFEST_FILENAME)
  vi.spyOn(fs, 'open').mockRejectedValueOnce(Object.assign(new Error('disk full'), { code: 'ENOSPC' }))

  const result = await initializeProject(root)
  expect(result).toMatchObject({
    kind: 'failed',
    error: { problem: { kind: 'write-failed', manifestPath }, leftovers: [] },
  })
  expect(await names(root)).toEqual([])
})

it('removes a partially written manifest after a write failure and leaves no created directory behind', async () => {
  const { root } = await fixtureRoot()
  const manifestPath = join(root, PROJECT_MANIFEST_FILENAME)
  const originalOpen = fs.open
  vi.spyOn(fs, 'open').mockImplementation(async (...args) => {
    const handle = await originalOpen(...args)
    if (args[0] === manifestPath) {
      Object.defineProperty(handle, 'writeFile', {
        value: async () => { throw new Error('disk full while writing') },
      })
    }
    return handle
  })

  const result = await initializeProject(root)
  expect(result).toMatchObject({
    kind: 'failed', error: { problem: { kind: 'write-failed', manifestPath }, leftovers: [] },
  })
  expect(await names(root)).toEqual([])
})
