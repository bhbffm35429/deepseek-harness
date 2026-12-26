/** Local project welcome page. Every project and file operation is a main-process IPC call. */
(() => {
  'use strict'

  const api = window.dshProjectWelcome
  if (api === undefined) return

  const byId = (id) => document.getElementById(id)
  const textNodes = [...document.querySelectorAll('[data-i18n]')]
  const recentProblemKeys = {
    read: 'projectWelcomeRecentProblemRead',
    'invalid-json': 'projectWelcomeRecentProblemFormat',
    'invalid-document': 'projectWelcomeRecentProblemFormat',
    'unsupported-version': 'projectWelcomeRecentProblemVersion',
    write: 'projectWelcomeRecentProblemWrite',
  }

  let messages
  let locale = 'en'
  let loaded = false
  let view

  function setNotice(problem) {
    const key = problem === undefined ? undefined : recentProblemKeys[problem]
    byId('notice').textContent = key === undefined ? '' : messages[key]
  }

  function applyMessages() {
    document.documentElement.lang = locale
    for (const node of textNodes) {
      node.textContent = messages[node.dataset.i18n] ?? ''
    }
    const search = byId('search')
    search.setAttribute('placeholder', messages.projectWelcomeSearchPlaceholder)
    search.setAttribute('aria-label', messages.projectWelcomeSearchLabel)
    byId('quickActions').setAttribute('aria-label', messages.projectWelcomeActions)
  }

  function relativeTime(openedAt) {
    const relative = new Intl.RelativeTimeFormat(locale, { numeric: 'auto' })
    const seconds = Math.round((openedAt - Date.now()) / 1000)
    if (Math.abs(seconds) < 45) return relative.format(0, 'second')
    const minutes = Math.round(seconds / 60)
    if (Math.abs(minutes) < 60) return relative.format(minutes, 'minute')
    const hours = Math.round(seconds / 3600)
    if (Math.abs(hours) < 24) return relative.format(hours, 'hour')
    const days = Math.round(seconds / 86400)
    if (Math.abs(days) < 7) return relative.format(days, 'day')
    return new Intl.DateTimeFormat(locale, { dateStyle: 'medium' }).format(new Date(openedAt))
  }

  function filterRecents() {
    if (view === undefined || view.phase !== 'launcher') return
    const search = byId('search')
    const query = search.value.trim().toLocaleLowerCase(locale)
    let visible = 0
    for (const item of byId('recentList').querySelectorAll('.recent-item')) {
      const name = item.querySelector('.proj-name').textContent
      const path = item.querySelector('.proj-path').textContent
      const hit = query === '' || `${name} ${path}`.toLocaleLowerCase(locale).includes(query)
      item.closest('li').hidden = !hit
      if (hit) visible += 1
    }
    document.body.classList.toggle('no-hits', visible === 0)
    byId('recentEmpty').textContent = query === '' ? messages.projectWelcomeEmpty : messages.projectWelcomeNoMatches
  }

  function renderRecents(recents) {
    const list = byId('recentList')
    const template = byId('recentItemTemplate')
    list.replaceChildren()
    for (const recent of recents) {
      const fragment = template.content.cloneNode(true)
      const button = fragment.querySelector('button')
      fragment.querySelector('.proj-name').textContent = recent.name
      fragment.querySelector('.proj-path').textContent = recent.manifestPath
      fragment.querySelector('.proj-time').textContent = relativeTime(recent.lastOpenedAt)
      button.setAttribute('aria-label', `${recent.name} — ${recent.manifestPath}`)
      button.addEventListener('click', () => {
        void api.openRecent(recent.manifestPath).catch(showInvokeFailure)
      })
      list.append(fragment)
    }
  }

  function render(next) {
    view = next
    if (!loaded) return
    if (next.phase === 'launcher') {
      renderRecents(next.recents)
      document.body.dataset.state = next.recents.length === 0 ? 'empty' : 'default'
      setNotice(next.recentsProblem)
      filterRecents()
      return
    }
    if (next.phase === 'loading') {
      document.body.dataset.state = 'loading'
      byId('loadingTitle').textContent = messages.projectWelcomeLoadingTitle
      byId('loadingDescription').textContent = messages.projectWelcomeLoadingDescription
      const path = byId('loadingPath')
      path.hidden = next.manifestPath === undefined
      path.textContent = next.manifestPath ?? ''
      return
    }
    document.body.dataset.state = 'error'
    byId('errorTitle').textContent = next.heading ?? messages.projectWelcomeErrorTitle
    byId('errorDescription').textContent = next.description ?? messages.projectWelcomeErrorDescription
    const parts = [next.error.message]
    if (next.error.path !== undefined) parts.push(next.error.path)
    if (next.error.detail !== undefined) parts.push(next.error.detail)
    byId('errorDetail').textContent = parts.join('\n')
    byId('errorRetry').hidden = next.canRetry !== true
  }

  function showInvokeFailure(error) {
    const detail = error instanceof Error ? error.message : String(error)
    const operation = view !== undefined && view.phase === 'loading' ? view.operation : 'open'
    render({
      phase: 'error',
      operation,
      error: { code: 'ipc-failed', message: messages.projectWelcomeErrorUnknown, detail },
      canRetry: false,
    })
  }

  function bind() {
    const invoke = (run) => () => { void run().catch(showInvokeFailure) }
    byId('openBtn').addEventListener('click', invoke(() => api.chooseProjectFile()))
    byId('newBtn').addEventListener('click', invoke(() => api.createProject()))
    byId('settingsBtn').addEventListener('click', invoke(() => api.openGlobalSettings()))
    byId('defaultHomeBtn').addEventListener('click', invoke(() => api.useDefaultDesktop()))
    byId('loadingBack').addEventListener('click', invoke(() => api.back()))
    byId('errorBack').addEventListener('click', invoke(() => api.back()))
    byId('errorRetry').addEventListener('click', invoke(() => api.retry()))
    byId('search').addEventListener('input', filterRecents)
    document.addEventListener('keydown', (event) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'f' && view?.phase === 'launcher') {
        event.preventDefault()
        const search = byId('search')
        search.focus()
        search.select()
      }
    })
  }

  async function start() {
    let latest
    api.onState((next) => {
      latest = next
      if (loaded) render(next)
    })
    const boot = await api.bootstrap()
    messages = boot.messages
    locale = boot.locale
    applyMessages()
    loaded = true
    bind()
    render(latest ?? boot.view)
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => { void start().catch(console.error) }, { once: true })
  else void start().catch(console.error)
})()
