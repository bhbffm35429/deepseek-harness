import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { DesktopProfileSelection } from '../src/desktop-profile-selection.ts'
import {
  PROJECT_HOST_HOME_ENV,
  PROJECT_HOST_NAME_ENV,
  PROJECT_HOST_ROOT_ENV,
  type ProjectHostContext,
} from '../src/project-host-context.ts'
import { resolveProjectLayout } from '../src/project-layout.ts'
import { desktopPathsForProfile, resolveDesktopPaths } from '../src/paths.ts'
import { defaultProjectProfileName, projectProfileDirectory } from '../src/project-profiles.ts'

function projectContext(): ProjectHostContext {
  const layout = resolveProjectLayout(join(tmpdir(), 'dshs-profile-selection', 'project', 'dshs.project.json'))
  const profileName = defaultProjectProfileName('Selection Project')
  return {
    manifest: {
      formatVersion: 1,
      id: '00000000-0000-4000-8000-000000000001',
      name: 'Selection Project',
      createdAt: 0,
      updatedAt: 0,
    },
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
      [PROJECT_HOST_NAME_ENV]: 'Selection Project',
    },
  }
}

it('selects a project profile for startup and recovery, then returns to the global profile', () => {
  const globalPaths = resolveDesktopPaths(join(tmpdir(), 'dshs-profile-selection', 'global'))
  const selection = new DesktopProfileSelection(globalPaths)
  expect(selection.project).toBeUndefined()
  expect(selection.paths).toBe(globalPaths)

  const context = projectContext()
  selection.selectProject(context)
  expect(selection.project).toBe(context)
  expect(selection.paths).toEqual({
    profile: context.profileDir,
    lock: join(context.profileDir, 'lock'),
  })
  expect(selection.paths).not.toBe(globalPaths)
  expect(globalPaths.profile).toBe(join(tmpdir(), 'dshs-profile-selection', 'global', 'profiles', 'desktop'))

  selection.selectGlobal()
  expect(selection.project).toBeUndefined()
  expect(selection.paths).toBe(globalPaths)
})

it('derives recovery lock paths for an explicitly located profile', () => {
  const profileDir = join(tmpdir(), 'dshs-profile-selection', 'project', '.dsh', 'profiles', 'Selection Project_desktop')
  expect(desktopPathsForProfile(profileDir)).toEqual({ profile: profileDir, lock: join(profileDir, 'lock') })
})
