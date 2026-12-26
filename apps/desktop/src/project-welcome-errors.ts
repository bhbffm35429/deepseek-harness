/** Map typed project failures to localized, actionable project-welcome errors. */

import type { DesktopMessages } from './locale.ts'
import { formatDesktopMessage } from './locale.ts'
import { ProjectHostContextError } from './project-host-context.ts'
import { ProjectManifestError } from './project-manifest.ts'
import { ProjectInitializationError } from './project-initializer.ts'
import { ProjectProfileError } from './project-profile.ts'
import type { ProjectWelcomeError } from './project-welcome-api.ts'

/** Largest raw diagnostic kept for the error details block. */
const DETAIL_LIMIT = 4000

function detailOf(error: unknown): string | undefined {
  let text: string
  if (error instanceof AggregateError) {
    text = [error.message, ...error.errors.map(item => item instanceof Error ? item.message : String(item))].join('\n')
  } else if (error instanceof Error) {
    text = error.message
  } else {
    text = String(error)
  }
  const trimmed = text.trim()
  if (trimmed === '') return undefined
  return trimmed.length <= DETAIL_LIMIT ? trimmed : `${trimmed.slice(0, DETAIL_LIMIT)}…`
}

function optionalDetail(detail: string | undefined): { readonly detail: string } | Record<string, never> {
  return detail === undefined ? {} : { detail }
}

function manifestError(error: ProjectManifestError, messages: DesktopMessages): ProjectWelcomeError {
  const path = error.path
  switch (error.problem.kind) {
    case 'invalid-json':
      return { code: 'manifest-invalid-json', message: messages.projectWelcomeErrorManifestInvalidJson, path, ...optionalDetail(detailOf(error)) }
    case 'not-object':
      return { code: 'manifest-not-object', message: messages.projectWelcomeErrorManifestNotObject, path, ...optionalDetail(detailOf(error)) }
    case 'unsupported-version':
      return {
        code: 'manifest-unsupported-version',
        message: formatDesktopMessage(messages.projectWelcomeErrorManifestUnsupportedVersion, {
          version: String(error.problem.formatVersion),
        }),
        path,
        ...optionalDetail(detailOf(error)),
      }
    case 'missing-field':
      return {
        code: 'manifest-missing-field',
        message: formatDesktopMessage(messages.projectWelcomeErrorManifestMissingField, { field: error.problem.field }),
        path,
        ...optionalDetail(detailOf(error)),
      }
    case 'invalid-field':
      return {
        code: 'manifest-invalid-field',
        message: formatDesktopMessage(messages.projectWelcomeErrorManifestInvalidField, { field: error.problem.field }),
        path,
        ...optionalDetail(detailOf(error)),
      }
    case 'unknown-field':
      return {
        code: 'manifest-unknown-field',
        message: formatDesktopMessage(messages.projectWelcomeErrorManifestUnknownField, { field: error.problem.field }),
        path,
        ...optionalDetail(detailOf(error)),
      }
    case 'read':
      return { code: 'manifest-read-failed', message: messages.projectWelcomeErrorManifestRead, path, ...optionalDetail(detailOf(error)) }
  }
}

/**
 * Describe a project validation, initialization, profile, or Host failure for the welcome page.
 * Messages are localized from stable typed problems; unknown failures keep only their safe message text.
 * @param error - Failure thrown or returned by a project step.
 * @param messages - Selected shell dictionary.
 * @param manifestPath - Manifest path of the attempted project, when known.
 * @returns Localized summary with optional raw detail and path.
 */
export function describeProjectWelcomeError(
  error: unknown,
  messages: DesktopMessages,
  manifestPath?: string,
): ProjectWelcomeError {
  if (error instanceof ProjectHostContextError) {
    switch (error.problem.kind) {
      case 'manifest-missing':
        return { code: 'manifest-missing', message: messages.projectWelcomeErrorManifestMissing, path: error.problem.manifestPath,
          ...optionalDetail(detailOf(error)) }
      case 'manifest-invalid':
        return manifestError(error.problem.error, messages)
      case 'data-root-escape':
        return { code: 'data-root-escape', message: messages.projectWelcomeErrorDataRootEscape, path: error.problem.path,
          ...optionalDetail(detailOf(error)) }
      case 'data-root-not-directory':
        return { code: 'data-root-not-directory', message: messages.projectWelcomeErrorDataRootNotDirectory,
          path: error.problem.path, ...optionalDetail(detailOf(error)) }
      case 'layout-inaccessible':
        return { code: 'data-root-inaccessible', message: messages.projectWelcomeErrorDataRootInaccessible,
          path: error.problem.path, ...optionalDetail(detailOf(error)) }
    }
  }
  if (error instanceof ProjectManifestError) return manifestError(error, messages)
  if (error instanceof ProjectInitializationError) {
    const problem = error.problem
    switch (problem.kind) {
      case 'invalid-name':
        return { code: 'project-invalid-name', message: messages.projectWelcomeErrorProjectName, ...optionalDetail(detailOf(error)) }
      case 'layout-conflict':
        return { code: 'project-layout-conflict',
          message: formatDesktopMessage(messages.projectWelcomeErrorProjectLayoutConflict, { path: problem.path }),
          path: problem.path, ...optionalDetail(detailOf(error)) }
      case 'layout-inaccessible':
        return { code: 'project-layout-inaccessible',
          message: formatDesktopMessage(messages.projectWelcomeErrorProjectLayoutInaccessible, { path: problem.path }),
          path: problem.path, ...optionalDetail(detailOf(error)) }
      case 'root-missing':
      case 'root-not-directory':
      case 'root-inaccessible':
        return { code: 'project-root-unavailable',
          message: formatDesktopMessage(messages.projectWelcomeErrorProjectRootUnavailable, { path: problem.rootDir }),
          path: problem.rootDir, ...optionalDetail(detailOf(error)) }
      case 'write-failed':
        return { code: 'project-write-failed',
          message: formatDesktopMessage(messages.projectWelcomeErrorProjectWriteFailed, { path: problem.manifestPath }),
          path: problem.manifestPath, ...optionalDetail(detailOf(error)) }
    }
  }
  if (error instanceof ProjectProfileError) {
    const path = error.problem.profileDir
    return { code: error.code, message: messages.projectWelcomeErrorProfile, path, ...optionalDetail(detailOf(error)) }
  }
  const detail = detailOf(error)
  return {
    code: 'unexpected',
    message: messages.projectWelcomeErrorUnknown,
    ...(manifestPath === undefined ? {} : { path: manifestPath }),
    ...optionalDetail(detail),
  }
}

/**
 * Build the error shown when a new project targets a folder that already has a manifest.
 * @param messages - Selected shell dictionary.
 * @param manifestPath - Existing manifest path that was not overwritten.
 * @returns Localized non-overwrite error.
 */
export function projectExistsError(messages: DesktopMessages, manifestPath: string): ProjectWelcomeError {
  return { code: 'project-exists', message: messages.projectWelcomeErrorProjectExists, path: manifestPath }
}

/**
 * Build the error shown when a validated project Host fails to start.
 * @param error - Host startup failure.
 * @param messages - Selected shell dictionary.
 * @param manifestPath - Manifest path of the attempted project.
 * @returns Localized Host failure with raw diagnostics.
 */
export function projectHostStartError(
  error: unknown,
  messages: DesktopMessages,
  manifestPath: string,
): ProjectWelcomeError {
  return {
    code: 'project-host-start-failed',
    message: messages.projectWelcomeErrorHostStart,
    path: manifestPath,
    ...optionalDetail(detailOf(error)),
  }
}

/**
 * Build the error shown when a project Host exceeded the project-open startup deadline.
 * @param error - Timeout failure raised by the startup step.
 * @param messages - Selected shell dictionary.
 * @param manifestPath - Manifest path of the attempted project.
 * @returns Localized timeout failure with raw diagnostics.
 */
export function projectHostTimeoutError(
  error: unknown,
  messages: DesktopMessages,
  manifestPath: string,
): ProjectWelcomeError {
  return {
    code: 'project-host-start-timeout',
    message: messages.projectWelcomeErrorHostTimeout,
    path: manifestPath,
    ...optionalDetail(detailOf(error)),
  }
}

/**
 * Build the error shown when the project Host could not be stopped and the project cannot be closed.
 * @param messages - Selected shell dictionary.
 * @param manifestPath - Manifest path of the project whose Host remains.
 * @param detail - Raw stop failure text when available.
 * @returns Localized stop failure that offers retrying the cleanup.
 */
export function projectHostStopError(
  messages: DesktopMessages,
  manifestPath: string | undefined,
  detail?: string,
): ProjectWelcomeError {
  let cleaned: string | undefined
  if (detail !== undefined && detail.trim() !== '') cleaned = detail
  return {
    code: 'project-host-stop-failed',
    message: messages.projectWelcomeErrorHostStop,
    ...(manifestPath === undefined ? {} : { path: manifestPath }),
    ...optionalDetail(cleaned),
  }
}
