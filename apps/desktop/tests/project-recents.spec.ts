import { access, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import * as atomic from '@deepseek-ai/dsh-atomic-write'
import { tmpdir } from 'node:os'
import { dirname, join, sep } from 'node:path'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import {
  RECENT_PROJECTS_FORMAT_VERSION,
  RECENT_PROJECTS_LIMIT,
  RecentProjectsStore,
  resolveRecentProjectsPath,
  type RecentProjectRecord,
} from '../src/project-recents.ts'
import { PROJECT_MANIFEST_FILENAME } from '../src/project-manifest.ts'

vi.mock('@deepseek-ai/dsh-atomic-write', async original => ({ ...await original<typeof import('@deepseek-ai/dsh-atomic-write')>() }))
afterEach(() => { vi.restoreAllMocks() })

const ID_A = '11111111-1111-4111-8111-111111111111'
const ID_B = '22222222-2222-4222-8222-222222222222'
const ID_C = '33333333-3333-4333-8333-333333333333'

async function fixture(raw?: string): Promise<{ base: string; path: string }> {
  const base = await mkdtemp(join(tmpdir(), 'dshs-recents-'))
  onTestFinished(() => rm(base, { recursive: true, force: true }))
  const path = join(base, 'dshs', 'projects.json')
  if (raw !== undefined) {
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, raw)
  }
  return { base, path }
}

function recordAt(root: string, name: string, id: string, lastOpenedAt: number): RecentProjectRecord {
  return { manifestPath: join(root, name, PROJECT_MANIFEST_FILENAME), id, name, lastOpenedAt }
}

function indexText(projects: readonly RecentProjectRecord[]): string {
  return `${JSON.stringify({ formatVersion: RECENT_PROJECTS_FORMAT_VERSION, projects }, undefined, 2)}\n`
}

it('resolves the global index path from DSH_HOME without creating it', async () => {
  const base = await mkdtemp(join(tmpdir(), 'dshs-recents-home-'))
  onTestFinished(() => rm(base, { recursive: true, force: true }))
  const home = join(base, 'home')
  await mkdir(home)
  vi.stubEnv('DSH_HOME', home)
  onTestFinished(() => { vi.unstubAllEnvs() })

  expect(resolveRecentProjectsPath(home)).toBe(join(home, 'dshs', 'projects.json'))
  const store = new RecentProjectsStore()
  expect(store.path).toBe(join(home, 'dshs', 'projects.json'))
  expect(await store.read()).toEqual({ projects: [], skipped: 0 })
  expect(await readdir(home)).toEqual([])
})

it('reads a missing index as empty without creating the directory or file', async () => {
  const { base, path } = await fixture()
  const store = new RecentProjectsStore({ path })
  expect(await store.read()).toEqual({ projects: [], skipped: 0 })
  expect(await readdir(base)).toEqual([])
  await expect(access(path)).rejects.toMatchObject({ code: 'ENOENT' })
})

it('records, rewrites atomically, and reads back a canonical newest-first index', async () => {
  const { base, path } = await fixture()
  const store = new RecentProjectsStore({ path })
  const alpha = recordAt(base, 'alpha', ID_A, 100)
  const beta = recordAt(base, 'beta', ID_B, 200)

  expect(await store.record(alpha)).toEqual({ projects: [alpha], skipped: 0 })
  expect(await store.record(beta)).toEqual({ projects: [beta, alpha], skipped: 0 })
  expect(await store.read()).toEqual({ projects: [beta, alpha], skipped: 0 })

  const raw = await readFile(path, 'utf8')
  expect(raw).toBe(indexText([beta, alpha]))
  expect(raw.endsWith('\n')).toBe(true)
  expect(JSON.parse(raw)).toEqual({ formatVersion: RECENT_PROJECTS_FORMAT_VERSION, projects: [beta, alpha] })
})

it('deduplicates by normalized manifest path and keeps the newest bounded list', async () => {
  const { base, path } = await fixture()
  const store = new RecentProjectsStore({ path, limit: 2 })
  const alpha = recordAt(base, 'alpha', ID_A, 100)
  const beta = recordAt(base, 'beta', ID_B, 200)
  const gamma = recordAt(base, 'gamma', ID_C, 300)

  await store.record(alpha)
  await store.record(beta)
  expect((await store.record(gamma)).projects).toEqual([gamma, beta])

  const alphaPathVariant = `${dirname(alpha.manifestPath)}${sep}.${sep}${PROJECT_MANIFEST_FILENAME}`
  const updated = await store.record({ ...alpha, manifestPath: alphaPathVariant, name: 'Alpha renamed', lastOpenedAt: 400 })
  expect(updated).toEqual({ projects: [{ ...alpha, name: 'Alpha renamed', lastOpenedAt: 400 }, gamma], skipped: 0 })
  expect((await store.read()).projects).toEqual(updated.projects)

  const oldBeta = await store.record({ ...beta, lastOpenedAt: 50 })
  expect(oldBeta.projects).toEqual(updated.projects)

  if (process.platform === 'win32') {
    const upperPath = alpha.manifestPath.toUpperCase()
    const caseVariant = await store.record({ ...alpha, manifestPath: upperPath, lastOpenedAt: 500 })
    expect(caseVariant.projects.filter(project => project.id === ID_A)).toHaveLength(1)
    expect(caseVariant.projects.map(project => project.id)).toEqual([ID_A, ID_C])
  }
})

it('caps records read from an externally edited index and ignores duplicate paths while keeping valid records', async () => {
  const { base, path } = await fixture()
  const alpha = recordAt(base, 'alpha', ID_A, 100)
  const beta = recordAt(base, 'beta', ID_B, 200)
  const gamma = recordAt(base, 'gamma', ID_C, 300)
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, indexText([alpha, beta, gamma, { ...alpha, lastOpenedAt: 500, name: 'Alpha newest' }]))

  const store = new RecentProjectsStore({ path, limit: 2 })
  expect(await store.read()).toEqual({
    projects: [{ ...alpha, lastOpenedAt: 500, name: 'Alpha newest' }, gamma],
    skipped: 0,
  })
})

it('skips malformed records but keeps the remaining valid records', async () => {
  const { base, path } = await fixture()
  const alpha = recordAt(base, 'alpha', ID_A, 100)
  const malformed: unknown[] = [
    'not an object',
    null,
    {},
    { ...alpha, manifestPath: 'relative/manifest.json' },
    { ...alpha, id: 'not-a-uuid' },
    { ...alpha, name: '   ' },
    { ...alpha, lastOpenedAt: -1 },
    { ...alpha, lastOpenedAt: 'yesterday' },
  ]
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, `${JSON.stringify({ formatVersion: 1, projects: [alpha, ...malformed] }, undefined, 2)}\n`)

  expect(await new RecentProjectsStore({ path }).read()).toEqual({ projects: [alpha], skipped: malformed.length })
})

it('tolerates unknown fields in the index and accepts a leading BOM', async () => {
  const { base, path } = await fixture()
  const alpha = recordAt(base, 'alpha', ID_A, 100)
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, `\uFEFF${JSON.stringify({
    formatVersion: 1, future: { version: 2 }, projects: [{ ...alpha, future: true }],
  })}`)
  expect(await new RecentProjectsStore({ path }).read()).toEqual({ projects: [alpha], skipped: 0 })
})

it.each([
  ['{broken', { kind: 'invalid-json' }],
  ['[]', { kind: 'invalid-document' }],
  ['{}', { kind: 'invalid-document' }],
  ['{"formatVersion":1,"projects":{}}', { kind: 'invalid-document' }],
  ['{"formatVersion":"1","projects":[]}', { kind: 'invalid-document' }],
])('degrades to an empty snapshot for an invalid index: %s', async (raw, problem) => {
  const { path } = await fixture(raw)
  const store = new RecentProjectsStore({ path })
  expect(await store.read()).toEqual({ projects: [], skipped: 0, problem })
  expect(await readFile(path, 'utf8')).toBe(raw)
})

it('never overwrites an index with an unsupported formatVersion', async () => {
  const raw = '{"formatVersion":2,"projects":[{"future":true}]}\n'
  const { base, path } = await fixture(raw)
  const store = new RecentProjectsStore({ path })
  const expected = { projects: [], skipped: 0, problem: { kind: 'unsupported-version', formatVersion: 2 } }
  expect(await store.read()).toEqual(expected)
  const alpha = recordAt(base, 'alpha', ID_A, 100)
  expect(await store.record(alpha)).toEqual(expected)
  expect(await store.remove(alpha.manifestPath)).toEqual(expected)
  expect(await readFile(path, 'utf8')).toBe(raw)
})

it('repairs invalid JSON on the next successful record and clears the problem', async () => {
  const { base, path } = await fixture('{broken')
  const store = new RecentProjectsStore({ path })
  expect(await store.read()).toEqual({ projects: [], skipped: 0, problem: { kind: 'invalid-json' } })
  const alpha = recordAt(base, 'alpha', ID_A, 100)
  expect(await store.record(alpha)).toEqual({ projects: [alpha], skipped: 0 })
  expect(await store.read()).toEqual({ projects: [alpha], skipped: 0 })
  expect(JSON.parse(await readFile(path, 'utf8'))).toEqual({ formatVersion: 1, projects: [alpha] })
})

it('reports a read problem without throwing and does not overwrite a path that cannot be read', async () => {
  const { base, path } = await fixture()
  await mkdir(path, { recursive: true })
  const store = new RecentProjectsStore({ path })
  const expected = { projects: [], skipped: 0, problem: { kind: 'read' } }
  expect(await store.read()).toEqual(expected)
  expect(await store.record(recordAt(base, 'alpha', ID_A, 100))).toEqual(expected)
  expect(await store.remove(recordAt(base, 'alpha', ID_A, 100).manifestPath)).toEqual(expected)
  expect((await readdir(path)).length).toBe(0)
})

it('removes a project and is a no-op for a missing path', async () => {
  const { base, path } = await fixture()
  const store = new RecentProjectsStore({ path })
  const alpha = recordAt(base, 'alpha', ID_A, 100)
  const beta = recordAt(base, 'beta', ID_B, 200)
  await store.record(alpha)
  await store.record(beta)
  expect(await store.remove(join(base, 'alpha', 'other.json'))).toEqual({ projects: [beta, alpha], skipped: 0 })
  expect(await store.remove(alpha.manifestPath)).toEqual({ projects: [beta], skipped: 0 })
  expect(await store.read()).toEqual({ projects: [beta], skipped: 0 })
})

it('returns the prior valid snapshot with a write problem when the atomic replace fails', async () => {
  const { base, path } = await fixture()
  const store = new RecentProjectsStore({ path })
  const alpha = recordAt(base, 'alpha', ID_A, 100)
  const beta = recordAt(base, 'beta', ID_B, 200)
  await store.record(alpha)
  const original = await readFile(path, 'utf8')
  vi.spyOn(atomic, 'writeFileAtomic').mockRejectedValueOnce(new Error('disk full'))

  expect(await store.record(beta)).toEqual({
    projects: [alpha], skipped: 0, problem: { kind: 'write', operation: 'record' },
  })
  expect(await readFile(path, 'utf8')).toBe(original)
  await expect(access(`${path}.lock`)).rejects.toMatchObject({ code: 'ENOENT' })
  expect(await store.record(beta)).toEqual({ projects: [beta, alpha], skipped: 0 })
})

it('validates the retention limit and exposes the default limit', () => {
  for (const limit of [0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
    expect(() => new RecentProjectsStore({ path: join(tmpdir(), 'unused.json'), limit })).toThrow(RangeError)
  }
  expect(RECENT_PROJECTS_LIMIT).toBeGreaterThan(0)
  expect(new RecentProjectsStore({ path: join(tmpdir(), 'unused.json') }).limit).toBe(RECENT_PROJECTS_LIMIT)
})
