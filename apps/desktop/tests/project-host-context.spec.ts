import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import {
  PROJECT_HOST_CONTEXT_ERROR_CODES,
  PROJECT_HOST_ENVIRONMENT_KEYS,
  PROJECT_HOST_HOME_ENV,
  PROJECT_HOST_NAME_ENV,
  PROJECT_HOST_ROOT_ENV,
  ProjectHostContextError,
  resolveProjectHostContext,
  withoutProjectHostEnvironment,
} from '../src/project-host-context.ts'
import { initializeProject } from '../src/project-initializer.ts'
import { isPathWithin } from '../src/project-layout.ts'
import { defaultProjectProfileName } from '../src/project-profiles.ts'

async function newProject(name = 'Integration Project'): Promise<{ base: string; root: string; manifestPath: string }> {
  const base = await mkdtemp(join(tmpdir(), 'dshs-project-context-'))
  onTestFinished(() => rm(base, { recursive: true, force: true }))
  const root = join(base, 'project')
  await mkdir(root)
  const initialized = await initializeProject(root, { name })
  expect(initialized.kind).toBe('created')
  if (initialized.kind !== 'created') throw new Error('project fixture was not created')
  return { base, root: await realpath(root), manifestPath: initialized.layout.manifestPath }
}

it('derives a canonical Host context with project cwd and environment from the manifest location', async () => {
  const { root, manifestPath } = await newProject('  Workspace Project  ')
  const context = await resolveProjectHostContext(manifestPath)

  expect(context.rootDir).toBe(root)
  expect(context.layout.rootDir).toBe(root)
  expect(context.manifestPath).toBe(join(root, 'dshs.project.json'))
  expect(context.manifest.name).toBe('Workspace Project')
  expect(context.cwd).toBe(root)
  expect(context.dataDir).toBe(join(root, '.dsh'))
  expect(context.profileName).toBe(defaultProjectProfileName('Workspace Project'))
  expect(context.profileDir).toBe(join(root, '.dsh', 'profiles', context.profileName))
  expect(context.layout.sessionsDir).toBe(join(root, '.dsh', 'sessions'))
  expect(context.layout.storagesDir).toBe(join(root, '.dsh', 'storages'))
  expect(context.layout.attachmentsDir).toBe(join(root, '.dsh', 'attachments'))
  expect(context.layout.skillsDir).toBe(join(root, '.dsh', 'skills'))
  for (const path of [context.dataDir, context.profileDir, context.layout.sessionsDir,
    context.layout.storagesDir, context.layout.attachmentsDir, context.layout.skillsDir]) {
    expect(isPathWithin(context.rootDir, path)).toBe(true)
  }
  expect(context.environment).toEqual({
    [PROJECT_HOST_HOME_ENV]: context.dataDir,
    [PROJECT_HOST_ROOT_ENV]: context.rootDir,
    [PROJECT_HOST_NAME_ENV]: context.manifest.name,
  })
  expect(Object.keys(context.environment).sort()).toEqual([...PROJECT_HOST_ENVIRONMENT_KEYS].sort())
})

it('re-resolves the layout from the manifest path after the project directory moves', async () => {
  const { base, manifestPath } = await newProject()
  const movedRoot = join(base, 'moved-project')
  const { rename } = await import('node:fs/promises')
  await rename(join(base, 'project'), movedRoot)
  const movedManifest = join(movedRoot, 'dshs.project.json')
  expect(movedManifest).not.toBe(manifestPath)

  const context = await resolveProjectHostContext(movedManifest)
  expect(context.rootDir).toBe(await realpath(movedRoot))
  expect(context.cwd).toBe(await realpath(movedRoot))
  expect(context.profileDir).toBe(join(await realpath(movedRoot), '.dsh', 'profiles', context.profileName))
  expect(context.environment[PROJECT_HOST_ROOT_ENV]).toBe(await realpath(movedRoot))
})

it('rejects a missing manifest with a typed, actionable error', async () => {
  const base = await mkdtemp(join(tmpdir(), 'dshs-project-context-missing-'))
  onTestFinished(() => rm(base, { recursive: true, force: true }))
  const manifestPath = join(base, 'dshs.project.json')
  await expect(resolveProjectHostContext(manifestPath)).rejects.toMatchObject({
    name: 'ProjectHostContextError',
    code: 'PROJECT_HOST_CONTEXT_MANIFEST_MISSING',
    problem: { kind: 'manifest-missing', manifestPath },
  })
  await expect(resolveProjectHostContext(manifestPath)).rejects.toBeInstanceOf(ProjectHostContextError)
  expect(PROJECT_HOST_CONTEXT_ERROR_CODES).toContain('PROJECT_HOST_CONTEXT_MANIFEST_MISSING')
})

it('rejects an invalid manifest while preserving its validation error as the cause', async () => {
  const base = await mkdtemp(join(tmpdir(), 'dshs-project-context-invalid-'))
  onTestFinished(() => rm(base, { recursive: true, force: true }))
  const manifestPath = join(base, 'dshs.project.json')
  await writeFile(manifestPath, '{"formatVersion":99}\n')
  const failure: unknown = await resolveProjectHostContext(manifestPath).catch((error: unknown) => error)
  expect(failure).toBeInstanceOf(ProjectHostContextError)
  if (!(failure instanceof ProjectHostContextError)) return
  expect(failure.code).toBe('PROJECT_HOST_CONTEXT_MANIFEST_INVALID')
  expect(failure.problem).toMatchObject({ kind: 'manifest-invalid', manifestPath })
  expect(failure.cause).toMatchObject({ name: 'ProjectManifestError', code: 'PROJECT_MANIFEST_UNSUPPORTED_VERSION' })
  expect(failure.message).toContain(manifestPath)
})

it('rejects a data directory that resolves outside the project through a junction', async () => {
  const { base, root, manifestPath } = await newProject()
  const outside = join(base, 'outside')
  await mkdir(outside)
  await writeFile(join(outside, 'sentinel'), 'retain')
  const dataDir = join(root, '.dsh')
  await rm(dataDir, { recursive: true })
  await symlink(outside, dataDir, process.platform === 'win32' ? 'junction' : 'dir')

  await expect(resolveProjectHostContext(manifestPath)).rejects.toMatchObject({
    name: 'ProjectHostContextError',
    code: 'PROJECT_HOST_CONTEXT_DATA_ROOT_ESCAPE',
    problem: { kind: 'data-root-escape', path: dataDir, rootDir: root },
  })
})

it('rejects an existing data path that is not a directory', async () => {
  const { root, manifestPath } = await newProject()
  await rm(join(root, '.dsh', 'sessions'), { recursive: true })
  await writeFile(join(root, '.dsh', 'sessions'), 'not a directory')
  await expect(resolveProjectHostContext(manifestPath)).rejects.toMatchObject({
    name: 'ProjectHostContextError',
    code: 'PROJECT_HOST_CONTEXT_DATA_ROOT_NOT_DIRECTORY',
    problem: { kind: 'data-root-not-directory', path: join(root, '.dsh', 'sessions') },
  })
})

it('treats missing layout directories as pending and rejects only their invalid existing state', async () => {
  const { root, manifestPath } = await newProject()
  await rm(join(root, '.dsh', 'sessions'), { recursive: true })
  await expect(resolveProjectHostContext(manifestPath)).resolves.toMatchObject({
    rootDir: root,
    dataDir: join(root, '.dsh'),
  })
})

it('removes only the project launch variables from an inherited environment copy', () => {
  const source: NodeJS.ProcessEnv = {
    DSH_HOME: '/global-home',
    [PROJECT_HOST_HOME_ENV]: '/project/.dsh',
    [PROJECT_HOST_ROOT_ENV]: '/project',
    [PROJECT_HOST_NAME_ENV]: 'Project',
    OTHER: 'kept',
  }
  const stripped = withoutProjectHostEnvironment(source)
  expect(stripped).toEqual({ DSH_HOME: '/global-home', OTHER: 'kept' })
  expect(source[PROJECT_HOST_HOME_ENV]).toBe('/project/.dsh')
})
