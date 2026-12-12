import { appState } from "./state"
import { $, documentName, dirty, previewLayout } from "./dom"
import { stripSkinExtension } from "./skin-path"
import { archivePreviewImage, releaseArchivePreview, renderBuiltInTemplatePreview, showMissingPreview } from "../template-preview"
import type { SkinArchive } from "../skin.ts"

function setText(element: HTMLElement, text: string): void {
  if (element.textContent !== text) element.textContent = text
}

/** 只释放已经不在页面上的预览，撤掉 blob URL、收回画布位图。 */
function releasePreview(node: HTMLCanvasElement | HTMLImageElement | undefined): void {
  if (!node || node.isConnected) return
  if (node instanceof HTMLCanvasElement) node.width = node.height = 0
  else releaseArchivePreview(node)
}

export function wireMobileHome(): void {
  for (const selector of ["#mobile-welcome-current", "#desktop-welcome-current"]) {
    $(selector).addEventListener("click", () => {
      if (appState.archive && !appState.fileOperationRunning) {
        void import("./recent-actions").then(actions => actions.resumeCurrentDocument())
      }
    })
  }
}

export function syncDesktopCurrentCard(): void {
  const archive = appState.archive
  const recents = document.querySelector(".welcome-recent:not([data-platform-hidden]) #welcome-recent-grid")
  const currentPath = appState.currentTemplatePath || (appState.unsavedNew ? "" : appState.currentPath)
  const listed = currentPath && recents?.querySelector(`[data-recent="${CSS.escape(currentPath)}"]`)
  const current = listed ? undefined : archive
  const container = $("#desktop-current-card")
  container.hidden = !current
  if (!current) return
  const name = stripSkinExtension(documentName.textContent ?? "") || "未命名皮肤"
  const layout = previewLayout.selectedOptions[0]?.textContent?.trim() || ""
  const saved = dirty.hidden ? "已保存" : "未保存"
  setText($("#desktop-welcome-current-name"), name)
  setText($("#desktop-welcome-current-format"), current.format.toUpperCase())
  setText($("#desktop-welcome-current-meta"), [layout, saved].filter(Boolean).join(" · "))
  $("#desktop-welcome-current").setAttribute("aria-label", `继续编辑 ${name}`)
}

export function syncMobileHome(): void {
  syncDesktopCurrentCard()
  const archive = appState.archive
  const recents = document.querySelector(".welcome-recent:not([data-platform-hidden]) #welcome-recent-grid")
  const currentPath = appState.currentTemplatePath || (appState.unsavedNew ? "" : appState.currentPath)
  const listed = currentPath && recents?.querySelector(`[data-recent="${CSS.escape(currentPath)}"]`)
  const current = listed ? undefined : archive
  const empty = !archive && !recents?.childElementCount
  $("#mobile-home-empty").hidden = !empty
  $(".mobile-supported").hidden = !empty
  $("#mobile-active-shortcuts").hidden = !current || Boolean(recents?.childElementCount)
  if (empty) {
    const host = $("#mobile-welcome-example-preview")
    if (!host.dataset.preview) {
      host.dataset.preview = "loading"
      host.setAttribute("aria-busy", "true")
      void renderBuiltInTemplatePreview("xiaomi-unified-rounded-blur", host)
        .finally(() => host.removeAttribute("aria-busy"))
    }
  }

  $("#mobile-current-card").hidden = !current
  const card = $("#mobile-welcome-current")
  let host = card.querySelector<HTMLElement>("[data-recent-preview]")!
  if (appState.mobileHomeSkin?.archive !== current) {
    // 分开每个皮肤的预览节点，旧的异步取图结束后只会更新已移除的节点。
    const next = host.cloneNode(false) as HTMLElement
    next.removeAttribute("aria-busy")
    delete next.dataset.preview
    host.replaceWith(next)
    host = next
    releasePreview(appState.mobileHomeSkin?.preview)
    appState.mobileHomeSkin = undefined
  }
  if (!current) return
  const name = stripSkinExtension(documentName.textContent ?? "")
  card.setAttribute("aria-label", `继续处理 ${name}`)
  setText($("#mobile-welcome-current-name"), name || "未命名皮肤")
  setText($("#mobile-welcome-current-format"), current.format.toUpperCase())
  const meta = $("#mobile-welcome-current-meta")
  const layout = previewLayout.selectedOptions[0]?.textContent?.trim() || ""
  const saved = dirty.hidden ? "已保存" : "未保存"
  setText(meta, [layout, saved].filter(Boolean).join(" · "))
  if (appState.mobileHomeSkin?.archive === current) return
  appState.mobileHomeSkin = { archive: current }
  host.setAttribute("aria-busy", "true")
  void showCurrentSkin(current, host)
}

async function showCurrentSkin(archive: SkinArchive, host: HTMLElement): Promise<void> {
  // 与最近记录、模板卡片同一套 demo 图；包里没有 demo 图时用画布上现成的键盘。
  const image = await archivePreviewImage(archive)
  let snapshot: HTMLCanvasElement | undefined
  if (!image) {
    const { keyboardSnapshot } = await import("./preview-render")
    snapshot = keyboardSnapshot()
    if (!snapshot) {
      const { preview, toolbarPreview } = await import("./canvas-interaction")
      await Promise.all([preview.whenDrawn(), toolbarPreview.whenDrawn()]).catch(() => undefined)
      snapshot = keyboardSnapshot()
    }
  }
  const node = image ?? snapshot
  // 取图期间换了皮肤或回到了没有文档的首页：这张预览用不上。
  if (appState.archive !== archive || !host.isConnected) {
    releasePreview(node)
    return
  }
  if (node) host.replaceChildren(node)
  else showMissingPreview(host)
  host.removeAttribute("aria-busy")
  appState.mobileHomeSkin = { archive, preview: node }
}
