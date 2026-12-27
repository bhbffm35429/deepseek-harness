import type { MenuItemConstructorOptions } from 'electron'
import { afterEach, expect, it, vi } from 'vitest'
import { resolveDesktopLocale } from '../src/locale.ts'
import { DesktopTray } from '../src/tray.ts'

const native = await vi.hoisted(async () => {
  const { EventEmitter } = await import('node:events')
  const trays: FakeTray[] = []
  class FakeTray extends EventEmitter {
    readonly setToolTip = vi.fn()
    readonly setContextMenu = vi.fn()
    readonly destroy = vi.fn()
    constructor(readonly image: unknown) { super(); trays.push(this) }
  }
  const menus: MenuItemConstructorOptions[][] = []
  return {
    trays, FakeTray, menus,
    createFromPath: vi.fn((path: string) => ({ path })),
    buildFromTemplate: vi.fn((template: MenuItemConstructorOptions[]) => { menus.push(template); return { template } }),
  }
})
vi.mock('electron', () => ({
  Tray: native.FakeTray,
  nativeImage: { createFromPath: native.createFromPath },
  Menu: { buildFromTemplate: native.buildFromTemplate },
}))

afterEach(() => { native.trays.length = 0; native.menus.length = 0; vi.clearAllMocks() })

function setup(locale = 'en') {
  let current = resolveDesktopLocale(locale)
  const open = vi.fn()
  const quit = vi.fn()
  const hotReload = vi.fn()
  const quitAndRestart = vi.fn()
  let canHotReload = true
  const tray = new DesktopTray({
    iconPath: 'C:/app/resources/tray.ico', locale: () => current, open, quit,
    hotReload, canHotReload: () => canHotReload, quitAndRestart,
  })
  return {
    tray, open, quit, hotReload, quitAndRestart, native: native.trays[0]!,
    setLocale: (next: string) => { current = resolveDesktopLocale(next) },
    setHotReloadEnabled: (next: boolean) => { canHotReload = next },
  }
}

function labels(menu: MenuItemConstructorOptions[]): (string | undefined)[] {
  return menu.map(item => item.type === 'separator' ? 'separator' : item.label)
}

it('shows the application icon with its name as the tooltip and the operation menu', () => {
  const f = setup()
  expect(native.createFromPath).toHaveBeenCalledWith('C:/app/resources/tray.ico')
  expect(f.native.image).toEqual({ path: 'C:/app/resources/tray.ico' })
  expect(f.native.setToolTip).toHaveBeenCalledWith('DSHs Desktop')
  expect(labels(native.menus[0]!)).toEqual([
    'Open DSHs Desktop', 'separator', 'Hot Reload', 'Quit and Restart', 'separator', 'Quit DSHs Desktop',
  ])
  expect(f.native.setContextMenu).toHaveBeenCalledWith({ template: native.menus[0] })
})

it('opens the window on a single click and routes menu entries to their actions', () => {
  const f = setup()
  f.native.emit('click')
  expect(f.open).toHaveBeenCalledOnce()
  const menu = native.menus[0]!
  ;(menu[0] as { click: () => void }).click()
  ;(menu[2] as { click: () => void }).click()
  ;(menu[3] as { click: () => void }).click()
  ;(menu[5] as { click: () => void }).click()
  expect(f.open).toHaveBeenCalledTimes(2)
  expect(f.hotReload).toHaveBeenCalledOnce()
  expect(f.quitAndRestart).toHaveBeenCalledOnce()
  expect(f.quit).toHaveBeenCalledOnce()
})

it('disables Hot Reload unless a ready Host exists', () => {
  const f = setup()
  f.setHotReloadEnabled(false)
  f.tray.relabel()
  expect(native.menus[1]![2]).toMatchObject({ label: 'Hot Reload', enabled: false })
  f.setHotReloadEnabled(true)
  f.tray.relabel()
  expect(native.menus[2]![2]).toMatchObject({ label: 'Hot Reload', enabled: true })
})

it('relabels the menu in the current locale and ignores relabel after disposal', () => {
  const f = setup()
  f.setLocale('zh')
  f.tray.relabel()
  expect(labels(native.menus[1]!)).toEqual([
    '打开 DSHs Desktop', 'separator', '热重载', '退出并重启', 'separator', '退出 DSHs Desktop',
  ])
  f.tray.dispose()
  f.tray.dispose()
  expect(f.native.destroy).toHaveBeenCalledOnce()
  f.tray.relabel()
  expect(native.menus).toHaveLength(2)
})
