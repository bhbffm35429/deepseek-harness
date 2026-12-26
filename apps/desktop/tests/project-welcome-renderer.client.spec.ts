// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { en, zh, type DesktopLocale } from '../src/locale.ts'
import type { ProjectWelcomeApi, ProjectWelcomeView } from '../src/project-welcome-api.ts'

const html = readFileSync(join(import.meta.dirname, '../renderer/project-welcome.html'), 'utf8')
const script = readFileSync(join(import.meta.dirname, '../renderer/project-welcome.js'), 'utf8')
const bodyMatch = /<body[^>]*>([\s\S]*)<\/body>/i.exec(html)
if (bodyMatch?.[1] === undefined) throw new Error('project welcome body missing')
const bodyMarkup: string = bodyMatch[1]

afterEach(() => {
  document.body.innerHTML = ''
  Reflect.deleteProperty(window, 'dshProjectWelcome')
})

function mount(locale: DesktopLocale, view: ProjectWelcomeView) {
  document.body.innerHTML = bodyMarkup
  document.body.dataset.state = 'loading'
  const listeners = new Set<(view: ProjectWelcomeView) => void>()
  const mocks = {
    bootstrap: vi.fn(async () => ({ locale: locale.id, messages: locale.messages, view })),
    onState: vi.fn((listener: (view: ProjectWelcomeView) => void) => {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    }),
    chooseProjectFile: vi.fn(async () => {}),
    openRecent: vi.fn(async () => {}),
    createProject: vi.fn(async () => {}),
    useDefaultDesktop: vi.fn(async () => {}),
    openGlobalSettings: vi.fn(async () => {}),
    back: vi.fn(async () => {}),
    retry: vi.fn(async () => {}),
  }
  const api: ProjectWelcomeApi = mocks
  Object.defineProperty(window, 'dshProjectWelcome', { value: api, configurable: true, writable: true })
  window.eval(script)
  return { mocks, push: (next: ProjectWelcomeView) => { for (const listener of listeners) listener(next) } }
}

function recent(name: string, manifestPath: string, lastOpenedAt: number) {
  return { name, manifestPath, lastOpenedAt }
}

describe('project welcome renderer', () => {
  it('renders localized recents and filters names and paths through the search field', async () => {
    const opened = Date.now() - 5 * 60_000
    const view: ProjectWelcomeView = {
      phase: 'launcher',
      recents: [
        recent('Alpha Project', 'C:\\alpha\\dshs.project.json', opened),
        recent('Beta Project', 'C:\\beta\\dshs.project.json', Date.now() - 3 * 86_400_000),
      ],
    }
    const { mocks } = mount({ id: 'zh-CN', messages: zh }, view)
    await vi.waitFor(() => { expect(document.body.dataset.state).toBe('default') })
    expect(document.querySelector('#search')?.getAttribute('placeholder')).toBe(zh.projectWelcomeSearchPlaceholder)
    expect(document.querySelectorAll('.recent-item')).toHaveLength(2)
    expect([...document.querySelectorAll('.proj-name')].map(node => node.textContent))
      .toEqual(['Alpha Project', 'Beta Project'])
    const search = document.querySelector('#search') as HTMLInputElement
    search.value = 'beta'
    search.dispatchEvent(new Event('input'))
    const items = [...document.querySelectorAll('.recent-item')]
    expect((items[0]!.closest('li') as HTMLElement).hidden).toBe(true)
    expect((items[1]!.closest('li') as HTMLElement).hidden).toBe(false)
    expect(document.body.classList.contains('no-hits')).toBe(false)
    search.value = 'missing'
    search.dispatchEvent(new Event('input'))
    expect(document.body.classList.contains('no-hits')).toBe(true)
    expect(document.querySelector('#recentEmpty')?.textContent).toBe(zh.projectWelcomeNoMatches)
    search.value = ''
    search.dispatchEvent(new Event('input'))
    ;(document.querySelectorAll('.recent-item')[1] as HTMLButtonElement).click()
    expect(mocks.openRecent).toHaveBeenCalledWith('C:\\beta\\dshs.project.json')
  })

  it('shows the empty state and a non-blocking recents problem notice', async () => {
    mount({ id: 'en', messages: en }, { phase: 'launcher', recents: [] })
    await vi.waitFor(() => { expect(document.body.dataset.state).toBe('empty') })
    expect(document.querySelector('#recentEmpty')?.textContent).toBe(en.projectWelcomeEmpty)
    document.body.innerHTML = ''
    const damaged = mount({ id: 'zh-CN', messages: zh }, {
      phase: 'launcher', recents: [recent('Broken List', 'C:\\p\\dshs.project.json', 1)], recentsProblem: 'invalid-json',
    })
    await vi.waitFor(() => { expect(document.body.dataset.state).toBe('default') })
    expect(document.querySelector('#notice')?.textContent).toBe(zh.projectWelcomeRecentProblemFormat)
    expect(damaged.mocks.onState).toHaveBeenCalledOnce()
  })

  it('renders loading and error views from real state transitions', async () => {
    const { mocks, push } = mount({ id: 'en', messages: en }, { phase: 'loading', operation: 'open', manifestPath: 'C:\\p\\dshs.project.json' })
    await vi.waitFor(() => { expect(document.body.dataset.state).toBe('loading') })
    expect(document.querySelector('#loadingTitle')?.textContent).toBe(en.projectWelcomeLoadingTitle)
    expect(document.querySelector('#loadingPath')?.textContent).toBe('C:\\p\\dshs.project.json')
    expect((document.querySelector('#loadingPath') as HTMLElement).hidden).toBe(false)
    push({
      phase: 'error', operation: 'open', manifestPath: 'C:\\p\\dshs.project.json', canRetry: true,
      error: { code: 'manifest-unsupported-version', message: en.projectWelcomeErrorManifestUnsupportedVersion.replace('{version}', '2'),
        path: 'C:\\p\\dshs.project.json', detail: 'project manifest formatVersion 2 is not supported' },
    })
    await vi.waitFor(() => { expect(document.body.dataset.state).toBe('error') })
    expect(document.querySelector('#errorTitle')?.textContent).toBe(en.projectWelcomeErrorTitle)
    const detail = document.querySelector('#errorDetail')?.textContent ?? ''
    expect(detail).toContain('formatVersion 2 is not supported')
    expect(detail).toContain('C:\\p\\dshs.project.json')
    expect((document.querySelector('#errorRetry') as HTMLElement).hidden).toBe(false)
    ;(document.querySelector('#errorRetry') as HTMLButtonElement).click()
    ;(document.querySelector('#errorBack') as HTMLButtonElement).click()
    await vi.waitFor(() => {
      expect(mocks.retry).toHaveBeenCalledOnce()
      expect(mocks.back).toHaveBeenCalledOnce()
    })
  })

  it('wires the quick actions, default DSH_HOME, and loading back to their main-process operations', async () => {
    const { mocks } = mount({ id: 'zh-CN', messages: zh }, { phase: 'launcher', recents: [] })
    await vi.waitFor(() => { expect(document.body.dataset.state).toBe('empty') })
    ;(document.querySelector('#openBtn') as HTMLButtonElement).click()
    ;(document.querySelector('#newBtn') as HTMLButtonElement).click()
    ;(document.querySelector('#settingsBtn') as HTMLButtonElement).click()
    ;(document.querySelector('#defaultHomeBtn') as HTMLButtonElement).click()
    await vi.waitFor(() => {
      expect(mocks.chooseProjectFile).toHaveBeenCalledOnce()
      expect(mocks.createProject).toHaveBeenCalledOnce()
      expect(mocks.openGlobalSettings).toHaveBeenCalledOnce()
      expect(mocks.useDefaultDesktop).toHaveBeenCalledOnce()
    })
    document.body.innerHTML = ''
    const loading = mount({ id: 'en', messages: en }, { phase: 'loading', operation: 'new', manifestPath: 'C:\\new\\dshs.project.json' })
    await vi.waitFor(() => { expect(document.body.dataset.state).toBe('loading') })
    ;(document.querySelector('#loadingBack') as HTMLButtonElement).click()
    await vi.waitFor(() => { expect(loading.mocks.back).toHaveBeenCalledOnce() })
  })

  it('hides retry when the failure is not retryable and keeps the action buttons out of the error view', async () => {
    mount({ id: 'en', messages: en }, {
      phase: 'error', operation: 'new', canRetry: false,
      error: { code: 'project-exists', message: en.projectWelcomeErrorProjectExists },
    })
    await vi.waitFor(() => { expect(document.body.dataset.state).toBe('error') })
    expect((document.querySelector('#errorRetry') as HTMLElement).hidden).toBe(true)
    expect(document.querySelector('#errorDetail')?.textContent).toBe(en.projectWelcomeErrorProjectExists)
    expect((document.querySelector('#errorBack') as HTMLElement).hidden).toBe(false)
  })

  it('uses an action-specific heading and description for a failed close', async () => {
    mount({ id: 'en', messages: en }, {
      phase: 'error', operation: 'open', canRetry: true,
      heading: en.projectWelcomeErrorCloseTitle, description: en.projectWelcomeErrorCloseDescription,
      error: { code: 'project-host-stop-failed', message: en.projectWelcomeErrorHostStop, detail: 'child never exited' },
    })
    await vi.waitFor(() => { expect(document.body.dataset.state).toBe('error') })
    expect(document.querySelector('#errorTitle')?.textContent).toBe(en.projectWelcomeErrorCloseTitle)
    expect(document.querySelector('#errorDescription')?.textContent).toBe(en.projectWelcomeErrorCloseDescription)
    expect(document.querySelector('#errorDetail')?.textContent).toContain('child never exited')
  })
})
