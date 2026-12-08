import { appState } from "./state"
import { $, documentName, dirty, previewLayout } from "./dom"
import { nativeSettings } from "./platform"
import { latestRecentFile, openRecentFile, queueRecentPreview, recentFileExtension } from "./recent-files"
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
  const card = $("#mobile-welcome-current")
  card.addEventListener("click", () => {
    if (appState.fileOperationRunning) return
    if (appState.archive) void import("./recent-actions").then(actions => actions.resumeCurrentDocument())
    else if (nativeSettings) {
      const recent = latestRecentFile()
      if (recent && recent.path === card.dataset.recent) openRecentFile(recent)
    }
  })
}

export function syncMobileHome(): void {
  const archive = appState.archive
  const recent = !archive && nativeSettings ? latestRecentFile() : undefined
  const empty = !archive && !recent
  $("#mobile-home-empty").hidden = !empty
  const example = $("#mobile-welcome-example")
  example.hidden = !empty
  if (!example.hidden) {
    const host = $("#mobile-welcome-example-preview")
    if (!host.dataset.preview) {
      host.dataset.preview = "loading"
      host.setAttribute("aria-busy", "true")
      void renderBuiltInTemplatePreview("xiaomi-unified-rounded-blur", host)
        .finally(() => host.removeAttribute("aria-busy"))
    }
  }

  const container = $("#mobile-current-card")
  const card = $<HTMLButtonElement>("#mobile-welcome-current")
  container.hidden = !archive && !recent
  card.hidden = false
  let host = card.querySelector<HTMLElement>("[data-recent-preview]")!
  if (card.dataset.recent !== recent?.path || appState.mobileHomeSkin?.archive !== archive) {
    // 分开每个皮肤的预览节点，旧的异步取图结束后只会更新已移除的节点。
    const next = host.cloneNode(false) as HTMLElement
    next.removeAttribute("aria-busy")
    delete next.dataset.preview
    host.replaceWith(next)
    host = next
    releasePreview(appState.mobileHomeSkin?.preview)
    appState.mobileHomeSkin = undefined
    if (recent) card.dataset.recent = recent.path
    else delete card.dataset.recent
  }
  const name = (archive ? documentName.textContent ?? "" : recent?.name ?? "").replace(/\.(?:bdi|bds|bda|ssf|mssf|sxi|it|itx)$/i, "")
  const format = archive?.format ?? (recent ? recentFileExtension(recent) : "")
  card.setAttribute("aria-label", `继续处理 ${name}`)
  setText($("#mobile-welcome-current-name"), name || "未命名皮肤")
  const formatBadge = $("#mobile-welcome-current-format")
  setText(formatBadge, format.toUpperCase())
  formatBadge.hidden = !format
  const meta = $("#mobile-welcome-current-meta")
  const layout = previewLayout.selectedOptions[0]?.textContent?.trim() || ""
  const saved = dirty.hidden ? "已保存" : "有未保存的修改"
  setText(meta, [format.toUpperCase(), layout, saved].filter(Boolean).join(" · "))
  if (!archive) {
    if (recent && !host.dataset.preview) {
      host.setAttribute("aria-busy", "true")
      queueRecentPreview(card)
    }
    return
  }
  if (appState.mobileHomeSkin?.archive === archive) return
  appState.mobileHomeSkin = { archive }
  host.setAttribute("aria-busy", "true")
  void showCurrentSkin(archive, host)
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
