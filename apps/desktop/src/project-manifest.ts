/** Strict v1 project manifest parsing, serialization, and root-relative reads. */

import { readFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { HarnessError } from '@deepseek-ai/dsh-error'
import { assertNever } from '@deepseek-ai/dsh-util-values'

/** Project manifest file name at the project root. */
export const PROJECT_MANIFEST_FILENAME = 'dshs.project.json'

/** The only manifest format version this module accepts. */
export const PROJECT_MANIFEST_FORMAT_VERSION = 1

/** Maximum project display-name length in Unicode code points. */
export const PROJECT_NAME_MAX_LENGTH = 120

/** Required fields of a v1 project manifest. */
export type ProjectManifestField = 'formatVersion' | 'id' | 'name' | 'createdAt' | 'updatedAt'

/** Validated v1 project manifest; the project root comes from the manifest file location, never a field. */
export interface ProjectManifest {
  readonly formatVersion: 1
  readonly id: string
  readonly name: string
  readonly createdAt: number
  readonly updatedAt: number
}

/** Reason a candidate project display name is rejected. */
export type ProjectNameIssue = 'empty' | 'too-long' | 'control'

/** Outcome of validating and trimming a project display name. */
export type ProjectNameCheck =
  | { readonly kind: 'valid'; readonly name: string }
  | { readonly kind: 'invalid'; readonly reason: ProjectNameIssue }

const PROJECT_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const CONTROL_CHARACTER_PATTERN = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/
const FIELD_NAMES: readonly ProjectManifestField[] = ['formatVersion', 'id', 'name', 'createdAt', 'updatedAt']
const FIELD_NAME_SET: ReadonlySet<string> = new Set(FIELD_NAMES)

/**
 * Validate and trim a project display name.
 * @param value - candidate display name.
 * @returns the trimmed name, or the first constraint it violates.
 */
export function checkProjectName(value: string): ProjectNameCheck {
  const name = value.trim()
  if (name.length === 0) return { kind: 'invalid', reason: 'empty' }
  if (CONTROL_CHARACTER_PATTERN.test(name)) return { kind: 'invalid', reason: 'control' }
  if (Array.from(name).length > PROJECT_NAME_MAX_LENGTH) return { kind: 'invalid', reason: 'too-long' }
  return { kind: 'valid', name }
}

/**
 * Whether an untrusted value is an 8-4-4-4-12 hexadecimal UUID usable as a project id.
 * @param value - candidate project id.
 * @returns true for a hyphenated UUID with hexadecimal groups.
 */
export function isProjectId(value: unknown): value is string {
  return typeof value === 'string' && PROJECT_ID_PATTERN.test(value)
}

/** Classification of a project manifest read or parse failure. */
export type ProjectManifestProblem =
  | { readonly kind: 'invalid-json' }
  | { readonly kind: 'not-object' }
  | { readonly kind: 'unsupported-version'; readonly formatVersion: number }
  | { readonly kind: 'missing-field'; readonly field: ProjectManifestField }
  | { readonly kind: 'invalid-field'; readonly field: ProjectManifestField; readonly reason: 'type' | 'value' }
  | { readonly kind: 'unknown-field'; readonly field: string }
  | { readonly kind: 'read'; readonly code?: string }

/** Machine-routable failure codes carried by {@link ProjectManifestError}. */
export const PROJECT_MANIFEST_ERROR_CODES = [
  'PROJECT_MANIFEST_INVALID_JSON',
  'PROJECT_MANIFEST_NOT_OBJECT',
  'PROJECT_MANIFEST_UNSUPPORTED_VERSION',
  'PROJECT_MANIFEST_MISSING_FIELD',
  'PROJECT_MANIFEST_INVALID_FIELD',
  'PROJECT_MANIFEST_UNKNOWN_FIELD',
  'PROJECT_MANIFEST_READ_FAILED',
] as const

/** One machine-routable project manifest failure code. */
export type ProjectManifestErrorCode = typeof PROJECT_MANIFEST_ERROR_CODES[number]

function manifestErrorCode(problem: ProjectManifestProblem): ProjectManifestErrorCode {
  switch (problem.kind) {
    case 'invalid-json':
      return 'PROJECT_MANIFEST_INVALID_JSON'
    case 'not-object':
      return 'PROJECT_MANIFEST_NOT_OBJECT'
    case 'unsupported-version':
      return 'PROJECT_MANIFEST_UNSUPPORTED_VERSION'
    case 'missing-field':
      return 'PROJECT_MANIFEST_MISSING_FIELD'
    case 'invalid-field':
      return 'PROJECT_MANIFEST_INVALID_FIELD'
    case 'unknown-field':
      return 'PROJECT_MANIFEST_UNKNOWN_FIELD'
    case 'read':
      return 'PROJECT_MANIFEST_READ_FAILED'
    default:
      return assertNever(problem)
  }
}

const FIELD_GUIDANCE: Readonly<Record<ProjectManifestField, string>> = {
  formatVersion: 'must be the integer 1',
  id: 'must be a UUID',
  name: `must be a non-empty display name of at most ${String(PROJECT_NAME_MAX_LENGTH)} characters without control characters`,
  createdAt: 'must be a non-negative safe integer of Unix milliseconds',
  updatedAt: 'must be a non-negative safe integer of Unix milliseconds',
}

function manifestProblemMessage(problem: ProjectManifestProblem, path: string): string {
  switch (problem.kind) {
    case 'invalid-json':
      return `project manifest is not valid JSON: ${path}`
    case 'not-object':
      return `project manifest must contain a JSON object: ${path}`
    case 'unsupported-version':
      return `project manifest formatVersion ${String(problem.formatVersion)} is not supported; this DSHs version supports formatVersion ${String(PROJECT_MANIFEST_FORMAT_VERSION)}: ${path}`
    case 'missing-field':
      return `project manifest is missing required field "${problem.field}": ${path}`
    case 'invalid-field':
      return `project manifest field "${problem.field}" ${FIELD_GUIDANCE[problem.field]}: ${path}`
    case 'unknown-field':
      return `project manifest field "${problem.field}" is not supported in formatVersion ${String(PROJECT_MANIFEST_FORMAT_VERSION)}: ${path}`
    case 'read':
      if (problem.code === undefined) return `project manifest could not be read: ${path}`
      return `project manifest could not be read (${problem.code}): ${path}`
    default:
      return assertNever(problem)
  }
}

/** Typed manifest failure with a stable classification and the manifest path, never manifest contents. */
export class ProjectManifestError extends HarnessError {
  override readonly code: ProjectManifestErrorCode

  /**
   * @param problem - Stable failure classification.
   * @param path - Manifest file path involved in the failure.
  * @param options - Original filesystem error, when one exists.
   */
  constructor(readonly problem: ProjectManifestProblem, readonly path: string, options?: ErrorOptions) {
    const code = manifestErrorCode(problem)
    super(manifestProblemMessage(problem, path), code, options)
    this.name = 'ProjectManifestError'
    this.code = code
  }
}

/** Outcome of parsing manifest text. */
export type ProjectManifestParseResult =
  | { readonly kind: 'valid'; readonly manifest: ProjectManifest }
  | { readonly kind: 'invalid'; readonly error: ProjectManifestError }

/** Outcome of reading a manifest from disk; a valid root is the directory containing the manifest. */
export type ProjectManifestRead =
  | { readonly kind: 'missing'; readonly manifestPath: string }
  | {
    readonly kind: 'ready'
    readonly manifest: ProjectManifest
    readonly manifestPath: string
    readonly rootDir: string
  }
  | { readonly kind: 'error'; readonly manifestPath: string; readonly error: ProjectManifestError }

/** Whether a parsed JSON value is a non-array object. */
function isJsonObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function invalidManifest(problem: ProjectManifestProblem, manifestPath: string): ProjectManifestParseResult {
  return { kind: 'invalid', error: new ProjectManifestError(problem, manifestPath) }
}

function readTimestamp(
  value: Record<string, unknown>,
  field: 'createdAt' | 'updatedAt',
  manifestPath: string,
): { readonly value: number } | { readonly failure: ProjectManifestParseResult } {
  const timestamp = value[field]
  if (timestamp === undefined) return { failure: invalidManifest({ kind: 'missing-field', field }, manifestPath) }
  if (typeof timestamp !== 'number') return { failure: invalidManifest({ kind: 'invalid-field', field, reason: 'type' }, manifestPath) }
  if (!Number.isSafeInteger(timestamp) || timestamp < 0) {
    return { failure: invalidManifest({ kind: 'invalid-field', field, reason: 'value' }, manifestPath) }
  }
  return { value: timestamp }
}

/**
 * Parse and validate JSON text as a strict v1 project manifest.
 * An unsupported formatVersion is reported before any v1 field validation, and unknown fields are rejected.
 * Parsed names are trimmed and parsed ids are canonicalized to lowercase.
 * @param raw - Complete manifest file text; a leading UTF-8 BOM is accepted.
 * @param manifestPath - Manifest location used in the error message.
 * @returns the validated manifest, or a typed error with a stable classification.
 */
export function parseProjectManifest(raw: string, manifestPath: string): ProjectManifestParseResult {
  const source = raw.startsWith('\uFEFF') ? raw.slice(1) : raw
  let value: unknown
  try {
    value = JSON.parse(source)
  } catch (_error) {
    // JSON.parse syntax messages may quote file contents; diagnostics expose only the path and category.
    return invalidManifest({ kind: 'invalid-json' }, manifestPath)
  }
  if (!isJsonObject(value)) return invalidManifest({ kind: 'not-object' }, manifestPath)

  const formatVersion = value.formatVersion
  if (formatVersion === undefined) return invalidManifest({ kind: 'missing-field', field: 'formatVersion' }, manifestPath)
  if (typeof formatVersion !== 'number') return invalidManifest({ kind: 'invalid-field', field: 'formatVersion', reason: 'type' }, manifestPath)
  if (!Number.isSafeInteger(formatVersion)) return invalidManifest({ kind: 'invalid-field', field: 'formatVersion', reason: 'value' }, manifestPath)
  if (formatVersion !== PROJECT_MANIFEST_FORMAT_VERSION) {
    return invalidManifest({ kind: 'unsupported-version', formatVersion }, manifestPath)
  }

  const id = value.id
  if (id === undefined) return invalidManifest({ kind: 'missing-field', field: 'id' }, manifestPath)
  if (typeof id !== 'string') return invalidManifest({ kind: 'invalid-field', field: 'id', reason: 'type' }, manifestPath)
  if (!isProjectId(id)) return invalidManifest({ kind: 'invalid-field', field: 'id', reason: 'value' }, manifestPath)

  const name = value.name
  if (name === undefined) return invalidManifest({ kind: 'missing-field', field: 'name' }, manifestPath)
  if (typeof name !== 'string') return invalidManifest({ kind: 'invalid-field', field: 'name', reason: 'type' }, manifestPath)
  const checkedName = checkProjectName(name)
  if (checkedName.kind === 'invalid') return invalidManifest({ kind: 'invalid-field', field: 'name', reason: 'value' }, manifestPath)

  const createdAt = readTimestamp(value, 'createdAt', manifestPath)
  if ('failure' in createdAt) return createdAt.failure
  const updatedAt = readTimestamp(value, 'updatedAt', manifestPath)
  if ('failure' in updatedAt) return updatedAt.failure

  for (const field of Object.keys(value)) {
    if (!FIELD_NAME_SET.has(field)) return invalidManifest({ kind: 'unknown-field', field }, manifestPath)
  }

  return {
    kind: 'valid',
    manifest: {
      formatVersion: PROJECT_MANIFEST_FORMAT_VERSION,
      id: id.toLowerCase(),
      name: checkedName.name,
      createdAt: createdAt.value,
      updatedAt: updatedAt.value,
    },
  }
}

/**
 * Serialize a typed manifest in its canonical v1 field order with two-space indentation and one trailing newline.
 * @param manifest - Validated manifest values.
 * @returns complete manifest file text.
 */
export function serializeProjectManifest(manifest: ProjectManifest): string {
  const ordered = {
    formatVersion: manifest.formatVersion,
    id: manifest.id,
    name: manifest.name,
    createdAt: manifest.createdAt,
    updatedAt: manifest.updatedAt,
  }
  return `${JSON.stringify(ordered, undefined, 2)}\n`
}

/**
 * Read and validate a project manifest without changing it.
 * The returned root directory is derived from the resolved manifest path, so moving the project
 * to another directory relocates every derived path on the next read.
 * @param manifestPath - Manifest file to read.
 * @returns missing, validated manifest and root, or a typed read/validation failure.
 */
export async function readProjectManifest(manifestPath: string): Promise<ProjectManifestRead> {
  const path = resolve(manifestPath)
  let raw: string
  try {
    raw = await readFile(path, 'utf8')
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'ENOENT') return { kind: 'missing', manifestPath: path }
    let problem: ProjectManifestProblem = { kind: 'read' }
    if (code !== undefined) problem = { kind: 'read', code }
    return { kind: 'error', manifestPath: path, error: new ProjectManifestError(problem, path, { cause: error }) }
  }
  const parsed = parseProjectManifest(raw, path)
  if (parsed.kind === 'invalid') return { kind: 'error', manifestPath: path, error: parsed.error }
  return { kind: 'ready', manifest: parsed.manifest, manifestPath: path, rootDir: dirname(path) }
}
