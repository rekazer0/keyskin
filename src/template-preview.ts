import { builtInProjectTemplatePreviewURL, loadBuiltInProjectTemplate } from "./operations.ts"
import { SkinArchive } from "./skin.ts"
import { readArchiveEntry } from "./skin-zip.ts"
import { createIcon } from "./icons.ts"

const SXI_PREVIEW_PATH = "preview.png"

/**
 * 皮肤包里的效果预览图。各平台位置不同（`demo.png` / `skin/demo.png` /
 * `dark/skin/demo.png`），所以只按文件名匹配，跳过 macOS 资源分叉。
 */
function isDemoImagePath(name: string): boolean {
  const segments = name.split("/")
  if (segments.some((segment) => segment === "__MACOSX" || segment.startsWith("._"))) return false
  // Sogou skins keep their preview as square_preview.png next to phoneTheme.ini.
  return segments[segments.length - 1]?.toLowerCase() === "demo.png" || name.toLowerCase() === "square_preview.png"
}

function demoImageType(bytes: Uint8Array): string {
  if (bytes[0] === 0xff && bytes[1] === 0xd8) return "image/jpeg"
  if (bytes[0] === 0x47 && bytes[1] === 0x49) return "image/gif"
  if (bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[8] === 0x57) return "image/webp"
  return "image/png"
}

function yieldPreviewTask(): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, 0))
}

/**
 * 只抽 demo 图：先按本地文件头就地取（不解整包），大小写在数据描述符里的包
 * 才退回整包解压。
 */
async function demoImageBytes(bytes: Uint8Array): Promise<Uint8Array | undefined> {
  // 手心 .sxi 的总预览图是包根的 preview.png，优先于各外观下的 demo 图。
  const entry = readArchiveEntry(bytes, (name) => name === SXI_PREVIEW_PATH) ?? readArchiveEntry(bytes, isDemoImagePath)
  if (entry) return entry.data
  return demoImageBytesFrom(await SkinArchive.openAsync(bytes))
}

/** 包内按 demo 图规则选出的那张图：手心 .sxi 的总预览图优先，其次是路径最浅的 demo 图。 */
function demoImageBytesFrom(archive: SkinArchive): Uint8Array | undefined {
  const path = archive.names()
    .filter(isDemoImagePath)
    .sort((a, b) => a.split("/").length - b.split("/").length || a.localeCompare(b))[0]
  return archive.getBytes(SXI_PREVIEW_PATH) ?? (path ? archive.getBytes(path) : undefined)
}

function demoImageBlob(bytes: Uint8Array): Blob {
  return new Blob([bytes.slice() as BlobPart], { type: demoImageType(bytes) })
}

/** 包内没有 demo 预览图。这是稳定结果，调用方不必重试。 */
export class MissingPreviewImageError extends Error {
  override name = "MissingPreviewImageError"
}

function previewImageElement(src: string, objectUrl?: string): HTMLImageElement {
  const image = document.createElement("img")
  image.alt = ""
  image.decoding = "async"
  if (objectUrl) image.dataset.objectUrl = objectUrl
  image.src = src
  return image
}

/** 没有预览图：只留一个图标，不写说明文字。 */
export function showMissingPreview(host: HTMLElement): void {
  host.replaceChildren(createIcon("image-off", 20))
  host.dataset.preview = "failed"
}

async function showPreviewImage(host: HTMLElement, image: HTMLImageElement): Promise<HTMLImageElement> {
  try {
    await image.decode()
  } catch (error) {
    releaseArchivePreview(image)
    throw error
  }
  host.replaceChildren(image)
  host.dataset.preview = "rendered"
  return image
}

export async function archiveDemoImage(bytes: Uint8Array): Promise<Blob> {
  const demo = await demoImageBytes(bytes)
  if (!demo) throw new MissingPreviewImageError("皮肤包内没有 demo 预览图")
  return demoImageBlob(demo)
}

/**
 * 已打开皮肤的预览图：与最近记录、模板卡片用同一套 demo 图规则。
 * 包里没有 demo 图或图片解码失败时返回 undefined，由调用方决定怎么显示。
 */
export async function archivePreviewImage(archive: SkinArchive): Promise<HTMLImageElement | undefined> {
  const bytes = demoImageBytesFrom(archive)
  if (!bytes) return undefined
  const objectURL = URL.createObjectURL(demoImageBlob(bytes))
  const image = previewImageElement(objectURL, objectURL)
  try {
    await image.decode()
    return image
  } catch {
    releaseArchivePreview(image)
    return undefined
  }
}

export function renderBlobPreview(blob: Blob, host: HTMLElement): Promise<HTMLImageElement> {
  const objectURL = URL.createObjectURL(blob)
  return showPreviewImage(host, previewImageElement(objectURL, objectURL))
}

/** 释放预览图的 blob URL：预览元素被替换或缓存淘汰时必须调用。 */
export function releaseArchivePreview(image: HTMLImageElement): void {
  const url = image.dataset.objectUrl
  if (!url) return
  URL.revokeObjectURL(url)
  delete image.dataset.objectUrl
}

export async function hydrateTemplateCardPreviews(
  root: ParentNode = document,
  options: { lazy?: boolean } = {},
): Promise<void> {
  const cards = root.querySelectorAll<HTMLButtonElement>(".template-card[data-template]")
  if (options.lazy && cards.length && "IntersectionObserver" in window) {
    const scrollRoot = root instanceof Element ? root.closest<HTMLElement>(".welcome-main") : null
    const pending = new Set(cards)
    const observer = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue
        const card = entry.target as HTMLButtonElement
        if (!pending.delete(card)) continue
        observer.unobserve(card)
        void hydrateTemplateCard(card)
      }
    }, { root: scrollRoot, rootMargin: "240px 0px" })
    for (const card of cards) observer.observe(card)
    return
  }
  for (const card of cards) {
    await hydrateTemplateCard(card)
  }
}

async function hydrateTemplateCard(card: HTMLButtonElement): Promise<void> {
  const id = card.dataset.template
  const host = card.querySelector<HTMLElement>(".template-preview")
  if (!id || !host || host.dataset.preview === "rendered") return
  await renderBuiltInTemplatePreview(id, host)
}

export async function renderBuiltInTemplatePreview(id: string, host: HTMLElement): Promise<HTMLImageElement | undefined> {
  const staticURL = builtInProjectTemplatePreviewURL(id)
  for (let attempt = 0; attempt < 2; attempt++) {
    await yieldPreviewTask()
    try {
      if (staticURL) return await showPreviewImage(host, previewImageElement(staticURL))
      return await renderBlobPreview(await archiveDemoImage(await loadBuiltInProjectTemplate(id)), host)
    } catch {
      if (!staticURL) break
    }
  }
  showMissingPreview(host)
}
