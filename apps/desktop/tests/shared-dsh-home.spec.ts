import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { inspectSharedDshHome } from '../src/shared-dsh-home.ts'

async function newHome(): Promise<string> {
  const home = await mkdtemp(join(tmpdir(), 'dshs-shared-home-'))
  onTestFinished(() => rm(home, { recursive: true, force: true }))
  await mkdir(join(home, 'storages'), { recursive: true })
  return home
}

function storage(name: string, version: number): string {
  return JSON.stringify({ unit: { name, version }, tables: {} })
}

it('accepts an absent or current-version shared storage layout', async () => {
  const home = await newHome()
  await expect(inspectSharedDshHome(home)).resolves.toEqual({ kind: 'compatible' })
  await writeFile(join(home, 'storages', 'workspace.json'), storage('workspace', 3))
  await writeFile(join(home, 'storages', 'schedule.json'), storage('schedule', 3))
  await expect(inspectSharedDshHome(home)).resolves.toEqual({ kind: 'compatible' })
})

it('rejects a DSH NEXT v2 workspace before DSHs can upgrade it', async () => {
  const home = await newHome()
  await writeFile(join(home, 'storages', 'workspace.json'), storage('workspace', 2))
  await expect(inspectSharedDshHome(home)).resolves.toEqual({
    kind: 'incompatible',
    conflict: { domain: 'workspace', path: join(home, 'storages', 'workspace.json'), found: 2, expected: 3 },
  })
})

it('checks schedule after accepting a current workspace store', async () => {
  const home = await newHome()
  await writeFile(join(home, 'storages', 'workspace.json'), storage('workspace', 3))
  await writeFile(join(home, 'storages', 'schedule.json'), storage('schedule', 2))
  await expect(inspectSharedDshHome(home)).resolves.toEqual({
    kind: 'incompatible',
    conflict: { domain: 'schedule', path: join(home, 'storages', 'schedule.json'), found: 2, expected: 3 },
  })
})

it('blocks malformed or unknown-version stores rather than letting the Host rewrite them', async () => {
  const home = await newHome()
  await writeFile(join(home, 'storages', 'workspace.json'), '{broken')
  await expect(inspectSharedDshHome(home)).resolves.toMatchObject({
    kind: 'incompatible',
    conflict: { domain: 'workspace', found: undefined, expected: 3 },
  })
  await writeFile(join(home, 'storages', 'workspace.json'), storage('workspace', 4))
  await expect(inspectSharedDshHome(home)).resolves.toMatchObject({
    kind: 'incompatible', conflict: { domain: 'workspace', found: 4 },
  })
})
