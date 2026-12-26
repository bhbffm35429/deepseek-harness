import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import {
  PROJECT_MANIFEST_FILENAME,
  PROJECT_NAME_MAX_LENGTH,
  PROJECT_MANIFEST_FORMAT_VERSION,
  ProjectManifestError,
  checkProjectName,
  isProjectId,
  parseProjectManifest,
  readProjectManifest,
  serializeProjectManifest,
  type ProjectManifest,
  type ProjectManifestField,
  type ProjectManifestProblem,
} from '../src/project-manifest.ts'

const PROJECT_ID = '0b8c4b4e-6a1e-4e5e-9c8a-123456789abc'
const MANIFEST_PATH = join(tmpdir(), 'dshs-project-manifest-test', PROJECT_MANIFEST_FILENAME)
const REQUIRED_FIELDS: readonly ProjectManifestField[] = ['formatVersion', 'id', 'name', 'createdAt', 'updatedAt']

function validManifest(overrides: Partial<ProjectManifest> = {}): ProjectManifest {
  return {
    formatVersion: PROJECT_MANIFEST_FORMAT_VERSION,
    id: PROJECT_ID,
    name: 'Demo Project',
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_000_100,
    ...overrides,
  }
}

function parseValid(raw: string): ProjectManifest {
  const result = parseProjectManifest(raw, MANIFEST_PATH)
  if (result.kind !== 'valid') throw result.error
  return result.manifest
}

it('round-trips a manifest with a canonical field order and exactly one trailing newline', () => {
  const manifest = validManifest()
  const raw = serializeProjectManifest(manifest)
  expect(raw.endsWith('\n')).toBe(true)
  expect(raw.endsWith('\n\n')).toBe(false)
  expect(Object.keys(JSON.parse(raw) as Record<string, unknown>)).toEqual([
    'formatVersion', 'id', 'name', 'createdAt', 'updatedAt',
  ])
  expect(parseProjectManifest(raw, MANIFEST_PATH)).toEqual({ kind: 'valid', manifest })
  expect(serializeProjectManifest(parseValid(raw))).toBe(raw)

  const reordered: ProjectManifest = {
    updatedAt: manifest.updatedAt,
    name: manifest.name,
    createdAt: manifest.createdAt,
    formatVersion: manifest.formatVersion,
    id: manifest.id,
  }
  expect(serializeProjectManifest(reordered)).toBe(raw)
})

it('accepts a leading UTF-8 BOM and otherwise rejects malformed JSON without quoting file contents', () => {
  const raw = serializeProjectManifest(validManifest())
  expect(parseValid(`\uFEFF${raw}`)).toEqual(validManifest())

  for (const invalid of ['', '{', '{"name":"secret-value-xyz"']) {
    const result = parseProjectManifest(invalid, MANIFEST_PATH)
    expect(result.kind).toBe('invalid')
    if (result.kind !== 'invalid') continue
    expect(result.error).toBeInstanceOf(ProjectManifestError)
    expect(result.error.problem).toEqual({ kind: 'invalid-json' })
    expect(result.error.path).toBe(MANIFEST_PATH)
    expect(result.error.message).toContain(MANIFEST_PATH)
    expect(result.error.message).not.toContain('secret-value-xyz')
  }
})

it.each(['null', '[]', '"text"', '42', 'true'])('rejects a non-object JSON document: %s', (raw) => {
  expect(parseProjectManifest(raw, MANIFEST_PATH)).toMatchObject({
    kind: 'invalid', error: { problem: { kind: 'not-object' }, path: MANIFEST_PATH },
  })
})

it.each(REQUIRED_FIELDS)('reports missing required field %s', (field) => {
  const document: Record<string, unknown> = { ...validManifest() }
  document[field] = undefined
  expect(parseProjectManifest(JSON.stringify(document), MANIFEST_PATH)).toMatchObject({
    kind: 'invalid', error: { problem: { kind: 'missing-field', field } },
  })
})

it.each([
  ['formatVersion', '1'],
  ['id', 123],
  ['name', ['Demo']],
  ['createdAt', '1700000000000'],
  ['updatedAt', null],
])('reports a type error for %s', (field, value) => {
  const document = { ...validManifest(), [field]: value }
  expect(parseProjectManifest(JSON.stringify(document), MANIFEST_PATH)).toMatchObject({
    kind: 'invalid', error: { problem: { kind: 'invalid-field', field, reason: 'type' } },
  })
})

it.each([0, 2, 99])('reports unsupported formatVersion %s before validating v1 fields', (formatVersion) => {
  const result = parseProjectManifest(JSON.stringify({ formatVersion }), MANIFEST_PATH)
  expect(result).toMatchObject({
    kind: 'invalid', error: { problem: { kind: 'unsupported-version', formatVersion } },
  })
  if (result.kind === 'invalid') {
    expect(result.error.message).toContain(`formatVersion ${String(formatVersion)}`)
    expect(result.error.message).toContain(`formatVersion ${String(PROJECT_MANIFEST_FORMAT_VERSION)}`)
    expect(result.error.message).toContain(MANIFEST_PATH)
  }
})

it('distinguishes a non-integer formatVersion from an unsupported version', () => {
  expect(parseProjectManifest(JSON.stringify({ formatVersion: 1.5 }), MANIFEST_PATH)).toMatchObject({
    kind: 'invalid', error: { problem: { kind: 'invalid-field', field: 'formatVersion', reason: 'value' } },
  })
})

it.each([
  ['not-a-uuid', 'not-a-uuid'],
  ['nil-like', '00000000-0000-0000-0000-00000000'],
  ['braced', '{0b8c4b4e-6a1e-4e5e-9c8a-123456789abc}'],
])('rejects a malformed project id: %s', (_label, id) => {
  const result = parseProjectManifest(JSON.stringify({ ...validManifest(), id }), MANIFEST_PATH)
  expect(result).toMatchObject({
    kind: 'invalid', error: { problem: { kind: 'invalid-field', field: 'id', reason: 'value' } },
  })
  if (result.kind === 'invalid') expect(result.error.message).toContain('"id"')
})

it('trims a valid name and canonicalizes the id to lowercase', () => {
  const manifest = parseValid(JSON.stringify({
    ...validManifest(),
    id: PROJECT_ID.toUpperCase(),
    name: `  ${'名'.repeat(PROJECT_NAME_MAX_LENGTH)}  `,
  }))
  expect(manifest.id).toBe(PROJECT_ID)
  expect(manifest.name).toBe('名'.repeat(PROJECT_NAME_MAX_LENGTH))
  expect(isProjectId(PROJECT_ID.toUpperCase())).toBe(true)
  expect(isProjectId('not-a-uuid')).toBe(false)
})

it.each([
  ['', 'empty'],
  ['   ', 'empty'],
  ['line\nbreak', 'control'],
  ['tab\tname', 'control'],
  ['x'.repeat(PROJECT_NAME_MAX_LENGTH + 1), 'too-long'],
])('rejects an invalid project name: %j (%s)', (name, reason) => {
  expect(parseProjectManifest(JSON.stringify({ ...validManifest(), name }), MANIFEST_PATH)).toMatchObject({
    kind: 'invalid', error: { problem: { kind: 'invalid-field', field: 'name', reason: 'value' } },
  })
  expect(checkProjectName(name)).toMatchObject({ kind: 'invalid', reason })
})

it.each([-1, 1.5, Number.MAX_SAFE_INTEGER + 1])('rejects an invalid Unix millisecond timestamp: %s', (timestamp) => {
  expect(parseProjectManifest(JSON.stringify({ ...validManifest(), createdAt: timestamp }), MANIFEST_PATH)).toMatchObject({
    kind: 'invalid', error: { problem: { kind: 'invalid-field', field: 'createdAt', reason: 'value' } },
  })
})

it('rejects unknown fields instead of silently dropping them', () => {
  const result = parseProjectManifest(JSON.stringify({ ...validManifest(), rootDir: 'C:\\elsewhere' }), MANIFEST_PATH)
  expect(result).toMatchObject({
    kind: 'invalid', error: { problem: { kind: 'unknown-field', field: 'rootDir' } },
  })
  if (result.kind === 'invalid') expect(result.error.message).toContain('rootDir')
})

it('carries a stable machine code and name for every manifest failure classification', () => {
  const cases: readonly (readonly [ProjectManifestProblem, string])[] = [
    [{ kind: 'invalid-json' }, 'PROJECT_MANIFEST_INVALID_JSON'],
    [{ kind: 'not-object' }, 'PROJECT_MANIFEST_NOT_OBJECT'],
    [{ kind: 'unsupported-version', formatVersion: 2 }, 'PROJECT_MANIFEST_UNSUPPORTED_VERSION'],
    [{ kind: 'missing-field', field: 'id' }, 'PROJECT_MANIFEST_MISSING_FIELD'],
    [{ kind: 'invalid-field', field: 'name', reason: 'value' }, 'PROJECT_MANIFEST_INVALID_FIELD'],
    [{ kind: 'unknown-field', field: 'extra' }, 'PROJECT_MANIFEST_UNKNOWN_FIELD'],
    [{ kind: 'read' }, 'PROJECT_MANIFEST_READ_FAILED'],
  ]
  for (const [problem, code] of cases) {
    const error = new ProjectManifestError(problem, MANIFEST_PATH)
    expect(error.name).toBe('ProjectManifestError')
    expect(error.code).toBe(code)
    expect(error.path).toBe(MANIFEST_PATH)
  }
})

it('reads a missing manifest without creating it, and reports the resolved path', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dshs-manifest-read-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const manifestPath = join(root, PROJECT_MANIFEST_FILENAME)
  expect(await readProjectManifest(manifestPath)).toEqual({ kind: 'missing', manifestPath })
  await expect(readFile(manifestPath)).rejects.toMatchObject({ code: 'ENOENT' })
})

it('reads and validates a manifest, resolving a non-normalized input path', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dshs-manifest-read-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const manifest = validManifest()
  await writeFile(join(root, PROJECT_MANIFEST_FILENAME), serializeProjectManifest(manifest))
  const read = await readProjectManifest(join(root, '.', PROJECT_MANIFEST_FILENAME))
  expect(read).toEqual({
    kind: 'ready',
    manifest,
    manifestPath: join(root, PROJECT_MANIFEST_FILENAME),
    rootDir: root,
  })
})

it('reports an invalid file without changing it, and a non-file read failure as a read problem', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dshs-manifest-read-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const manifestPath = join(root, PROJECT_MANIFEST_FILENAME)
  await writeFile(manifestPath, '{secret-value')
  const invalid = await readProjectManifest(manifestPath)
  expect(invalid).toMatchObject({ kind: 'error', manifestPath, error: { problem: { kind: 'invalid-json' } } })
  expect(await readFile(manifestPath, 'utf8')).toBe('{secret-value')

  const directory = join(root, 'as-directory')
  await mkdir(directory)
  expect(await readProjectManifest(directory)).toMatchObject({
    kind: 'error', manifestPath: directory, error: { problem: { kind: 'read' } },
  })
})

it('derives the root from the manifest location again after the project directory moves', async () => {
  const base = await mkdtemp(join(tmpdir(), 'dshs-manifest-move-'))
  onTestFinished(() => rm(base, { recursive: true, force: true }))
  const oldRoot = join(base, 'old')
  const newRoot = join(base, 'new')
  await mkdir(oldRoot)
  const manifest = validManifest()
  const raw = serializeProjectManifest(manifest)
  await writeFile(join(oldRoot, PROJECT_MANIFEST_FILENAME), raw)
  expect(await readProjectManifest(join(oldRoot, PROJECT_MANIFEST_FILENAME))).toMatchObject({
    kind: 'ready', rootDir: oldRoot,
  })

  await rename(oldRoot, newRoot)
  const moved = await readProjectManifest(join(newRoot, PROJECT_MANIFEST_FILENAME))
  expect(moved).toEqual({
    kind: 'ready', manifest, manifestPath: join(newRoot, PROJECT_MANIFEST_FILENAME), rootDir: newRoot,
  })
  expect(raw).not.toContain(oldRoot)
  expect(await readFile(join(newRoot, PROJECT_MANIFEST_FILENAME), 'utf8')).toBe(raw)
})
