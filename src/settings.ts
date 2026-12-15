import { readAppearance } from "./app/appearance"
import './settings.css'
import { bindListboxKeys, element, iconButton } from './dom-element'
import { createSettingsDraft } from './settings-draft'

type Control = HTMLInputElement | HTMLSelectElement

/** Live preferences reuse the editor's existing change handlers; cancel replays the opening values. */
export function initializeSettings(workspace: HTMLElement, setGuides: (enabled: boolean) => void, modelEditing: { begin(): void; cancel(): void; changedPages(): Set<string>; save(): Promise<void> }, onSaved: () => void) {
  const input = (id: string) => workspace.querySelector<Control>(`#${id}`)!
  const read = (control: Control) => control instanceof HTMLInputElement && control.type === 'checkbox' ? String(control.checked) : control.value
  const write = (control: Control, value: string) => {
    if (control instanceof HTMLInputElement && control.type === 'checkbox') control.checked = value === 'true'
    else control.value = value
  }
  const { apply, preferences, accent, guides } = readAppearance()
  for (const control of preferences) control.addEventListener('change', () => {
    localStorage.setItem(control.id, read(control))
    apply()
    if (control === guides) setGuides(guides.checked)
  })
  accent.addEventListener('input', apply)
  setGuides(guides.checked)
  const theme = workspace.querySelector<HTMLSelectElement>('#interface-theme')!
  for (const list of workspace.querySelectorAll<HTMLElement>('.settings-preview-list')) {
    const select = list.parentElement!.querySelector('select')!
    const directory = select === theme ? 'theme-previews' : 'overview-previews'
    for (const option of select.options) {
      const card = element('button', 'ui-project-card')
      card.type = 'button'
      card.dataset.variant = 'preview'
      card.dataset.settingChoice = select.id
      card.dataset.value = option.value
      card.setAttribute('role', 'option')
      const image = element('img')
      image.alt = ''
      image.loading = 'lazy'
      image.src = `${import.meta.env.BASE_URL}${directory}/${option.value}.webp`
      image.draggable = false
      card.append(image, option.text)
      list.append(card)
    }
    bindListboxKeys(list, option => {
      option.click()
      option.focus()
    })
    const actions = element('div', 'settings-preview-actions')
    actions.hidden = true
    const move = (direction: number) => {
      const cards = list.querySelectorAll<HTMLElement>('[role="option"]')
      if (cards.length < 2) return
      const step = cards[1].offsetLeft - cards[0].offsetLeft
      list.scrollLeft += direction * step * Math.max(1, Math.floor(list.clientWidth / step))
    }
    const previous = iconButton('chevron-left', '向左浏览', () => move(-1))
    const next = iconButton('chevron-right', '向右浏览', () => move(1))
    actions.append(previous, next)
    list.before(actions)
    const updateActions = () => {
      actions.hidden = list.scrollWidth <= list.clientWidth
      previous.disabled = list.scrollLeft <= 1
      next.disabled = list.scrollLeft + list.clientWidth >= list.scrollWidth - 1
    }
    list.addEventListener('scroll', updateActions)
    new ResizeObserver(() => {
      const card = list.querySelector<HTMLElement>('[aria-selected="true"]')
      if (!card || !list.clientWidth) return
      const inset = (list.firstElementChild as HTMLElement).offsetLeft
      list.scrollLeft = Math.min(card.offsetLeft - inset, Math.max(list.scrollLeft,
        card.offsetLeft + card.offsetWidth + inset - list.clientWidth))
      updateActions()
    }).observe(list)
  }
  const sync = () => {
    for (const button of workspace.querySelectorAll<HTMLButtonElement>('[data-setting-choice]')) {
      const control = input(button.dataset.settingChoice!)
      const mode = button.dataset.settingChoice === 'app-theme' && control.disabled
        ? theme.selectedOptions[0]?.dataset.colorScheme
        : control.value
      const selected = mode === button.dataset.value
      if (button.getAttribute('role') === 'option') {
        button.setAttribute('aria-selected', String(selected))
        button.tabIndex = selected ? 0 : -1
      } else button.setAttribute('aria-pressed', String(selected))
    }
  }
  for (const button of workspace.querySelectorAll<HTMLButtonElement>('[data-setting-choice]')) button.addEventListener('click', () => {
    const control = input(button.dataset.settingChoice!)
    control.value = button.dataset.value!
    control.dispatchEvent(new Event('change', { bubbles: true }))
  })
  // Directory actions retain their explicit, immediate semantics; the model and MCP pages keep their own drafts.
  const controls = [...workspace.querySelectorAll<Control>('input[id], select[id]')].filter(control => !/^(source-directory|model-|image-model-|mcp-)/.test(control.id))
  const tabs = workspace.querySelectorAll<HTMLButtonElement>('[data-settings-page]')
  const controlPages = new Map(controls.map(control => [control, control.closest<HTMLElement>('[data-settings-panel]')!.dataset.settingsPanel!]))
  const storageKeys = [...controls.map(control => control.id), 'window-glass-opacity', 'window-acrylic-opacity']
  let values = new Map<Control, string>()
  const draft = createSettingsDraft(localStorage, storageKeys)
  let reverting = false
  let saving = false
  const state = workspace.querySelector<HTMLElement>('#settings-save-state')!
  const changedPages = () => {
    const pages = modelEditing.changedPages()
    for (const [control, initial] of values) {
      if (read(control) !== initial) pages.add(controlPages.get(control)!)
    }
    return pages
  }
  const dirty = () => changedPages().size > 0
  const status = () => {
    const pages = changedPages()
    for (const tab of tabs) {
      const changed = pages.has(tab.dataset.settingsPage!)
      tab.toggleAttribute('data-dirty', changed)
      if (changed) tab.setAttribute('aria-description', '有未保存的更改')
      else tab.removeAttribute('aria-description')
    }
    state.dataset.dirty = String(pages.size > 0)
    workspace.querySelector('#settings-dirty-label')!.textContent = pages.size ? '有未保存的更改' : '所有更改已保存'
    const last = pages.size ? null : localStorage.getItem('settings-saved-at')
    workspace.querySelector('#settings-saved-at')!.textContent = last ? `上次保存 ${new Date(last).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}` : ''
    sync()
  }
  const begin = () => {
    values = new Map(controls.map(control => [control, read(control)]))
    draft.begin()
    modelEditing.begin()
    status()
  }
  const exit = () => {
    workspace.hidden = true
    workspace.dispatchEvent(new Event("settings-exit"))
  }
  const cancel = () => {
    if (saving || workspace.hidden) return
    reverting = true
    for (const [control, value] of values) {
      if (read(control) === value) continue
      write(control, value)
      control.dispatchEvent(new Event('input', { bubbles: true }))
      control.dispatchEvent(new Event('change', { bubbles: true }))
    }
    draft.cancel()
    modelEditing.cancel()
    reverting = false
    apply()
    sync()
    exit()
  }
  workspace.querySelector('#settings-cancel')!.addEventListener('click', cancel)
  const capture = (event: Event) => {
    const control = event.target
    if (workspace.hidden || saving || reverting || event.type === 'focusout' && control !== input('source-font-size')) return
    if (control instanceof HTMLInputElement || control instanceof HTMLSelectElement) {
      if (event.type === 'input' && control.id === 'window-material-opacity' || event.type === 'change' && control.id !== 'window-material-opacity' || event.type === 'focusout' && control.id === 'source-font-size') {
        draft.capture(control.id === 'window-material-opacity' ? ['window-glass-opacity', 'window-acrylic-opacity'] : [control.id])
      }
    }
    status()
  }
  workspace.addEventListener('input', capture)
  workspace.addEventListener('change', capture)
  workspace.addEventListener('focusout', capture)
  workspace.querySelector('form')!.addEventListener('submit', event => { event.preventDefault(); workspace.querySelector<HTMLButtonElement>('#settings-save')!.click() })
  workspace.querySelector('#settings-save')!.addEventListener('click', () => void (async () => {
    if (saving || workspace.hidden) return
    const invalid = workspace.querySelector<HTMLInputElement>('input:invalid, select:invalid')
    if (invalid) {
      invalid.reportValidity()
      return
    }
    saving = true
    const button = workspace.querySelector<HTMLButtonElement>('#settings-save')!
    button.disabled = true
    try {
      if (modelEditing.changedPages().size) await modelEditing.save()
      draft.commit()
      // Flush inputs such as a color picker or number field before committing.
      for (const control of controls) if (read(control) !== values.get(control)) control.dispatchEvent(new Event('change', { bubbles: true }))
      onSaved()
      localStorage.setItem('settings-saved-at', new Date().toISOString())
      begin()
      exit()
    } catch (error) {
      workspace.querySelector('#settings-dirty-label')!.textContent = `保存失败：${error instanceof Error ? error.message : String(error)}`
    } finally {
      saving = false
      button.disabled = false
    }
  })())
  sync()
  return { begin, cancel, dirty, isSaving: () => saving }
}
