/** Cancellation and startup deadline shared by the steps of one project open operation. */

/** Time allowed from the start of a project open until its Host is ready and the first window is committed. */
export const PROJECT_OPEN_DEADLINE_MS = 60_000

/** The operation was cancelled because the user left the loading view. */
export class ProjectOperationAbortedError extends /* plain-error: the operation race carries a plain cancellation signal. */ Error {
  constructor() { super('project open was cancelled') }
}

/** The operation exceeded its startup deadline. */
export class ProjectOperationTimeoutError extends /* plain-error: the operation race carries a plain deadline signal. */ Error {
  constructor() { super('project open exceeded its startup deadline') }
}

/** Cancellation signal and absolute deadline of one project open operation. */
export interface ProjectOperationDeadline {
  readonly signal: AbortSignal
  /** Unix milliseconds after which a pending startup step fails with {@link ProjectOperationTimeoutError}. */
  readonly deadlineAt: number
}

/**
 * Await one startup step unless the operation is aborted or its deadline expires.
 * The step promise stays observed after the race so a late rejection cannot become unhandled.
 * @param operation - Cancellation signal and deadline of the project open.
 * @param promise - Step promise; its result is ignored after cancellation.
 * @returns the step result when it settles before cancellation or the deadline.
 */
export function awaitProjectStep<T>(operation: ProjectOperationDeadline, promise: Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const { signal, deadlineAt } = operation
    let settled = false
    function finish(settle: () => void): void {
      if (settled) return
      settled = true
      clearTimeout(timer)
      signal.removeEventListener('abort', onAbort)
      settle()
    }
    const onAbort = (): void => { finish(() => { reject(new ProjectOperationAbortedError()) }) }
    if (signal.aborted) {
      reject(new ProjectOperationAbortedError())
      return
    }
    const remaining = deadlineAt - Date.now()
    if (remaining <= 0) {
      reject(new ProjectOperationTimeoutError())
      return
    }
    const timer = setTimeout(() => { finish(() => { reject(new ProjectOperationTimeoutError()) }) }, remaining)
    signal.addEventListener('abort', onAbort, { once: true })
    promise.then(
      (value) => { finish(() => { resolve(value) }) },
      (error: unknown) => {
        finish(() => {
          reject(error instanceof Error ? error : /* plain-error: the race keeps one generic rejection shape. */ new Error(String(error)))
        })
      },
    )
  })
}
