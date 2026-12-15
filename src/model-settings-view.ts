import { initDisclosureReveal, playEnter } from "./motion"

export function wireModelViews(section: HTMLElement, icon: (name: string) => HTMLElement) {
  const buttons = section.querySelectorAll<HTMLButtonElement>(".model-toolbar button[aria-controls]")
  const views = Array.from(buttons, button => ({
    button,
    group: section.querySelector<HTMLElement>(`#${button.getAttribute("aria-controls")}`)!,
  }))
  const advanced = section.querySelector<HTMLDetailsElement>("#model-advanced")!
  initDisclosureReveal(section)

  function bindSecret(id: string) {
    const input = section.querySelector<HTMLInputElement>(`#${id}`)!
    const toggle = section.querySelector<HTMLButtonElement>(`#toggle-${id}`)!
    function reveal(visible: boolean): void {
      input.type = visible ? "text" : "password"
      toggle.title = visible ? "隐藏 API 密钥" : "显示 API 密钥"
      toggle.setAttribute("aria-label", toggle.title)
      toggle.setAttribute("aria-pressed", String(visible))
      toggle.replaceChildren(icon(visible ? "eye-off" : "eye"))
    }
    toggle.addEventListener("click", () => reveal(input.type === "password"))
    return () => reveal(false)
  }

  const maskChat = bindSecret("model-api-key")
  const maskImage = bindSecret("image-model-api-key")
  function show(id: string): void {
    for (const { button, group } of views) {
      const selected = group.id === id
      if (selected === (button.getAttribute("aria-pressed") === "true")) continue
      button.setAttribute("aria-pressed", String(selected))
      group.hidden = !selected
      if (selected) playEnter(group)
      else if (group.id === "model-chat") maskChat()
      else maskImage()
    }
  }
  for (const { button, group } of views) button.addEventListener("click", () => show(group.id))
  return { advanced, maskChat, maskImage, show }
}
