import { element, iconButton } from "../dom-element"
import { createIcon } from "../icons"
import { $, settingsWorkspace } from "./dom"
import { ask } from "./ask"
import { nativeSettings } from "./preferences"
import { mobilePortraitQuery } from "./canvas-interaction"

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
      const scrollTop = overview.scrollTop
      action()
      if (settingsWorkspace.dataset.mobileSettings === "detail") {
        returnLink = button
        overviewScroll = scrollTop
      }
    })
    host.append(button)
    return button
  }
  const open = (page: string) => settingsWorkspace.querySelector<HTMLButtonElement>(`[data-settings-page="${page}"]`)!.click()
  const appearance = group("外观", "paintbrush")
  for (const id of ["#app-theme", "#interface-accent", "#window-material-opacity", "#settings-layout-guides"]) move(id, appearance)
  const editing = group("编辑", "sliders-horizontal")
  for (const id of ["#default-device", "#interface-density", "#reduce-interface-motion"]) move(id, editing)
  const data = group("数据", "hard-drive")
  const storage = link(data, "本地存储", () => open("files"), "由浏览器管理")
  const size = storage.querySelector("small")!
  const about = group("关于", "info")
  link(about, "关于键设", () => open("about"), `版本 ${$("#about-update").dataset.currentVersion} · 文件仅在本机处理`)
  const more = group("更多设置", "settings")
  link(more, "更多外观设置", () => open("appearance"))
  link(more, "预览与画布", () => open("canvas"))
  link(more, "源代码", () => open("source"))
  if (!$("#settings-adb-nav").hidden) link(more, "ADB 预览", () => open("adb"))
  link(more, "AI 模型", () => $(".mobile-model-link").click())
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
  const subtitle = Object.assign(element("p", "ui-field-note mobile-settings-subtitle"), { textContent: "键设 KeySkin · 键盘皮肤编辑器" })
  $("#settings-title").after(subtitle)
  const density = $(".mobile-settings-density")
  const actions = $(".settings-footer-actions")
  const footerHome = actions.parentElement!
  const header = $(".settings-header")
  const sync = () => {
    const mobile = !settingsWorkspace.hidden && mobilePortraitQuery.matches
    const index = mobile && settingsWorkspace.dataset.mobileSettings === "index"
    density.hidden = !index
    const actionHost = mobile ? header : footerHome
    if (actions.parentElement !== actionHost) actionHost.append(actions)
    for (const { row, placeholder, host } of [...placements].reverse()) {
      if (index && row.parentElement !== host) host.prepend(row)
      else if (!index && row.previousSibling !== placeholder) placeholder.after(row)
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
