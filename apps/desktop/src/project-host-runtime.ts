/** Serialized lifecycle owner for the single active project Desktop Host. */

import { HarnessError } from '@deepseek-ai/dsh-error'
import { desktopErrorState } from './startup-error.ts'
import { ensureProjectProfile } from './project-profile.ts'
import { resolveProjectHostContext, type ProjectHostContext } from './project-host-context.ts'

/** State of the shell's single project Host, suitable for a welcome-page status view. */
export type ProjectHostState =
  | { readonly phase: 'idle' }
  | { readonly phase: 'starting'; readonly manifestPath: string }
  | { readonly phase: 'ready'; readonly context: ProjectHostContext }
  | { readonly phase: 'stopping'; readonly context: ProjectHostContext }
  | { readonly phase: 'error'; readonly manifestPath: string; readonly message: string; readonly failure: unknown }

/** Child lifecycle required by the project Host runtime. */
export interface ProjectHostHandle {
  /** @returns readiness after the child accepts application requests. */
  start(): Promise<unknown>
  /** @returns completion of child exit and flush. */
  stop(): Promise<void>
}

/** Creates the child adapter for one validated project Host context. */
export type ProjectHostFactory<Host extends ProjectHostHandle> =
  (context: ProjectHostContext, onFailure: (error: Error) => void) => Host

/** Inputs of {@link ProjectHostRuntime}; context resolution and profile preparation are replaceable for tests. */
export interface ProjectHostRuntimeOptions<Host extends ProjectHostHandle> {
  /** Allocate the Host child for a validated project context. */
  readonly createHost: ProjectHostFactory<Host>
  /** Context resolver seam for tests; defaults to the canonical manifest-derived resolver. */
  readonly resolveContext?: (manifestPath: string) => Promise<ProjectHostContext>
  /** Profile preparation seam for tests; defaults to the project profile preparation. */
  readonly prepareProfile?: (context: ProjectHostContext) => Promise<void>
  /** Receives each state transition; listener failures are logged without changing the lifecycle. */
  readonly publish?: (state: ProjectHostState) => void
}

/** Machine-routable codes carried by {@link ProjectHostRuntimeError}. */
export const PROJECT_HOST_RUNTIME_ERROR_CODES = [
  'PROJECT_HOST_RUNTIME_ACTIVE',
  'PROJECT_HOST_RUNTIME_CLOSED',
] as const

/** One machine-routable project Host runtime failure code. */
export type ProjectHostRuntimeErrorCode = typeof PROJECT_HOST_RUNTIME_ERROR_CODES[number]

/** Failure to admit a lifecycle request in the single-active-project Host runtime. */
export class ProjectHostRuntimeError extends HarnessError {
  override readonly code: ProjectHostRuntimeErrorCode

  /**
   * @param code - Stable admission failure code.
   */
  constructor(code: ProjectHostRuntimeErrorCode) {
    super(code === 'PROJECT_HOST_RUNTIME_ACTIVE'
      ? 'a project Host is already active; stop it before starting another'
      : 'the project Host runtime is closed', code)
    this.name = 'ProjectHostRuntimeError'
    this.code = code
  }
}

interface ActiveEntry<Host extends ProjectHostHandle> {
  readonly context: ProjectHostContext
  readonly host: Host
  failure?: Error
}

function errorState(manifestPath: string, error: unknown): ProjectHostState {
  return { phase: 'error', manifestPath, message: desktopErrorState(error).message, failure: error }
}

/**
 * Owns at most one project Host. Start, stop, and switch requests are serialized: a stop or switch
 * waits for an in-flight start to settle, and a start is rejected while a Host (including an
 * unconfirmed teardown) still exists. A failed start stops its child before reporting the error;
 * a child failure after readiness is reported through state and triggers teardown before the next
 * start can run.
 */
export class ProjectHostRuntime<Host extends ProjectHostHandle = ProjectHostHandle> {
  readonly #options: ProjectHostRuntimeOptions<Host>
  readonly #resolveContext: (manifestPath: string) => Promise<ProjectHostContext>
  readonly #prepareProfile: (context: ProjectHostContext) => Promise<void>
  #state: ProjectHostState = { phase: 'idle' }
  #entry: ActiveEntry<Host> | undefined
  #queue: Promise<void> = Promise.resolve()
  #closed = false
  #closePromise: Promise<void> | undefined

  /**
   * @param options - Host factory and the optional context/profile test seams.
   */
  constructor(options: ProjectHostRuntimeOptions<Host>) {
    this.#options = options
    this.#resolveContext = options.resolveContext ?? resolveProjectHostContext
    this.#prepareProfile = options.prepareProfile ?? (async (context) => { await ensureProjectProfile(context) })
  }

  /** Last published lifecycle state. */
  get state(): ProjectHostState {
    return this.#state
  }

  /** Context of the active or starting project; absent when no Host exists. */
  get context(): ProjectHostContext | undefined {
    return this.#entry?.context
  }

  /** Ready Host child; absent during startup, teardown, and error states. */
  get host(): Host | undefined {
    return this.#state.phase === 'ready' ? this.#entry?.host : undefined
  }

  /**
   * Validate a manifest, prepare its profile, and start the single project Host.
   * @param manifestPath - Project manifest path; resolved again on every start.
   * @returns the validated context after the Host reported readiness.
   * @throws {ProjectHostRuntimeError} when closed or another Host is active.
   */
  start(manifestPath: string): Promise<ProjectHostContext> {
    if (this.#closed) return Promise.reject(new ProjectHostRuntimeError('PROJECT_HOST_RUNTIME_CLOSED'))
    return this.#enqueue(async () => {
      if (this.#closed) throw new ProjectHostRuntimeError('PROJECT_HOST_RUNTIME_CLOSED')
      if (this.#entry !== undefined) throw new ProjectHostRuntimeError('PROJECT_HOST_RUNTIME_ACTIVE')
      return await this.#start(manifestPath)
    })
  }

  /**
   * Stop the active project Host and wait for exit and flush.
   * @returns completion after the Host has exited and the runtime is idle.
   */
  stop(): Promise<void> {
    return this.#enqueue(() => this.#stopEntry())
  }

  /**
   * Stop the active Host, if any, then start another project in one serialized operation.
   * @param manifestPath - Project manifest path for the next Host.
   * @returns the new validated context after readiness.
   * @throws {ProjectHostRuntimeError} when closed or the previous Host could not be stopped.
   */
  switchTo(manifestPath: string): Promise<ProjectHostContext> {
    if (this.#closed) return Promise.reject(new ProjectHostRuntimeError('PROJECT_HOST_RUNTIME_CLOSED'))
    return this.#enqueue(async () => {
      if (this.#closed) throw new ProjectHostRuntimeError('PROJECT_HOST_RUNTIME_CLOSED')
      await this.#stopEntry()
      if (this.#entry !== undefined) throw new ProjectHostRuntimeError('PROJECT_HOST_RUNTIME_ACTIVE')
      return await this.#start(manifestPath)
    })
  }

  /**
   * Permanently reject new starts and stop the active Host.
   * @returns completion after the active Host has exited and the runtime is idle.
   */
  close(): Promise<void> {
    this.#closed = true
    return this.#closePromise ??= this.#enqueue(() => this.#stopEntry())
  }

  #enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.#queue.then(operation, operation)
    this.#queue = result.then(() => undefined, () => undefined)
    return result
  }

  async #start(manifestPath: string): Promise<ProjectHostContext> {
    this.#setState({ phase: 'starting', manifestPath })
    let context: ProjectHostContext
    try {
      context = await this.#resolveContext(manifestPath)
      await this.#prepareProfile(context)
    } catch (error) {
      this.#setState(errorState(manifestPath, error))
      throw error
    }
    let entry: ActiveEntry<Host> | undefined
    try {
      const host = this.#options.createHost(context, (error) => {
        if (entry !== undefined) this.#hostFailed(entry, error)
      })
      entry = { context, host }
      this.#entry = entry
      await host.start()
      if (entry.failure !== undefined) throw entry.failure
      this.#setState({ phase: 'ready', context })
      return context
    } catch (error) {
      if (entry === undefined) {
        this.#setState(errorState(manifestPath, error))
        throw error
      }
      return await this.#failStart(entry, error, manifestPath)
    }
  }

  async #failStart(entry: ActiveEntry<Host>, error: unknown, manifestPath: string): Promise<never> {
    try {
      await entry.host.stop()
    } catch (stopError) {
      const failure = /* plain-error: both startup and cleanup failures must reach the caller. */ new AggregateError(
        [error, stopError], 'project Host startup and cleanup failed',
      )
      this.#setState(errorState(manifestPath, failure))
      throw failure
    }
    if (this.#entry === entry) this.#entry = undefined
    this.#setState(errorState(manifestPath, error))
    throw error
  }

  #hostFailed(entry: ActiveEntry<Host>, error: Error): void {
    if (this.#entry !== entry || entry.failure !== undefined) return
    entry.failure = error
    if (this.#state.phase !== 'ready') return
    this.#setState(errorState(entry.context.manifestPath, error))
    void this.#enqueue(async () => {
      if (this.#entry !== entry) return
      try {
        await entry.host.stop()
      } catch (stopError) {
        const failure = /* plain-error: both failure and cleanup errors must reach the consumer. */ new AggregateError(
          [error, stopError], 'project Host failed and could not stop',
        )
        this.#setState(errorState(entry.context.manifestPath, failure))
        return
      }
      if (this.#entry === entry) this.#entry = undefined
    })
  }

  async #stopEntry(): Promise<void> {
    const entry = this.#entry
    if (entry === undefined) {
      if (this.#state.phase === 'error') this.#setState({ phase: 'idle' })
      return
    }
    this.#setState({ phase: 'stopping', context: entry.context })
    try {
      await entry.host.stop()
    } catch (error) {
      this.#setState(errorState(entry.context.manifestPath, error))
      throw error
    }
    if (this.#entry === entry) this.#entry = undefined
    this.#setState({ phase: 'idle' })
  }

  #setState(state: ProjectHostState): void {
    this.#state = state
    try {
      this.#options.publish?.(state)
    } catch (error) {
      console.error('project Host state listener failed', error)
    }
  }
}
