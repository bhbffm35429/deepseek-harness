import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  PROJECT_OPEN_DEADLINE_MS,
  ProjectOperationAbortedError,
  ProjectOperationTimeoutError,
  awaitProjectStep,
} from '../src/project-operation-deadline.ts'

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('project operation startup step', () => {
  it('returns the step result before the deadline and clears its timer', async () => {
    vi.useFakeTimers()
    const controller = new AbortController()
    const result = await awaitProjectStep({ signal: controller.signal, deadlineAt: Date.now() + 1000 }, Promise.resolve('ready'))
    expect(result).toBe('ready')
    expect(vi.getTimerCount()).toBe(0)
  })

  it('rejects with the timeout error when the step exceeds the deadline', async () => {
    vi.useFakeTimers()
    const controller = new AbortController()
    const pending = awaitProjectStep({ signal: controller.signal, deadlineAt: Date.now() + 50 }, new Promise(() => {}))
    const rejected = expect(pending).rejects.toBeInstanceOf(ProjectOperationTimeoutError)
    await vi.advanceTimersByTimeAsync(50)
    await rejected
    expect(vi.getTimerCount()).toBe(0)
  })

  it('rejects with the abort error as soon as the operation is cancelled', async () => {
    vi.useFakeTimers()
    const controller = new AbortController()
    const pending = awaitProjectStep(
      { signal: controller.signal, deadlineAt: Date.now() + PROJECT_OPEN_DEADLINE_MS }, new Promise(() => {}),
    )
    const rejected = expect(pending).rejects.toBeInstanceOf(ProjectOperationAbortedError)
    controller.abort()
    await rejected
    expect(vi.getTimerCount()).toBe(0)
  })

  it('observes a late step rejection after timeout without an unhandled rejection', async () => {
    vi.useFakeTimers()
    const controller = new AbortController()
    const step = Promise.withResolvers<undefined>()
    const pending = awaitProjectStep({ signal: controller.signal, deadlineAt: Date.now() + 10 }, step.promise)
    const rejected = expect(pending).rejects.toBeInstanceOf(ProjectOperationTimeoutError)
    await vi.advanceTimersByTimeAsync(10)
    await rejected
    step.reject(new Error('late child failure'))
    await Promise.resolve()
  })

  it('rejects immediately when the signal is already aborted', async () => {
    const controller = new AbortController()
    controller.abort()
    await expect(awaitProjectStep({ signal: controller.signal, deadlineAt: Date.now() + 1000 }, Promise.resolve(1)))
      .rejects.toBeInstanceOf(ProjectOperationAbortedError)
  })
})
