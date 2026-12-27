/** Short-path packaged-runtime smoke copy verification. */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { withWindowsShortPathCopy } from '../scripts/smoke-short-path.ts'

const copyState = vi.hoisted(() => ({ tamper: false }))
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  return {
    ...actual,
    cp: async (source: string, destination: string, options?: Parameters<typeof actual.cp>[2]) => {
      await actual.cp(source, destination, options)
      if (copyState.tamper) await actual.appendFile(join(destination, 'DSHs.exe'), 'tampered')
    },
  }
})

const roots: string[] = []
afterEach(() => {
  copyState.tamper = false
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
  vi.clearAllMocks()
})

function appTree(): { parent: string; source: string } {
  const parent = mkdtempSync(join(tmpdir(), 'dsh-short-path-tree-'))
  roots.push(parent)
  const source = join(parent, 'application')
  mkdirSync(join(source, 'resources', 'nested'), { recursive: true })
  mkdirSync(join(source, 'empty'), { recursive: true })
  writeFileSync(join(source, 'DSHs.exe'), 'executable')
  writeFileSync(join(source, 'resources', 'nested', 'file.txt'), 'resource')
  return { parent, source }
}

it('copies the app, runs the callback on the copy, and removes only the copy', async () => {
  const { parent, source } = appTree()
  let copyRoot: string | undefined
  const result = await withWindowsShortPathCopy(source, async (copy) => {
    copyRoot = copy
    expect(copy).not.toBe(source)
    expect(copy.startsWith(parent)).toBe(true)
    expect(dirname(copy).startsWith(join(parent, 'dsh-psmoke-'))).toBe(true)
    expect(readFileSync(join(copy, 'resources', 'nested', 'file.txt'), 'utf8')).toBe('resource')
    expect(existsSync(join(copy, 'empty'))).toBe(true)
    return 'smoked'
  }, parent)
  expect(result).toBe('smoked')
  expect(copyRoot).toBeDefined()
  expect(existsSync(copyRoot!)).toBe(false)
  expect(readFileSync(join(source, 'DSHs.exe'), 'utf8')).toBe('executable')
})

it('removes the copy and preserves the callback error when smoke fails', async () => {
  const { parent, source } = appTree()
  let copyRoot: string | undefined
  const failure = new Error('packaged smoke failed')
  await expect(withWindowsShortPathCopy(source, async (copy) => {
    copyRoot = copy
    throw failure
  }, parent)).rejects.toBe(failure)
  expect(copyRoot).toBeDefined()
  expect(existsSync(copyRoot!)).toBe(false)
  expect(readdirSync(parent)).toEqual(['application'])
})

it('rejects a copy whose bytes changed before smoke runs', async () => {
  const { parent, source } = appTree()
  copyState.tamper = true
  let called = false
  await expect(withWindowsShortPathCopy(source, async () => {
    called = true
  }, parent)).rejects.toThrow(/short-path smoke copy verification failed/u)
  expect(called).toBe(false)
  expect(readdirSync(parent)).toEqual(['application'])
})

it('refuses a temporary parent inside the application tree', async () => {
  const { source } = appTree()
  let called = false
  await expect(withWindowsShortPathCopy(source, async () => {
    called = true
  }, join(source, 'tmp'))).rejects.toThrow(/must live outside the application tree/u)
  expect(called).toBe(false)
})
