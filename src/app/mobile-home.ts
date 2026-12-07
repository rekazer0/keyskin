import { appState } from "./state"
import { $, documentName } from "./dom"
import { nativeSettings } from "./preferences"
import { latestRecentFile, openRecentFile, queueRecentPreview, recentFileExtension, resumeCurrentDocument } from "./recent-files"
import { preview, toolbarPreview } from "./canvas-interaction"
import { keyboardSnapshot } from "./preview-render"
import { archivePreviewImage, releaseArchivePreview, renderBuiltInTemplatePreview, showMissingPreview } from "../template-preview"
import type { SkinArchive } from "../skin.ts"

const emptyCopy = nativeSettings
  ? ["还没有最近打开的皮肤", "新建一款皮肤，或打开已有皮肤。"]
  : ["网页版不记录最近打开的皮肤", "新建一款皮肤，或打开已有皮肤。文件与操作始终留在本机。"]
const skinCopy = ["上一个处理的皮肤", "点按预览回到编辑，或新建、打开其他皮肤。"]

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
    if (appState.archive) resumeCurrentDocument()
    else if (nativeSettings) {
      const recent = latestRecentFile()
      if (recent && recent.path === card.dataset.recent) openRecentFile(recent)
    }
  })
}

export function syncMobileHome(): void {
  const archive = appState.archive
  const recent = !archive && nativeSettings ? latestRecentFile() : undefined
  const [heading, note] = archive ? skinCopy : emptyCopy
  setText($(".mobile-welcome-empty h2"), heading)
  setText($(".mobile-welcome-empty p"), note)
  const example = $("#mobile-welcome-example")
  example.hidden = nativeSettings || Boolean(archive)
  if (!example.hidden) {
    const host = $("#mobile-welcome-example-preview")
    if (!host.dataset.preview) {
      host.dataset.preview = "loading"
      host.setAttribute("aria-busy", "true")
      void renderBuiltInTemplatePreview("xiaomi-unified-rounded-blur", host)
        .finally(() => host.removeAttribute("aria-busy"))
    }
  }

  const card = $<HTMLButtonElement>("#mobile-welcome-current")
  card.hidden = !archive && !recent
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
  const name = archive ? documentName.textContent ?? "" : recent?.name ?? ""
  const format = archive?.format ?? (recent ? recentFileExtension(recent) : "")
  card.setAttribute("aria-label", `继续处理 ${name}`)
  setText($("#mobile-welcome-current-name"), name)
  const formatBadge = $("#mobile-welcome-current-format")
  setText(formatBadge, format.toUpperCase())
  formatBadge.hidden = !format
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
  let snapshot = image ? undefined : keyboardSnapshot()
  if (!image && !snapshot) {
    await Promise.all([preview.whenDrawn(), toolbarPreview.whenDrawn()]).catch(() => undefined)
    snapshot = keyboardSnapshot()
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
