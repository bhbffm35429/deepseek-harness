import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { EnvironmentId } from '@deepseek-ai/dsh-workspace/types'
import { expect, it, onTestFinished, vi } from 'vitest'
import {
  PROJECT_HOST_HOME_ENV,
  PROJECT_HOST_NAME_ENV,
  PROJECT_HOST_ROOT_ENV,
  ensureProjectWorkspace,
  projectOverlayPath,
  readProjectHostScope,
  type ProjectWorkspaceRegistry,
} from '../src/project-host.ts'

function temporaryRoot(): string {
  const root = mkdtempSync(join(tmpdir(), 'dshs-project-host-scope-'))
  onTestFinished(() => { rmSync(root, { recursive: true, force: true }) })
  return root
}

it('treats an environment without project variables as the ordinary Desktop Host', () => {
  expect(readProjectHostScope({}, temporaryRoot())).toBeUndefined()
  expect(readProjectHostScope({ DSH_HOME: 'C:\\global' }, temporaryRoot())).toBeUndefined()
})

it('reads a complete project scope with its name and canonical spelling', () => {
  const root = temporaryRoot()
  const home = join(root, '.dsh')
  expect(readProjectHostScope({
    [PROJECT_HOST_HOME_ENV]: home,
    [PROJECT_HOST_ROOT_ENV]: root,
    [PROJECT_HOST_NAME_ENV]: 'Scope Project',
  }, root)).toEqual({ home, root, name: 'Scope Project' })
  expect(readProjectHostScope({
    [PROJECT_HOST_HOME_ENV]: home,
    [PROJECT_HOST_ROOT_ENV]: root,
  }, root)).toEqual({ home, root, name: undefined })
})

it('fails loud when only part of the project environment is set', () => {
  const root = temporaryRoot()
  expect(() => readProjectHostScope({ [PROJECT_HOST_HOME_ENV]: join(root, '.dsh') }, root))
    .toThrow('DSHS_PROJECT_HOME and DSHS_PROJECT_ROOT must both be set')
  expect(() => readProjectHostScope({ [PROJECT_HOST_ROOT_ENV]: root }, root))
    .toThrow('DSHS_PROJECT_HOME and DSHS_PROJECT_ROOT must both be set')
})

it('rejects relative paths, an inconsistent data root, and a non-root working directory', () => {
  const root = temporaryRoot()
  const home = join(root, '.dsh')
  expect(() => readProjectHostScope({ [PROJECT_HOST_HOME_ENV]: '.dsh', [PROJECT_HOST_ROOT_ENV]: root }, root))
    .toThrow('must be absolute paths')
  expect(() => readProjectHostScope({ [PROJECT_HOST_HOME_ENV]: join(root, 'other'), [PROJECT_HOST_ROOT_ENV]: root }, root))
    .toThrow('DSHS_PROJECT_HOME must be <project root>/.dsh')
  expect(() => readProjectHostScope({ [PROJECT_HOST_HOME_ENV]: home, [PROJECT_HOST_ROOT_ENV]: root }, join(root, 'subdir')))
    .toThrow('working directory must be the project root')
})

it('ships a project overlay that overrides the three data roots from DSHS_PROJECT_HOME', () => {
  const path = projectOverlayPath()
  expect(path.endsWith('project-overlay.yml')).toBe(true)
  expect(existsSync(path)).toBe(true)
  const content = readFileSync(path, 'utf8')
  for (const id of ['session-persistence-jsonl', 'storage-json', 'attachment-local']) {
    expect(content).toContain(`id: ${id}`)
  }
  expect(content).toContain('process.env.DSHS_PROJECT_HOME')
  expect(content).toContain("throw new Error('DSHS_PROJECT_HOME is required for a project Host')")
  expect(content).not.toMatch(/[A-Za-z]:[\\/]/u)
})

type WorkspaceRecord = { readonly defaultEnvironmentId: EnvironmentId }
type WorkspaceResult = WorkspaceRecord | undefined

function workspaceRegistry() {
  const environmentId = brandString<EnvironmentId>('environment-1')
  const resolveByPath = vi.fn(async (): Promise<WorkspaceResult> => undefined)
  const initializeDefault = vi.fn(async (resolveDirectory: () => Promise<string>): Promise<WorkspaceResult> => {
    await resolveDirectory()
    return { defaultEnvironmentId: environmentId }
  })
  const mainDirectory = vi.fn(() => '')
  const create = vi.fn(async (): Promise<WorkspaceRecord> => ({ defaultEnvironmentId: environmentId }))
  const registry: ProjectWorkspaceRegistry = {
    resolveByPath,
    initializeDefault,
    environments: { mainDirectory },
    create,
  }
  return { registry, resolveByPath, initializeDefault, mainDirectory, create }
}

it('uses the official default Workspace initialization with the project root as its directory', async () => {
  const root = realpathSync(temporaryRoot())
  const { registry, resolveByPath, initializeDefault, mainDirectory, create } = workspaceRegistry()
  mainDirectory.mockReturnValue(root)

  const workspace = await ensureProjectWorkspace(registry, root, 'Project title')

  expect(workspace.defaultEnvironmentId).toBe('environment-1')
  expect(resolveByPath).toHaveBeenCalledExactlyOnceWith(root)
  expect(initializeDefault).toHaveBeenCalledOnce()
  const resolver = initializeDefault.mock.calls[0]![0]
  await expect(resolver()).resolves.toBe(root)
  expect(create).not.toHaveBeenCalled()
})

it('confirms an already registered project Workspace without creating another', async () => {
  const root = realpathSync(temporaryRoot())
  const existing = { defaultEnvironmentId: brandString<EnvironmentId>('existing') }
  const { registry, resolveByPath, initializeDefault, create } = workspaceRegistry()
  resolveByPath.mockResolvedValue(existing)

  await expect(ensureProjectWorkspace(registry, root)).resolves.toBe(existing)
  expect(initializeDefault).not.toHaveBeenCalled()
  expect(create).not.toHaveBeenCalled()
})

it('creates the project root Workspace after non-empty or unrelated registry state', async () => {
  const root = realpathSync(temporaryRoot())
  const { registry, initializeDefault, create } = workspaceRegistry()
  initializeDefault.mockResolvedValue(undefined)
  await ensureProjectWorkspace(registry, root, 'Project title')
  expect(create).toHaveBeenCalledExactlyOnceWith(root, 'Project title')

  const unrelated = workspaceRegistry()
  const other = { defaultEnvironmentId: brandString<EnvironmentId>('other') }
  unrelated.initializeDefault.mockResolvedValue(other)
  unrelated.mainDirectory.mockReturnValue(join(root, 'elsewhere'))
  await ensureProjectWorkspace(unrelated.registry, root)
  expect(unrelated.create).toHaveBeenCalledExactlyOnceWith(root)
})
