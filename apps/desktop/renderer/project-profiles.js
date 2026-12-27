/** Local project profile manager. Every profile operation is a main-process IPC call. */
(() => {
  'use strict'

  const api = window.dshProjectProfiles
  if (api === undefined) return
  const byId = (id) => document.getElementById(id)
  let messages
  let view
  let busy = false

  function format(key, values) {
    return (messages[key] ?? '').replaceAll(/\{([^{}]+)\}/g, (placeholder, name) => values[name] ?? placeholder)
  }

  function setStatus(message, isError = false) {
    const status = byId('status')
    status.textContent = message
    status.classList.toggle('error', isError)
  }

  function applyMessages() {
    byId('heading').textContent = messages.projectProfileWindowTitle
    byId('description').textContent = messages.projectProfileDescription
    byId('profileName').placeholder = messages.projectProfileNewPlaceholder
    byId('createButton').textContent = messages.projectProfileCreateAction
    byId('closeButton').textContent = messages.projectProfileCloseAction
  }

  function setBusy(next) {
    busy = next
    for (const button of document.querySelectorAll('button')) button.disabled = next
    byId('profileName').disabled = next
    if (!next) {
      for (const row of byId('profiles').querySelectorAll('.profile')) {
        const current = row.dataset.current === 'true'
        row.querySelector('.switch-button').disabled = current
        row.querySelector('.delete-button').disabled = current
      }
    }
  }

  function render(next) {
    view = next
    byId('projectName').textContent = next.projectName
    const list = byId('profiles')
    const template = byId('profileTemplate')
    list.replaceChildren()
    for (const entry of next.profiles) {
      const fragment = template.content.cloneNode(true)
      const row = fragment.querySelector('.profile')
      row.dataset.current = String(entry.current)
      fragment.querySelector('.profile-name').textContent = entry.name
      const badge = fragment.querySelector('.current-badge')
      badge.textContent = messages.projectProfileCurrent
      badge.hidden = !entry.current
      const switchButton = fragment.querySelector('.switch-button')
      switchButton.textContent = messages.projectProfileSwitchAction
      switchButton.disabled = entry.current || busy
      switchButton.addEventListener('click', () => { void run(async () => {
        await api.activate(entry.name)
        await api.close().catch(() => undefined)
      }) })
      const deleteButton = fragment.querySelector('.delete-button')
      deleteButton.textContent = messages.projectProfileDeleteAction
      deleteButton.disabled = entry.current || busy
      deleteButton.addEventListener('click', () => { void remove(entry.name) })
      list.append(fragment)
    }
  }

  async function run(operation) {
    if (busy) return
    setBusy(true)
    setStatus('')
    try {
      await operation()
    } catch (error) {
      setStatus(format('projectProfileActionFailed', { message: error instanceof Error ? error.message : String(error) }), true)
      setBusy(false)
    }
  }

  async function create() {
    if (busy) return
    const input = byId('profileName')
    const name = input.value.trim()
    if (name === '') {
      setStatus(messages.projectProfileNameInvalid, true)
      input.focus()
      return
    }
    setBusy(true)
    setStatus('')
    try {
      const next = await api.create(name)
      input.value = ''
      render(next)
      setStatus(format('projectProfileCreateSuccess', { name }))
    } catch (error) {
      setStatus(format('projectProfileActionFailed', { message: error instanceof Error ? error.message : String(error) }), true)
    } finally {
      setBusy(false)
    }
  }

  async function remove(name) {
    if (busy) return
    setBusy(true)
    setStatus('')
    try {
      const before = view.profiles.length
      const next = await api.remove(name)
      render(next)
      if (next.profiles.length < before) setStatus(format('projectProfileDeleteSuccess', { name }))
    } catch (error) {
      setStatus(format('projectProfileActionFailed', { message: error instanceof Error ? error.message : String(error) }), true)
    } finally {
      setBusy(false)
    }
  }

  function bind() {
    byId('createForm').addEventListener('submit', (event) => { event.preventDefault(); void create() })
    byId('closeButton').addEventListener('click', () => { void api.close().catch(() => undefined) })
  }

  async function start() {
    try {
      const boot = await api.bootstrap()
      messages = boot.messages
      document.documentElement.lang = boot.locale
      document.title = messages.projectProfileWindowTitle
      applyMessages()
      bind()
      render(boot.view)
      setBusy(false)
    } catch (error) {
      const status = byId('status')
      status.textContent = error instanceof Error ? error.message : String(error)
      status.classList.add('error')
    }
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => { void start() }, { once: true })
  else void start()
})()
