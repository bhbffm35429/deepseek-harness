import { existsSync, readFileSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { readProfileManifest, writeProfileManifest } from '@deepseek-ai/dsh-app-boot'
import { initializeProject } from '../src/project-initializer.ts'
import { resolveProjectHostContext, type ProjectHostContext } from '../src/project-host-context.ts'
import { ensureProjectProfile, ProjectProfileError } from '../src/project-profile.ts'

const OFFICIAL_DESKTOP_BUNDLES = [
  '@deepseek-ai/dsh-base',
  '@deepseek-ai/dsh-web-app',
  '@deepseek-ai/dsh-desktop-host',
]

async function newContext(): Promise<{ base: string; context: ProjectHostContext }> {
  const base = await mkdtemp(join(tmpdir(), 'dshs-project-profile-'))
  onTestFinished(() => rm(base, { recursive: true, force: true }))
  const root = join(base, 'project')
  await mkdir(root)
  const initialized = await initializeProject(root, { name: 'Profile Project' })
  expect(initialized.kind).toBe('created')
  if (initialized.kind !== 'created') throw new Error('project fixture was not created')
  return { base, context: await resolveProjectHostContext(initialized.layout.manifestPath) }
}

it('fills an empty project profile with the official Desktop bundle list and keeps it inside the project', async () => {
  const { base, context } = await newContext()
  expect(existsSync(join(context.profileDir, 'package.json'))).toBe(false)

  await ensureProjectProfile(context)

  const manifest = readProfileManifest('dsh', context.profileDir)
  expect(manifest.dsh?.profile?.bundles).toEqual(OFFICIAL_DESKTOP_BUNDLES)
  expect(manifest.dependencies).toEqual({})
  expect(manifest.private).toBe(true)
  for (const file of ['package.json', 'cordis.patch.yml', 'pnpm-workspace.yaml']) {
    expect(existsSync(join(context.profileDir, file))).toBe(true)
  }
  expect(readFileSync(join(context.profileDir, 'cordis.patch.yml'), 'utf8')).toContain('[]')
  expect((await stat(context.profileDir)).isDirectory()).toBe(true)
  expect(existsSync(join(base, 'sessions'))).toBe(false)
  expect(existsSync(join(context.rootDir, 'dshs.project.json'))).toBe(true)
})

it('preserves an existing profile manifest, dependencies, user patch, and bundle order', async () => {
  const { context } = await newContext()
  await ensureProjectProfile(context)
  const manifestPath = join(context.profileDir, 'package.json')
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8')) as {
    dependencies: Record<string, string>
    dsh: { profile: { bundles: string[] } }
  }
  manifest.dependencies['custom-plugin'] = '1.0.0'
  manifest.dsh.profile.bundles.push('custom-plugin')
  await writeFile(manifestPath, `${JSON.stringify(manifest, undefined, 2)}\n`)
  const patch = '# user-owned project patch\n- id: answer\n  config:\n    value: 42\n'
  await writeFile(join(context.profileDir, 'cordis.patch.yml'), patch)
  await writeFile(join(context.profileDir, 'user-file'), 'retain')

  await ensureProjectProfile(context)

  const after = JSON.parse(await readFile(manifestPath, 'utf8')) as typeof manifest
  expect(after.dependencies['custom-plugin']).toBe('1.0.0')
  expect(after.dsh.profile.bundles).toEqual([...OFFICIAL_DESKTOP_BUNDLES, 'custom-plugin'])
  expect(await readFile(join(context.profileDir, 'cordis.patch.yml'), 'utf8')).toBe(patch)
  expect(await readFile(join(context.profileDir, 'user-file'), 'utf8')).toBe('retain')
})

it('adds the Desktop Host bundle to an existing profile without moving custom bundles', async () => {
  const { context } = await newContext()
  await mkdir(context.profileDir, { recursive: true })
  const manifest = {
    name: 'custom-project-profile',
    private: true,
    dependencies: { 'custom-plugin': '1.0.0' },
    dsh: { profile: { bundles: ['custom-plugin', '@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', 'later-plugin'] } },
  }
  writeProfileManifest(context.profileDir, manifest)

  await ensureProjectProfile(context)

  const after = readProfileManifest('dsh', context.profileDir)
  expect(after.dsh?.profile?.bundles).toEqual([
    'custom-plugin',
    '@deepseek-ai/dsh-base',
    '@deepseek-ai/dsh-web-app',
    '@deepseek-ai/dsh-desktop-host',
    'later-plugin',
  ])
  expect(after.dependencies).toEqual({ 'custom-plugin': '1.0.0' })
})

it('reports a profile that still lacks a required base bundle after adding the Host bundle', async () => {
  const { context } = await newContext()
  await ensureProjectProfile(context)
  const manifest = readProfileManifest('dsh', context.profileDir)
  writeProfileManifest(context.profileDir, {
    ...manifest,
    dsh: { ...manifest.dsh, profile: { ...manifest.dsh?.profile, bundles: ['@deepseek-ai/dsh-web-app'] } },
  })
  const failure: unknown = await ensureProjectProfile(context).catch((error: unknown) => error)
  expect(failure).toBeInstanceOf(ProjectProfileError)
  if (!(failure instanceof ProjectProfileError)) return
  expect(failure.code).toBe('PROJECT_PROFILE_MISSING_BUNDLES')
  expect(failure.problem).toMatchObject({
    kind: 'missing-bundles',
    missing: ['@deepseek-ai/dsh-base'],
  })
  expect(readProfileManifest('dsh', context.profileDir).dsh?.profile?.bundles)
    .toEqual(['@deepseek-ai/dsh-web-app', '@deepseek-ai/dsh-desktop-host'])
})

it('recreates missing project data directories before filling the profile', async () => {
  const { context } = await newContext()
  await rm(join(context.rootDir, '.dsh'), { recursive: true })
  await ensureProjectProfile(context)
  for (const directory of [context.dataDir, context.profileDir, context.layout.sessionsDir,
    context.layout.storagesDir, context.layout.attachmentsDir, context.layout.skillsDir]) {
    expect((await stat(directory)).isDirectory()).toBe(true)
  }
  expect(readProfileManifest('dsh', context.profileDir).dsh?.profile?.bundles).toEqual(OFFICIAL_DESKTOP_BUNDLES)
})

it('reports invalid existing profile JSON as an initialization failure without replacing the file', async () => {
  const { context } = await newContext()
  await mkdir(context.profileDir, { recursive: true })
  const path = join(context.profileDir, 'package.json')
  await writeFile(path, '{broken')
  const failure: unknown = await ensureProjectProfile(context).catch((error: unknown) => error)
  expect(failure).toBeInstanceOf(ProjectProfileError)
  if (!(failure instanceof ProjectProfileError)) return
  expect(failure.code).toBe('PROJECT_PROFILE_INITIALIZATION_FAILED')
  expect(await readFile(path, 'utf8')).toBe('{broken')
})
