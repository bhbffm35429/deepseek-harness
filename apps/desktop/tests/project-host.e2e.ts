/** Built Host integration for a project-owned profile, data roots, cwd, and first Workspace. */

import { existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { readProfileManifest } from '@deepseek-ai/dsh-app-boot'
import { DesktopHostProcess } from '../src/host-process.ts'
import { ensureProjectProfile } from '../src/project-profile.ts'
import { initializeProject } from '../src/project-initializer.ts'
import {
  PROJECT_HOST_HOME_ENV,
  PROJECT_HOST_ROOT_ENV,
  resolveProjectHostContext,
  type ProjectHostContext,
} from '../src/project-host-context.ts'
import { isPathWithin } from '../src/project-layout.ts'
import { builtHost, prepareDesktopHome } from './harness.ts'

afterEach(() => { vi.unstubAllEnvs() })

const PROJECT_BUNDLES = [
  '@deepseek-ai/dsh-base',
  '@deepseek-ai/dsh-web-app',
  '@deepseek-ai/dsh-desktop-host',
]

const PROJECT_PROBE = [
  "export const name = 'm2-project-probe'",
  "export const inject = ['webServer', 'workspaceRegistry', 'sessionController', 'sessions', 'agents', 'attachments', 'skills']",
  'export async function apply(ctx) {',
  '  ctx.effect(() => ctx.webServer.register({ kind: \'exact\', path: \'/__m2_probe\', async handler(_request, response) {',
  '    try {',
  '      const result = {}',
  '      result.processCwd = process.cwd()',
  '      result.env = {',
  '        DSH_HOME: process.env.DSH_HOME ?? null,',
  '        DSHS_PROJECT_HOME: process.env.DSHS_PROJECT_HOME ?? null,',
  '        DSHS_PROJECT_ROOT: process.env.DSHS_PROJECT_ROOT ?? null,',
  '      }',
  '      const profileContext = ctx.get(\'profileContext\')',
  '      result.profileContext = profileContext === undefined ? null : {',
  '        name: profileContext.name,',
  '        dir: profileContext.dir,',
  '        cwd: profileContext.cwd,',
  '        home: profileContext.home,',
  '        overlayPaths: profileContext.overlayPaths,',
  '      }',
  '      result.workspaces = ctx.workspaceRegistry.list().map(workspace => ({',
  '        id: String(workspace.id),',
  '        title: workspace.title,',
  '        mainDirectory: ctx.workspaceRegistry.environments.mainDirectory(workspace.defaultEnvironmentId),',
  '      }))',
  '      const created = await ctx.sessionController.create({})',
  '      const agent = ctx.agents.get(created.sessionId)',
  '      if (agent === undefined) throw new Error(\'sessionController.create did not create an Agent\')',
  '      const session = agent?.session ?? ctx.sessions.get(created.sessionId)',
  '      result.sessionId = String(created.sessionId)',
  '      result.sessionCwd = session?.header.cwd ?? null',
  '      const lookup = { cwd: process.cwd(), scope: agent }',
  '      const snapshot = await ctx.skills.snapshot(lookup)',
  '      result.skills = snapshot.skills.map(skill => ({ name: skill.name, source: skill.source }))',
  '      result.skillContents = {}',
  '      for (const name of [\'project-only-skill\', \'project-wins\']) {',
  '        result.skillContents[name] = (await ctx.skills.get(name, lookup))?.content ?? null',
  '      }',
  '      session.append(\'turn/start\', { turn: 1 })',
  '      session.append(\'turn/end\', { turn: 1, reason: { kind: \'completed\' } })',
  '      result.sessionSeq = session.seq',
  '      const attachment = await ctx.attachments.saveFile({',
  '        data: new TextEncoder().encode(\'DSHS M2 attachment evidence\\n\'),',
  '        name: \'m2-attachment.txt\',',
  '      })',
  '      result.attachment = {',
  '        id: String(attachment.attachmentId),',
  '        bytes: attachment.bytes,',
  '        path: ctx.attachments.fileHostPath(attachment),',
  '      }',
  '      response.statusCode = 200',
  '      response.setHeader(\'content-type\', \'application/json\')',
  '      response.end(JSON.stringify(result))',
  '    } catch (error) {',
  '      response.statusCode = 500',
  '      response.end(error && error.stack ? error.stack : String(error))',
  '    }',
  '  } }))',
  '}',
  '',
].join('\n')

interface ProbeResult {
  readonly processCwd: string
  readonly env: { readonly DSH_HOME: string | null; readonly DSHS_PROJECT_HOME: string | null; readonly DSHS_PROJECT_ROOT: string | null }
  readonly profileContext: {
    readonly name: string
    readonly dir: string
    readonly cwd: string
    readonly home: string
    readonly overlayPaths: readonly string[]
  }
  readonly workspaces: readonly { readonly id: string; readonly title: string; readonly mainDirectory: string }[]
  readonly sessionId: string
  readonly sessionCwd: string | null
  readonly attachment: { readonly id: string; readonly bytes: number; readonly path: string }
  readonly skills: readonly { readonly name: string; readonly source: string }[]
  readonly skillContents: Readonly<Record<string, string | null>>
}

function writeProjectSkill(directory: string, name: string, body: string): void {
  mkdirSync(join(directory, name), { recursive: true })
  writeFileSync(join(directory, name, 'SKILL.md'), [
    '---',
    `name: ${name}`,
    `description: ${name} test fixture`,
    '---',
    '',
    body,
    '',
  ].join('\n'))
}

async function prepareProject(root: string, projectRoot = join(root, 'user-project')): Promise<ProjectHostContext> {
  mkdirSync(projectRoot, { recursive: true })
  const initialized = await initializeProject(projectRoot, { name: 'M2 Integration Project' })
  expect(initialized.kind).toBe('created')
  if (initialized.kind !== 'created') throw new Error('project fixture was not created')
  const context = await resolveProjectHostContext(initialized.layout.manifestPath)
  await ensureProjectProfile(context)
  expect(readProfileManifest('dsh', context.profileDir).dsh?.profile?.bundles).toEqual(PROJECT_BUNDLES)
  writeFileSync(join(context.profileDir, 'm2-project-probe.mjs'), PROJECT_PROBE)
  writeFileSync(join(context.profileDir, 'cordis.patch.yml'),
    "- insert:\n    - id: m2-project-probe\n      name: './m2-project-probe.mjs'\n")
  return context
}

function hostEnvironment(context: ProjectHostContext, home: string): NodeJS.ProcessEnv {
  return {
    ...process.env,
    ...context.environment,
    DSH_HOME: home,
    DSH_TELEMETRY_MODE: 'DISABLED',
    DSH_CLIENT_VERSION: '1.2.3',
  }
}

async function startHost(context: ProjectHostContext, runtimeDir: string, home: string) {
  const failures: Error[] = []
  const host = new DesktopHostProcess(process.execPath, runtimeDir, context.profileDir, {
    cwd: context.rootDir,
    environment: hostEnvironment(context, home),
    onFailure: (error) => { failures.push(error) },
  })
  const ready = await host.start()
  try {
    const response = await fetch(new URL('/__m2_probe', ready.url), {
      headers: { cookie: ready.authenticationCookie },
      signal: AbortSignal.timeout(30_000),
    })
    const text = await response.text()
    expect(response.status, text).toBe(200)
    return { host, failures, probe: JSON.parse(text) as ProbeResult }
  } catch (error) {
    await host.stop().catch((stopError: unknown) => { console.error('project Host probe cleanup failed', stopError) })
    throw error
  }
}

function assertGlobalHomeHasNoDataRoots(home: string): void {
  for (const name of ['sessions', 'storages', 'attachments']) {
    expect(existsSync(join(home, name)), `${name} should not exist in the global home`).toBe(false)
  }
}

describe.skipIf(!existsSync(builtHost))('built project Desktop Host', () => {
  it('fills the project profile, runs at project cwd, writes all data roots there, and shuts down cleanly', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dshs-project-host-'))
    try {
      const { home, project: runtimeDir } = await prepareDesktopHome(root)
      const context = await prepareProject(root)
      const { host, failures, probe } = await startHost(context, runtimeDir, home)
      try {
        expect(probe.processCwd).toBe(context.rootDir)
        expect(probe.env.DSH_HOME).toBe(home)
        expect(probe.env[PROJECT_HOST_HOME_ENV]).toBe(context.dataDir)
        expect(probe.env[PROJECT_HOST_ROOT_ENV]).toBe(context.rootDir)
        expect(probe.profileContext).toMatchObject({ name: 'desktop', dir: context.profileDir, cwd: context.rootDir, home })
        expect(probe.profileContext.overlayPaths).toHaveLength(1)
        expect(probe.profileContext.overlayPaths[0]?.endsWith('project-overlay.yml')).toBe(true)
        expect(probe.workspaces.length).toBeGreaterThan(0)
        expect(probe.workspaces).toContainEqual(expect.objectContaining({ mainDirectory: context.rootDir }))
        expect(probe.sessionCwd).toBe(context.rootDir)
        expect(probe.sessionId).not.toBe('')
        expect(probe.attachment.bytes).toBeGreaterThan(0)
      } finally {
        await host.stop(true)
      }
      expect(failures).toEqual([])
      expect(existsSync(join(context.layout.storagesDir, 'workspace.json'))).toBe(true)
      const sessionFiles = readdirSync(context.layout.sessionsDir, { recursive: true }) as string[]
      expect(sessionFiles.some(file => file.includes(probe.sessionId))).toBe(true)
      expect(sessionFiles.some(file => file.endsWith('.jsonl.zstd'))).toBe(true)
      expect(existsSync(probe.attachment.path)).toBe(true)
      expect(isPathWithin(context.layout.attachmentsDir, probe.attachment.path)).toBe(true)
      assertGlobalHomeHasNoDataRoots(home)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('applies the project overlay after a conflicting $DSH_HOME/cordis.patch.yml', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dshs-project-host-conflict-'))
    try {
      const { home, project: runtimeDir } = await prepareDesktopHome(root)
      const conflictRoot = join(home, 'conflicting-roots')
      const patch = [
        '- id: session-persistence-jsonl',
        '  config:',
        `    root: ${JSON.stringify(join(conflictRoot, 'sessions'))}`,
        '- id: storage-json',
        '  config:',
        `    root: ${JSON.stringify(join(conflictRoot, 'storages'))}`,
        '- id: attachment-local',
        '  config:',
        `    dshHome: ${JSON.stringify(conflictRoot)}`,
        '',
      ].join('\n')
      writeFileSync(join(home, 'cordis.patch.yml'), patch)
      const context = await prepareProject(root)
      const { host, failures, probe } = await startHost(context, runtimeDir, home)
      try {
        expect(probe.profileContext.overlayPaths).toHaveLength(1)
        expect(probe.profileContext.overlayPaths[0]?.endsWith('project-overlay.yml')).toBe(true)
        expect(probe.workspaces).toContainEqual(expect.objectContaining({ mainDirectory: context.rootDir }))
        expect(probe.sessionCwd).toBe(context.rootDir)
      } finally {
        await host.stop(true)
      }
      expect(failures).toEqual([])
      expect(readFileSync(join(home, 'cordis.patch.yml'), 'utf8')).toBe(patch)
      expect(existsSync(conflictRoot)).toBe(false)
      const sessionFiles = readdirSync(context.layout.sessionsDir, { recursive: true }) as string[]
      expect(sessionFiles.some(file => file.includes(probe.sessionId))).toBe(true)
      expect(existsSync(join(context.layout.storagesDir, 'workspace.json'))).toBe(true)
      expect(isPathWithin(context.layout.attachmentsDir, probe.attachment.path)).toBe(true)
      expect(existsSync(probe.attachment.path)).toBe(true)
      assertGlobalHomeHasNoDataRoots(home)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('discovers project skills beneath a parent Git repository and prefers project content on name conflicts', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dshs-project-skills-'))
    try {
      const { home, project: runtimeDir } = await prepareDesktopHome(root)
      const outerRoot = join(root, 'outer-repo')
      const projectRoot = join(outerRoot, 'nested', 'project')
      mkdirSync(join(outerRoot, '.git'), { recursive: true })
      writeProjectSkill(join(outerRoot, '.dsh', 'skills'), 'parent-only-skill', 'PARENT_ONLY_BODY')
      writeProjectSkill(join(outerRoot, '.dsh', 'skills'), 'project-wins', 'PARENT_BODY')
      const context = await prepareProject(root, projectRoot)
      writeProjectSkill(context.layout.skillsDir, 'project-only-skill', 'PROJECT_ONLY_BODY')
      writeProjectSkill(context.layout.skillsDir, 'project-wins', 'PROJECT_WINS_BODY')

      const { host, failures, probe } = await startHost(context, runtimeDir, home)
      try {
        expect(probe.skills).toContainEqual(expect.objectContaining({ name: 'project-only-skill' }))
        expect(probe.skills).toContainEqual(expect.objectContaining({ name: 'parent-only-skill' }))
        expect(probe.skillContents).toEqual({
          'project-only-skill': 'PROJECT_ONLY_BODY',
          'project-wins': 'PROJECT_WINS_BODY',
        })
      } finally {
        await host.stop(true)
      }
      expect(failures).toEqual([])
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
