import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, sep } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import {
  PROJECT_DATA_DIRNAME,
  isPathWithin,
  projectPathKey,
  resolveCanonicalProjectLayout,
  resolveProjectLayout,
  resolveProjectLayoutForRoot,
} from '../src/project-layout.ts'
import { PROJECT_MANIFEST_FILENAME } from '../src/project-manifest.ts'

const POSIX = { platform: 'posix' as const }
const WIN32 = { platform: 'win32' as const }

it('derives every project data directory from the manifest location', () => {
  const root = join(tmpdir(), 'dshs-layout', 'demo')
  const manifestPath = join(root, PROJECT_MANIFEST_FILENAME)
  expect(resolveProjectLayout(manifestPath)).toEqual({
    manifestPath,
    rootDir: root,
    dataDir: join(root, PROJECT_DATA_DIRNAME),
    profileDir: join(root, PROJECT_DATA_DIRNAME, 'profiles', 'project'),
    sessionsDir: join(root, PROJECT_DATA_DIRNAME, 'sessions'),
    storagesDir: join(root, PROJECT_DATA_DIRNAME, 'storages'),
    attachmentsDir: join(root, PROJECT_DATA_DIRNAME, 'attachments'),
    skillsDir: join(root, PROJECT_DATA_DIRNAME, 'skills'),
  })
})

it('accepts a root, alternate separators, and dot segments without touching the filesystem', async () => {
  const root = join(tmpdir(), 'dshs-layout', 'demo')
  const manifestPath = join(root, PROJECT_MANIFEST_FILENAME)
  expect(resolveProjectLayoutForRoot(join(root, '.', ''))).toEqual(resolveProjectLayout(manifestPath))
  expect(resolveProjectLayout(join(root, 'nested', '..', PROJECT_MANIFEST_FILENAME))).toEqual(resolveProjectLayout(manifestPath))
  expect(resolveProjectLayout(manifestPath.split(sep).join('/'))).toEqual(resolveProjectLayout(manifestPath))
  await expect(realpath(root)).rejects.toMatchObject({ code: 'ENOENT' })
})

it('compares paths by whole segments, allowing equality and descendants but not sibling prefixes or escapes', () => {
  expect(isPathWithin('/work/proj', '/work/proj', POSIX)).toBe(true)
  expect(isPathWithin('/work/proj', '/work/proj/.dsh/sessions', POSIX)).toBe(true)
  expect(isPathWithin('/work/proj', '/work/proj/..hidden', POSIX)).toBe(true)
  expect(isPathWithin('/work/proj', '/work/project-2', POSIX)).toBe(false)
  expect(isPathWithin('/work/proj', '/work', POSIX)).toBe(false)
  expect(isPathWithin('/work/proj', '/work/proj/../other', POSIX)).toBe(false)
  expect(isPathWithin('/work/proj', '/work/PROJ/.dsh', POSIX)).toBe(false)
})

it('applies Windows separators and case-insensitive comparison with drive boundaries', () => {
  expect(isPathWithin('C:\\Work\\Project', 'c:/work/project/.dsh/sessions', WIN32)).toBe(true)
  expect(isPathWithin('C:\\Work\\Project\\', 'C:/WORK/PROJECT', WIN32)).toBe(true)
  expect(isPathWithin('C:\\work\\proj', 'C:\\work\\proj2', WIN32)).toBe(false)
  expect(isPathWithin('C:\\work\\proj', 'C:\\work\\project-2', WIN32)).toBe(false)
  expect(isPathWithin('C:\\work\\proj', 'D:\\work\\proj', WIN32)).toBe(false)
  expect(isPathWithin('C:\\work\\proj', 'C:\\work\\proj\\..\\other', WIN32)).toBe(false)
  expect(projectPathKey('C:/Work/Project/.', WIN32)).toBe('c:\\work\\project')
})

it('normalizes comparison keys with the host platform rules by default', () => {
  const root = join(tmpdir(), 'dshs-layout', 'demo')
  expect(projectPathKey(join(root, '.', 'sub', '..'))).toBe(projectPathKey(root))
  expect(isPathWithin(root, join(root, '.dsh'))).toBe(true)
})

it('follows a directory link and junction to the canonical root while keeping missing segments lexical', async () => {
  const base = await mkdtemp(join(tmpdir(), 'dshs-layout-link-'))
  onTestFinished(() => rm(base, { recursive: true, force: true }))
  const realRoot = join(base, 'real')
  await mkdir(realRoot)
  await writeFile(join(realRoot, PROJECT_MANIFEST_FILENAME), '{}')
  const link = join(base, 'link')
  await symlink(realRoot, link, process.platform === 'win32' ? 'junction' : 'dir')

  const canonicalRoot = await realpath(realRoot)
  const canonical = await resolveCanonicalProjectLayout(join(link, PROJECT_MANIFEST_FILENAME))
  expect(canonical.rootDir).toBe(canonicalRoot)
  expect(canonical.manifestPath).toBe(join(canonicalRoot, PROJECT_MANIFEST_FILENAME))
  expect(canonical.sessionsDir).toBe(join(canonicalRoot, PROJECT_DATA_DIRNAME, 'sessions'))
  expect(isPathWithin(canonical.rootDir, canonical.sessionsDir)).toBe(true)
  expect(isPathWithin(link, canonical.rootDir)).toBe(false)
  expect(dirname(canonical.profileDir)).toBe(join(canonicalRoot, PROJECT_DATA_DIRNAME, 'profiles'))

  const pending = await resolveCanonicalProjectLayout(join(link, 'future', PROJECT_MANIFEST_FILENAME))
  expect(pending.rootDir).toBe(join(canonicalRoot, 'future'))
  expect(pending.profileDir).toBe(join(canonicalRoot, 'future', PROJECT_DATA_DIRNAME, 'profiles', 'project'))
})
