import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { en, zh, formatDesktopMessage } from '../src/locale.ts'
import { ProjectHostContextError, resolveProjectHostContext } from '../src/project-host-context.ts'
import { initializeProject } from '../src/project-initializer.ts'
import { parseProjectManifest } from '../src/project-manifest.ts'
import { ProjectProfileError } from '../src/project-profile.ts'
import {
  describeProjectWelcomeError,
  projectExistsError,
  projectHostStartError,
  projectHostStopError,
  projectHostTimeoutError,
} from '../src/project-welcome-errors.ts'

describe('project welcome error descriptions', () => {
  const roots: string[] = []
  afterEach(() => {
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
  })

  function tempRoot(): string {
    const root = mkdtempSync(join(tmpdir(), 'dshs-welcome-errors-'))
    roots.push(root)
    return root
  }

  it('localizes an unsupported manifest version with its version and path', () => {
    const path = join(tempRoot(), 'dshs.project.json')
    const parsed = parseProjectManifest('{"formatVersion":2}', path)
    expect(parsed.kind).toBe('invalid')
    if (parsed.kind !== 'invalid') throw new Error('expected an invalid manifest')
    const described = describeProjectWelcomeError(parsed.error, en, path)
    expect(described).toMatchObject({ code: 'manifest-unsupported-version', path })
    expect(described.message).toBe(formatDesktopMessage(en.projectWelcomeErrorManifestUnsupportedVersion, { version: '2' }))
    expect(described.detail).toContain('formatVersion 2')
    expect(describeProjectWelcomeError(parsed.error, zh, path).message)
      .toBe(formatDesktopMessage(zh.projectWelcomeErrorManifestUnsupportedVersion, { version: '2' }))
  })

  it('names the invalid manifest field without exposing file contents', () => {
    const path = join(tempRoot(), 'dshs.project.json')
    const parsed = parseProjectManifest(JSON.stringify({
      formatVersion: 1, id: '00000000-0000-4000-8000-000000000001', name: 'Field test',
      createdAt: 0, updatedAt: 0, unexpected: 'secret value',
    }), path)
    if (parsed.kind !== 'invalid') throw new Error('expected an invalid manifest')
    const described = describeProjectWelcomeError(parsed.error, en, path)
    expect(described.code).toBe('manifest-unknown-field')
    expect(described.message).toContain('unexpected')
    expect(described.detail).not.toContain('secret value')
  })

  it('reports a missing manifest through the Host context resolver', async () => {
    const path = join(tempRoot(), '..', 'missing-dshs-project.json')
    const error = await resolveProjectHostContext(path).catch((failure: unknown) => failure)
    expect(error).toBeInstanceOf(ProjectHostContextError)
    const described = describeProjectWelcomeError(error, en, path)
    expect(described.code).toBe('manifest-missing')
    expect(described.path).toBe(path)
    expect(described.message).toBe(en.projectWelcomeErrorManifestMissing)
  })

  it('maps initialization failures to their path and localized guidance', async () => {
    const root = join(tempRoot(), 'not-created')
    const result = await initializeProject(root)
    expect(result.kind).toBe('failed')
    if (result.kind !== 'failed') throw new Error('expected a failed initialization')
    const described = describeProjectWelcomeError(result.error, en, join(root, 'dshs.project.json'))
    expect(described.code).toBe('project-root-unavailable')
    expect(described.path).toBe(root)
    expect(described.message).toContain(root)
    expect(described.detail).toContain('project root does not exist')
  })

  it('maps profile failures and Host startup failures with raw detail', () => {
    const profileDir = join(tempRoot(), '.dsh', 'profiles', 'project')
    const profile = new ProjectProfileError({ kind: 'missing-bundles', profileDir, missing: ['@deepseek-ai/dsh-base'] })
    expect(describeProjectWelcomeError(profile, en)).toMatchObject({
      code: 'PROJECT_PROFILE_MISSING_BUNDLES', path: profileDir, message: en.projectWelcomeErrorProfile,
    })
    const host = projectHostStartError(new Error('host process exited with code 1'), zh, 'C:\\p\\dshs.project.json')
    expect(host).toMatchObject({
      code: 'project-host-start-failed', path: 'C:\\p\\dshs.project.json',
      message: zh.projectWelcomeErrorHostStart, detail: 'host process exited with code 1',
    })
  })

  it('uses the non-overwrite message for an existing project and a generic fallback otherwise', () => {
    const path = join(tempRoot(), 'dshs.project.json')
    expect(projectExistsError(en, path)).toEqual({
      code: 'project-exists', message: en.projectWelcomeErrorProjectExists, path,
    })
    const unknown = describeProjectWelcomeError(new Error('disk exploded'), en, path)
    expect(unknown).toMatchObject({
      code: 'unexpected', path, message: en.projectWelcomeErrorUnknown, detail: 'disk exploded',
    })
    expect(describeProjectWelcomeError(new Error(''), zh, path)).not.toHaveProperty('detail')
  })

  it('describes a startup timeout and a failed stop with retryable diagnostics', () => {
    const timeout = projectHostTimeoutError(new Error('project open exceeded its startup deadline'), en, 'C:\\p\\dshs.project.json')
    expect(timeout).toEqual({
      code: 'project-host-start-timeout', path: 'C:\\p\\dshs.project.json',
      message: en.projectWelcomeErrorHostTimeout, detail: 'project open exceeded its startup deadline',
    })
    expect(projectHostStopError(zh, undefined)).toEqual({
      code: 'project-host-stop-failed', message: zh.projectWelcomeErrorHostStop,
    })
    expect(projectHostStopError(en, 'C:\\p\\dshs.project.json', '  ')).not.toHaveProperty('detail')
    expect(projectHostStopError(en, 'C:\\p\\dshs.project.json', 'child did not exit')).toMatchObject({
      path: 'C:\\p\\dshs.project.json', detail: 'child did not exit', message: en.projectWelcomeErrorHostStop,
    })
  })
})
