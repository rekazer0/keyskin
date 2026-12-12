import { element, iconButton } from "../dom-element"
import { createIcon } from "../icons"
import { playPageSlide } from "../motion"
import { $, settingsWorkspace } from "./dom"
import { ask } from "./ask"
import { nativeSettings } from "./platform"
import { mobilePortraitQuery } from "./platform"

/** 设置首页复用原控件，预览、保存和取消仍由 settings 的草稿负责。 */
export function wireMobileSettings(): void {
  const overview = element("div", "mobile-settings-overview")
  const placements: { row: HTMLElement; placeholder: Comment; host: HTMLElement }[] = []
  let returnLink: HTMLButtonElement | undefined
  let overviewScroll = 0
  const group = (title: string, icon: string) => {
    const section = element("section", "mobile-settings-group")
    const heading = element("h3")
    heading.append(createIcon(icon), title)
    const rows = element("div", "mobile-settings-rows")
    section.append(heading, rows)
    overview.append(section)
    return rows
  }
  const move = (id: string, host: HTMLElement) => {
    const row = $(id).closest<HTMLElement>(".settings-row")!
    const placeholder = document.createComment("mobile settings row")
    row.before(placeholder)
    placements.push({ row, placeholder, host })
  }
  const link = (host: HTMLElement, label: string, action: () => void, detail = "") => {
    const button = element("button", "ui-list-item")
    button.type = "button"
    const copy = element("span", "ui-list-item-text")
    copy.append(Object.assign(element("strong"), { textContent: label }))
    if (detail) copy.append(Object.assign(element("small"), { textContent: detail }))
    button.append(copy, createIcon("chevron-right"))
    button.addEventListener("click", () => {
      const wasIndex = settingsWorkspace.dataset.mobileSettings === "index"
      const scrollTop = overview.scrollTop
      action()
      if (settingsWorkspace.dataset.mobileSettings === "detail") {
        returnLink = button
        overviewScroll = scrollTop
        if (wasIndex && mobilePortraitQuery.matches) {
          const content = settingsWorkspace.querySelector(".settings-content")
          if (content) playPageSlide(content, 1, { distance: "var(--space-lg)" })
        }
      }
    })
    host.append(button)
    return button
  }
  const summary = (host: HTMLElement, label: string, action: () => void) => {
    const button = element("button", "ui-list-item")
    button.type = "button"
    const copy = element("span", "ui-list-item-text")
    copy.append(Object.assign(element("strong"), { textContent: label }))
    const value = Object.assign(element("small", "mobile-settings-value"), { textContent: "" })
    button.append(copy, value, createIcon("chevron-right"))
    button.addEventListener("click", () => {
      const wasIndex = settingsWorkspace.dataset.mobileSettings === "index"
      const scrollTop = overview.scrollTop
      action()
      if (settingsWorkspace.dataset.mobileSettings === "detail") {
        returnLink = button
        overviewScroll = scrollTop
        if (wasIndex && mobilePortraitQuery.matches) {
          const content = settingsWorkspace.querySelector(".settings-content")
          if (content) playPageSlide(content, 1, { distance: "var(--space-lg)" })
        }
      }
    })
    host.append(button)
    return { button, value }
  }
  const open = (page: string) => settingsWorkspace.querySelector<HTMLButtonElement>(`[data-settings-page="${page}"]`)!.click()
  const appearance = group("外观", "paintbrush")
  const theme = summary(appearance, "界面主题", () => open("appearance"))
  move("#interface-accent", appearance)
  const opacity = summary(appearance, "材质不透明度", () => open("appearance"))
  move("#settings-layout-guides", appearance)
  const editing = group("编辑", "sliders-horizontal")
  const device = summary(editing, "默认设备", () => open("canvas"))
  const densitySummary = summary(editing, "界面密度", () => open("appearance"))
  move("#reduce-interface-motion", editing)
  const appearanceOrder = [theme.button, $("#interface-accent").closest<HTMLElement>(".settings-row")!, opacity.button, $("#settings-layout-guides").closest<HTMLElement>(".settings-row")!]
  const editingOrder = [device.button, densitySummary.button, $("#reduce-interface-motion").closest<HTMLElement>(".settings-row")!]
  const more = group("更多设置", "settings")
  const storage = link(more, "本地存储", () => open("files"), "由浏览器管理")
  const size = storage.querySelector("small")!
  link(more, "更多外观设置", () => open("appearance"))
  link(more, "预览与画布", () => open("canvas"))
  link(more, "源代码", () => open("source"))
  if (!$("#settings-adb-nav").hidden) link(more, "ADB 预览", () => open("adb"))
  if (nativeSettings) link(more, "AI 模型", () => open("model"))
  const about = group("关于", "info")
  link(about, "关于键设", () => open("about"), `版本 ${$("#about-update").dataset.currentVersion} · 文件仅在本机处理`)
  if (nativeSettings) {
    const clear = $("#recent-clear")
    const action = link(more, "清除记录", async () => {
      const result = await ask({ title: "清除最近打开记录？", detail: "只移除记录，不删除皮肤文件。此操作不可撤销。", deletion: true,
        actions: [{ value: "cancel", label: "取消" }, { value: "clear", label: "清除记录", variant: "danger" }],
      })
      if (result === "clear") clear.click()
    })
    const syncClear = () => { action.hidden = clear.hidden }
    new MutationObserver(syncClear).observe(clear, { attributes: true, attributeFilter: ["hidden"] })
    syncClear()
  }
  const disclaimerTitle = $("#about-disclaimer-title")
  link(more, disclaimerTitle.textContent!, () => {
    open("about")
    disclaimerTitle.focus({ preventScroll: true })
    disclaimerTitle.scrollIntoView({ block: "start" })
  })
  $(".settings-layout").prepend(overview)
  const subtitle = Object.assign(element("p", "ui-field-note mobile-settings-subtitle"), { textContent: "键设 KeySkin · 输入法键盘皮肤编辑器" })
  $("#settings-title").after(subtitle)
  const density = $(".mobile-settings-density")
  const actions = $(".settings-footer-actions")
  const footerHome = actions.parentElement!
  const header = $(".settings-header")
  const syncValues = () => {
    theme.value.textContent = ($("#app-theme") as HTMLSelectElement).selectedOptions[0]?.textContent?.trim() ?? ""
    opacity.value.textContent = $("#window-material-opacity-value").textContent?.trim() ?? ""
    device.value.textContent = ($("#default-device") as HTMLSelectElement).selectedOptions[0]?.textContent?.trim() ?? ""
    densitySummary.value.textContent = ($("#interface-density") as HTMLSelectElement).selectedOptions[0]?.textContent?.trim() ?? ""
  }
  for (const id of ["#app-theme", "#window-material-opacity", "#default-device", "#interface-density"]) {
    $(id).addEventListener("change", syncValues)
    $(id).addEventListener("input", syncValues)
  }
  syncValues()
  const sync = () => {
    const mobile = !settingsWorkspace.hidden && mobilePortraitQuery.matches
    const index = mobile && settingsWorkspace.dataset.mobileSettings === "index"
    if (mobile && settingsWorkspace.dataset.mobileSettings === "detail") document.documentElement.dataset.mobileSettingsDetail = "true"
    else delete document.documentElement.dataset.mobileSettingsDetail
    density.hidden = !index
    const actionHost = mobile ? header : footerHome
    if (actions.parentElement !== actionHost) actionHost.append(actions)
    const save = $("#settings-save")
    save.textContent = mobile ? "完成" : "保存"
    for (const { row, placeholder, host } of placements) {
      if (index && row.parentElement !== host) host.append(row)
      else if (!index && row.previousSibling !== placeholder) placeholder.after(row)
    }
    if (index) {
      appearance.append(...appearanceOrder)
      editing.append(...editingOrder)
    }
  }
  new MutationObserver(sync).observe(settingsWorkspace, { attributes: true, attributeFilter: ["hidden", "data-mobile-settings"] })
  const showIndex = () => {
    settingsWorkspace.dataset.mobileSettings = "index"
    $("#settings-title").textContent = "设置"
    sync()
  }
  const back = iconButton("arrow-left", "返回设置", () => {
    showIndex()
    overview.scrollTop = overviewScroll
    if (mobilePortraitQuery.matches) playPageSlide(overview, -1, { distance: "var(--space-lg)" })
    const target = returnLink ?? $("#settings-title")
    target.focus({ preventScroll: true })
  })
  back.classList.add("mobile-settings-back")
  header.prepend(back)
  mobilePortraitQuery.addEventListener("change", () => {
    returnLink = undefined
    overviewScroll = 0
    showIndex()
  })
  sync()
  settingsWorkspace.addEventListener("settings-enter", () => {
    if (mobilePortraitQuery.matches) {
      returnLink = undefined
      overviewScroll = 0
      showIndex()
      overview.scrollTop = 0
    }
    void navigator.storage?.estimate().then(estimate => {
      if (estimate.usage === undefined) return
      size.textContent = estimate.usage < 1024 ? `${estimate.usage} B` : `${(estimate.usage / 1024 / 1024).toFixed(1)} MB`
    }).catch(() => {})
  })
}
