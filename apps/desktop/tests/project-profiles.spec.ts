import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { initializeProject } from '../src/project-initializer.ts'
import { resolveProjectHostContext } from '../src/project-host-context.ts'
import {
  checkProjectProfileName,
  defaultProjectProfileName,
  listProjectProfileNames,
  readProjectProfileSelection,
  resolveProjectProfileName,
  writeProjectProfileSelection,
} from '../src/project-profiles.ts'

async function newProject(name = 'Demo Project') {
  const base = await mkdtemp(join(tmpdir(), 'dshs-project-profiles-'))
  onTestFinished(() => rm(base, { recursive: true, force: true }))
  const root = join(base, 'project')
  await mkdir(root)
  const initialized = await initializeProject(root, { name })
  expect(initialized.kind).toBe('created')
  if (initialized.kind !== 'created') throw new Error('project fixture was not created')
  return { initialized, context: await resolveProjectHostContext(initialized.layout.manifestPath) }
}

it('derives a filesystem-safe name from the project display name', () => {
  expect(defaultProjectProfileName('Demo Project')).toBe('Demo Project_desktop')
  expect(defaultProjectProfileName('学习笔记')).toBe('学习笔记_desktop')
  expect(defaultProjectProfileName('A:B')).toBe('A_B_desktop')
  expect(defaultProjectProfileName('trailing. ')).toBe('trailing_desktop')
  expect(defaultProjectProfileName('  ')).toBe('project_desktop')
  const long = defaultProjectProfileName('x'.repeat(200))
  expect(long.endsWith('_desktop')).toBe(true)
  expect(Array.from(long).length).toBeLessThanOrEqual(120)
  expect(checkProjectProfileName(long).kind).toBe('valid')
})

it('validates project profile names as one portable path segment', () => {
  expect(checkProjectProfileName('  Foo Bar 2.0  ')).toEqual({ kind: 'valid', name: 'Foo Bar 2.0' })
  expect(checkProjectProfileName('学习 Profile')).toEqual({ kind: 'valid', name: '学习 Profile' })
  for (const [value, reason] of [
    ['', 'empty'], ['.', 'reserved'], ['..', 'reserved'], ['node_modules', 'reserved'],
    ['a/b', 'invalid-character'], ['a\\b', 'invalid-character'], ['a:b', 'invalid-character'],
    ['a\tb', 'control'], ['trailing.', 'trailing'],
    ['x'.repeat(121), 'too-long'],
  ] as const) {
    expect(checkProjectProfileName(value)).toEqual({ kind: 'invalid', reason })
  }
})

it('persists the selected profile and falls back to the generated or legacy default', async () => {
  const { initialized } = await newProject()
  const layout = initialized.layout
  expect(await listProjectProfileNames(layout)).toEqual(['Demo Project_desktop'])
  expect(await resolveProjectProfileName(layout, 'Demo Project')).toBe('Demo Project_desktop')

  await writeProjectProfileSelection(layout, 'Experiment_desktop')
  expect(await readProjectProfileSelection(layout)).toBe('Experiment_desktop')
  expect(await resolveProjectProfileName(layout, 'Demo Project')).toBe('Experiment_desktop')
  expect(JSON.parse(await readFile(join(layout.dataDir, 'desktop-profile.json'), 'utf8'))).toEqual({
    formatVersion: 1,
    selected: 'Experiment_desktop',
  })

  await writeFile(join(layout.dataDir, 'desktop-profile.json'), '{broken')
  expect(await readProjectProfileSelection(layout)).toBeUndefined()
  expect(await resolveProjectProfileName(layout, 'Demo Project')).toBe('Demo Project_desktop')
})

it('keeps an existing legacy project profile selectable when no generated default exists', async () => {
  const { initialized } = await newProject()
  const layout = initialized.layout
  await rm(join(layout.profilesDir, 'Demo Project_desktop'), { recursive: true, force: true })
  await mkdir(join(layout.profilesDir, 'project'))
  await expect(resolveProjectProfileName(layout, 'Demo Project')).resolves.toBe('project')
  const context = await resolveProjectHostContext(initialized.layout.manifestPath)
  expect(context.profileName).toBe('project')
  expect(context.profileDir).toBe(join(layout.profilesDir, 'project'))
})

it('lists valid profile directories in deterministic order and ignores files', async () => {
  const { initialized } = await newProject()
  const layout = initialized.layout
  for (const name of ['zeta_desktop', 'Alpha_desktop', 'node_modules', 'with space']) {
    await mkdir(join(layout.profilesDir, name), { recursive: true })
  }
  await writeFile(join(layout.profilesDir, 'notes.txt'), 'not a profile')
  expect(await listProjectProfileNames(layout)).toEqual(['Alpha_desktop', 'Demo Project_desktop', 'with space', 'zeta_desktop'])
})
