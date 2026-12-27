import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import {
  ProjectHostRuntime,
  ProjectHostRuntimeError,
  type ProjectHostHandle,
  type ProjectHostState,
} from '../src/project-host-runtime.ts'
import {
  PROJECT_HOST_HOME_ENV,
  PROJECT_HOST_NAME_ENV,
  PROJECT_HOST_ROOT_ENV,
  type ProjectHostContext,
} from '../src/project-host-context.ts'
import { resolveProjectLayout } from '../src/project-layout.ts'
import { defaultProjectProfileName, projectProfileDirectory } from '../src/project-profiles.ts'

function deferred(): { promise: Promise<void>; resolve(): void } {
  let resolve!: () => void
  const promise = new Promise<void>((accept) => { resolve = accept })
  return { promise, resolve }
}

function contextFor(manifestPath: string): ProjectHostContext {
  const layout = resolveProjectLayout(join(tmpdir(), 'dshs-runtime-test', manifestPath, 'dshs.project.json'))
  const manifest = {
    formatVersion: 1 as const,
    id: '00000000-0000-4000-8000-000000000001',
    name: manifestPath,
    createdAt: 0,
    updatedAt: 0,
  }
  const profileName = defaultProjectProfileName(manifest.name)
  return {
    manifest,
    manifestPath: layout.manifestPath,
    layout,
    rootDir: layout.rootDir,
    dataDir: layout.dataDir,
    profileName,
    profileDir: projectProfileDirectory(layout, profileName),
    cwd: layout.rootDir,
    environment: {
      [PROJECT_HOST_HOME_ENV]: layout.dataDir,
      [PROJECT_HOST_ROOT_ENV]: layout.rootDir,
      [PROJECT_HOST_NAME_ENV]: manifest.name,
    },
  }
}

class FakeHost implements ProjectHostHandle {
  startCalls = 0
  stopCalls = 0
  startGate: Promise<void> | undefined
  stopGate: Promise<void> | undefined
  startFailure: unknown
  stopFailure: unknown
  onFailure: ((error: Error) => void) | undefined

  async start(): Promise<void> {
    this.startCalls++
    if (this.startGate !== undefined) await this.startGate
    if (this.startFailure !== undefined) throw this.startFailure
  }

  async stop(): Promise<void> {
    this.stopCalls++
    if (this.stopGate !== undefined) await this.stopGate
    if (this.stopFailure !== undefined) throw this.stopFailure
  }
}

function setup(configureHost?: (host: FakeHost) => void) {
  const contexts = new Map<string, ProjectHostContext>()
  const resolveContext = vi.fn(async (manifestPath: string) => {
    const context = contexts.get(manifestPath)
    if (context === undefined) throw new Error(`unknown project ${manifestPath}`)
    return context
  })
  const prepareProfile = vi.fn(async () => {})
  const hosts: FakeHost[] = []
  const states: ProjectHostState[] = []
  const runtime = new ProjectHostRuntime<FakeHost>({
    resolveContext,
    prepareProfile,
    createHost: (_context, onFailure) => {
      const host = new FakeHost()
      host.onFailure = onFailure
      configureHost?.(host)
      hosts.push(host)
      return host
    },
    publish: (state) => { states.push(state) },
  })
  return { runtime, contexts, resolveContext, prepareProfile, hosts, states }
}

it('resolves, prepares, then starts one Host and publishes the ready context', async () => {
  const startGate = deferred()
  const { runtime, contexts, resolveContext, prepareProfile, hosts, states } = setup((host) => {
    host.startGate = startGate.promise
  })
  const context = contextFor('alpha')
  contexts.set(context.manifestPath, context)

  const start = runtime.start(context.manifestPath)
  await expect.poll(() => hosts.length).toBe(1)
  expect(resolveContext).toHaveBeenCalledExactlyOnceWith(context.manifestPath)
  expect(prepareProfile).toHaveBeenCalledExactlyOnceWith(context)
  expect(runtime.state).toEqual({ phase: 'starting', manifestPath: context.manifestPath })
  expect(runtime.host).toBeUndefined()
  startGate.resolve()
  await expect(start).resolves.toBe(context)
  expect(runtime.state).toEqual({ phase: 'ready', context })
  expect(runtime.context).toBe(context)
  expect(runtime.host).toBe(hosts[0])
  expect(states.map(state => state.phase)).toEqual(['starting', 'ready'])
})

it('rejects a second start while a Host is active and never creates a second child', async () => {
  const { runtime, contexts, hosts } = setup()
  const first = contextFor('first')
  const second = contextFor('second')
  contexts.set(first.manifestPath, first)
  contexts.set(second.manifestPath, second)

  const firstStart = runtime.start(first.manifestPath)
  const pendingSecond = runtime.start(second.manifestPath)
  await expect(firstStart).resolves.toBe(first)
  const secondFailure: unknown = await pendingSecond.catch((error: unknown) => error)
  expect(secondFailure).toBeInstanceOf(ProjectHostRuntimeError)
  expect(secondFailure).toMatchObject({ code: 'PROJECT_HOST_RUNTIME_ACTIVE' })
  expect(hosts).toHaveLength(1)
  expect(runtime.context).toBe(first)
})

it('stops a failed startup and allows a retry without leaving a second Host', async () => {
  let failStart = true
  const { runtime, contexts, hosts, states } = setup((host) => {
    if (failStart) host.startFailure = new Error('Host refused startup')
  })
  const first = contextFor('first')
  const second = contextFor('second')
  contexts.set(first.manifestPath, first)
  contexts.set(second.manifestPath, second)

  await expect(runtime.start(first.manifestPath)).rejects.toThrow('Host refused startup')
  expect(hosts[0]!.stopCalls).toBe(1)
  expect(runtime.context).toBeUndefined()
  expect(runtime.state).toMatchObject({ phase: 'error', manifestPath: first.manifestPath })
  expect(states.map(state => state.phase)).toEqual(['starting', 'error'])

  failStart = false
  await expect(runtime.start(second.manifestPath)).resolves.toBe(second)
  expect(hosts).toHaveLength(2)
  expect(runtime.host).toBe(hosts[1])
})

it('reports profile preparation failures before creating a Host', async () => {
  const { runtime, contexts, hosts, states, prepareProfile } = setup()
  const context = contextFor('first')
  contexts.set(context.manifestPath, context)
  prepareProfile.mockRejectedValueOnce(new Error('profile manifest is invalid'))

  await expect(runtime.start(context.manifestPath)).rejects.toThrow('profile manifest is invalid')
  expect(hosts).toHaveLength(0)
  expect(runtime.state).toMatchObject({ phase: 'error', message: 'profile manifest is invalid' })
  expect(states.map(state => state.phase)).toEqual(['starting', 'error'])
})

it('waits for a Host to stop, publishes stopping, and clears its context before a later start', async () => {
  const { runtime, contexts, hosts, states } = setup()
  const first = contextFor('first')
  const second = contextFor('second')
  contexts.set(first.manifestPath, first)
  contexts.set(second.manifestPath, second)
  await runtime.start(first.manifestPath)
  const stopGate = deferred()
  hosts[0]!.stopGate = stopGate.promise
  let stopped = false

  const stop = runtime.stop().then(() => { stopped = true })
  await expect.poll(() => runtime.state.phase).toBe('stopping')
  expect(runtime.state).toEqual({ phase: 'stopping', context: first })
  expect(runtime.host).toBeUndefined()
  expect(stopped).toBe(false)
  stopGate.resolve()
  await stop
  expect(stopped).toBe(true)
  expect(runtime.state).toEqual({ phase: 'idle' })
  expect(runtime.context).toBeUndefined()
  expect(states.map(state => state.phase)).toEqual(['starting', 'ready', 'stopping', 'idle'])

  await expect(runtime.start(second.manifestPath)).resolves.toBe(second)
})

it('switches projects only after the previous Host completes teardown', async () => {
  const { runtime, contexts, hosts } = setup()
  const first = contextFor('first')
  const second = contextFor('second')
  contexts.set(first.manifestPath, first)
  contexts.set(second.manifestPath, second)
  await runtime.start(first.manifestPath)
  const stopGate = deferred()
  hosts[0]!.stopGate = stopGate.promise

  const switched = runtime.switchTo(second.manifestPath)
  await expect.poll(() => hosts[0]!.stopCalls).toBe(1)
  expect(hosts).toHaveLength(1)
  expect(runtime.state.phase).toBe('stopping')
  stopGate.resolve()
  await expect(switched).resolves.toBe(second)
  expect(hosts).toHaveLength(2)
  expect(runtime.state).toEqual({ phase: 'ready', context: second })
})

it('keeps the old Host as a blocker when a switch cannot stop it', async () => {
  const { runtime, contexts, hosts } = setup()
  const first = contextFor('first')
  const second = contextFor('second')
  contexts.set(first.manifestPath, first)
  contexts.set(second.manifestPath, second)
  await runtime.start(first.manifestPath)
  hosts[0]!.stopFailure = new Error('Host did not exit')

  await expect(runtime.switchTo(second.manifestPath)).rejects.toThrow('Host did not exit')
  expect(hosts).toHaveLength(1)
  expect(runtime.state).toMatchObject({ phase: 'error' })
  await expect(runtime.start(second.manifestPath)).rejects.toMatchObject({ code: 'PROJECT_HOST_RUNTIME_ACTIVE' })

  hosts[0]!.stopFailure = undefined
  await runtime.stop()
  expect(runtime.state).toEqual({ phase: 'idle' })
  await expect(runtime.start(second.manifestPath)).resolves.toBe(second)
})

it('cleans up a Host failure after readiness and permits a later start', async () => {
  const { runtime, contexts, hosts } = setup()
  const first = contextFor('first')
  const second = contextFor('second')
  contexts.set(first.manifestPath, first)
  contexts.set(second.manifestPath, second)
  await runtime.start(first.manifestPath)
  hosts[0]!.onFailure?.(new Error('backend exited'))
  expect(runtime.state).toMatchObject({ phase: 'error', message: 'backend exited' })
  expect(runtime.host).toBeUndefined()
  await expect.poll(() => hosts[0]!.stopCalls).toBe(1)
  await expect.poll(() => runtime.context).toBeUndefined()
  await expect(runtime.start(second.manifestPath)).resolves.toBe(second)
  expect(hosts).toHaveLength(2)
})

it('keeps a failed teardown as a blocker after a startup failure until a later stop succeeds', async () => {
  let failStart = true
  const { runtime, contexts, hosts } = setup((host) => {
    if (failStart) {
      host.startFailure = new Error('startup failed')
      host.stopFailure = new Error('cleanup failed')
    }
  })
  const first = contextFor('first')
  contexts.set(first.manifestPath, first)

  const failure: unknown = await runtime.start(first.manifestPath).catch((error: unknown) => error)
  expect(failure).toBeInstanceOf(AggregateError)
  expect((failure as AggregateError).message).toBe('project Host startup and cleanup failed')
  expect(runtime.state).toMatchObject({ phase: 'error' })
  await expect(runtime.start(first.manifestPath)).rejects.toMatchObject({ code: 'PROJECT_HOST_RUNTIME_ACTIVE' })

  failStart = false
  hosts[0]!.stopFailure = undefined
  await runtime.stop()
  expect(runtime.state).toEqual({ phase: 'idle' })
  await expect(runtime.start(first.manifestPath)).resolves.toBe(first)
})

it('closes permanently and drains a starting Host before rejecting new starts', async () => {
  const startGate = deferred()
  const { runtime, contexts, hosts } = setup((host) => {
    host.startGate = startGate.promise
  })
  const context = contextFor('first')
  contexts.set(context.manifestPath, context)

  const pendingStart = runtime.start(context.manifestPath)
  await expect.poll(() => hosts.length).toBe(1)
  const close = runtime.close()
  await expect(runtime.start(context.manifestPath)).rejects.toMatchObject({ code: 'PROJECT_HOST_RUNTIME_CLOSED' })
  startGate.resolve()
  await expect(pendingStart).resolves.toBe(context)
  await close
  expect(hosts[0]!.stopCalls).toBe(1)
  expect(runtime.state).toEqual({ phase: 'idle' })
  expect(runtime.context).toBeUndefined()
})
