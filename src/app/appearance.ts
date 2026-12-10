import { settingsWorkspace } from "./dom"

type Control = HTMLInputElement | HTMLSelectElement
const workspace = settingsWorkspace
const input = (id: string) => workspace.querySelector<Control>(`#${id}`)!
const root = document.documentElement

export function readAppearance() {
  const density = input('interface-density')
  const overviewLayout = input('overview-layout') as HTMLSelectElement
  const accent = input('interface-accent')
  const soften = input('dark-canvas-soften') as HTMLInputElement
  const lockCanvas = input('default-canvas-locked') as HTMLInputElement
  const safe = input('safe-area-guides') as HTMLInputElement
  const guides = input('settings-layout-guides') as HTMLInputElement
  const sectionScrollbar = input('source-section-scrollbar') as HTMLInputElement
  const groupedInspector = input('inspector-grouped-display') as HTMLInputElement
  const reduceMotion = input('reduce-interface-motion') as HTMLInputElement
  reduceMotion.checked = localStorage.getItem(reduceMotion.id) === 'true'
  const preferences = [density, overviewLayout, accent, soften, lockCanvas, safe, guides, sectionScrollbar, reduceMotion, groupedInspector]
  overviewLayout.value = localStorage.getItem(overviewLayout.id) ?? 'default'
  if (overviewLayout.selectedIndex === -1) overviewLayout.value = 'default'
  const defaultAccent = '#3a6df0'
  density.value = localStorage.getItem(density.id) === 'compact' ? 'compact' : 'standard'
  const savedAccent = localStorage.getItem(accent.id)
  accent.value = savedAccent && /^#[0-9a-f]{6}$/i.test(savedAccent) ? savedAccent : defaultAccent
  sectionScrollbar.checked = localStorage.getItem(sectionScrollbar.id) !== 'false'
  groupedInspector.checked = localStorage.getItem(groupedInspector.id) !== 'false'
  soften.checked = localStorage.getItem(soften.id) !== 'false'
  lockCanvas.checked = localStorage.getItem(lockCanvas.id) !== 'false'
  safe.checked = localStorage.getItem(safe.id) === 'true'
  guides.checked = localStorage.getItem(guides.id) === 'true'
  const apply = () => {
    root.dataset.reducedMotion = String(reduceMotion.checked)
    root.dataset.sourceSectionScrollbar = String(sectionScrollbar.checked)
    root.toggleAttribute('data-inspector-grouped-display', groupedInspector.checked)
    root.dataset.interfaceDensity = density.value
    root.dataset.overviewLayout = overviewLayout.value
    // 默认强调色交还给主题，深色模式才能用它自己的提亮蓝
    if (accent.value.toLowerCase() === defaultAccent) for (const name of ['--accent', '--accent-soft']) root.style.removeProperty(name)
    else {
      root.style.setProperty('--accent', accent.value)
      root.style.setProperty('--accent-soft', `color-mix(in srgb, ${accent.value} 14%, var(--panel))`)
    }
    root.dataset.darkCanvasSoften = String(soften.checked)
    root.dataset.safeAreaGuides = String(safe.checked)
    workspace.querySelector('output#interface-accent-value')!.textContent = accent.value.toUpperCase()
  }
  apply()
  return { apply, preferences, accent, guides }
}
