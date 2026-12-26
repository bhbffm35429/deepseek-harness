import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { readDesktopThemePreference } from '../src/project-welcome-theme.ts'

const roots: string[] = []

function fixture(): { profile: string; home: string } {
  const root = mkdtempSync(join(tmpdir(), 'dshs-theme-'))
  roots.push(root)
  const profile = join(root, 'profile')
  const home = join(root, 'home')
  mkdirSync(profile, { recursive: true })
  mkdirSync(home, { recursive: true })
  return { profile, home }
}

function writePatch(directory: string, yaml: string): void {
  writeFileSync(join(directory, 'cordis.patch.yml'), yaml)
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
  vi.restoreAllMocks()
})

describe('project welcome theme preference', () => {
  it('defaults to system without any official settings document', () => {
    const { profile, home } = fixture()
    expect(readDesktopThemePreference(profile, home)).toBe('system')
  })

  it('reads the persisted ui-theme preference from the profile patch', () => {
    const { profile, home } = fixture()
    writePatch(profile, '- id: ui-theme\n  config:\n    preference: dark\n    fontSize: 15\n')
    expect(readDesktopThemePreference(profile, home)).toBe('dark')
  })

  it('lets the home patch override the profile patch like the Host settings document does', () => {
    const { profile, home } = fixture()
    writePatch(profile, '- id: ui-theme\n  config:\n    preference: dark\n')
    writePatch(home, '- id: ui-theme\n  config:\n    preference: light\n')
    expect(readDesktopThemePreference(profile, home)).toBe('light')
  })

  it('uses the schema default when a ui-theme override omits the preference field', () => {
    const { profile, home } = fixture()
    writePatch(profile, '- id: ui-theme\n  config:\n    preference: dark\n')
    writePatch(home, '- id: ui-theme\n  config:\n    fontSize: 16\n')
    expect(readDesktopThemePreference(profile, home)).toBe('system')
  })

  it('reads an inserted ui-theme entry and ignores unrelated settings rows', () => {
    const { profile, home } = fixture()
    writePatch(profile, [
      '- id: locale',
      '  config:',
      '    preference: zh',
      '- insert:',
      '    - id: ui-theme',
      '      config:',
      '        preference: light',
      '',
    ].join('\n'))
    expect(readDesktopThemePreference(profile, home)).toBe('light')
  })

  it('falls back to system and warns for an invalid preference or an unreadable patch', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { profile, home } = fixture()
    writePatch(profile, '- id: ui-theme\n  config:\n    preference: neon\n')
    expect(readDesktopThemePreference(profile, home)).toBe('system')
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('invalid ui-theme preference'))
    writePatch(profile, '- id: ui-theme\n  config: [not-an-object\n')
    expect(readDesktopThemePreference(profile, home)).toBe('system')
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('ignoring theme settings'), expect.anything())
  })
})
