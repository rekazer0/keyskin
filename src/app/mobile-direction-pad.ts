import type { Rect } from "../preview-items.ts"
import { foregroundSlot } from "../preview-planes.ts"
import { artworkGuard, artworkKeys } from "./canvas-layer-artwork"
import { clearTransformDrafts, previewTransforms, renderOverlay, saveTransforms, transformFrames, type LayerEditFrame } from "./canvas-layer-transform"
import { mobilePortraitQuery, preview } from "./canvas-interaction"
import { mobileKeyNudge, mobileKeyNudgeHeading, quickInspector } from "./dom"
import { moveSelectedKeys } from "./key-editing"
import { appState } from "./state"

type Move = {
  current(): boolean
  paint(dx: number, dy: number): void
  cancel(): void
  commit(dx: number, dy: number, repeat?: boolean): void
}

type Drag = {
  id: number
  originX: number
  originY: number
  x: number
  y: number
  dx: number
  dy: number
  repeatedX: number
  repeatedY: number
  radius: number
  move: Move
}

function keyMove(): Move {
  const { selectedKeySections: sections, layoutPath } = appState
  const keys = preview.keys
  const listSelected = sections.includes("LIST")
  const draft: NonNullable<typeof preview.keyGeometryDraft> = new Map()
  return {
    current: () => !preview.selectionLayer && sections === appState.selectedKeySections && layoutPath === appState.layoutPath &&
      keys === preview.keys && (!preview.keyGeometryDraft || preview.keyGeometryDraft === draft),
    paint(dx, dy) {
      draft.clear()
      const offset = (rect: Rect): Rect => ({ ...rect, x: rect.x + dx, y: rect.y + dy })
      if (dx || dy) for (const key of keys) {
        if (!sections.includes(key.section) && !(listSelected && key.section.startsWith("LIST:"))) continue
        draft.set(key.section, { rect: offset(key.rect), touchRect: key.touchRect && offset(key.touchRect) })
      }
      preview.keyGeometryDraft = draft.size ? draft : undefined
      preview.draw()
    },
    cancel() {
      if (preview.keyGeometryDraft !== draft) return
      preview.keyGeometryDraft = undefined
      preview.draw()
    },
    commit: (dx, dy, repeat) => moveSelectedKeys(dx, dy, sections, repeat),
  }
}

export function wireMobileDirectionPad(
  layerFrame: () => LayerEditFrame | undefined,
  blocked: () => boolean,
  editLayer: (action: () => Promise<unknown>) => void,
): () => void {
  const directions = { up: [0, -1], left: [-1, 0], right: [1, 0], down: [0, 1] } as const
  const styleAnchor = quickInspector.querySelector(".inspector-filter-empty")!
  const styleActions = document.createElement("div")
  styleActions.id = "mobile-style-nudge"
  const layoutCommands = mobileKeyNudgeHeading.nextElementSibling!
  const handle = mobileKeyNudge.querySelector<HTMLButtonElement>('[data-direction="center"]')!
  let drag: Drag | undefined
  let repeatTimer: number | undefined
  const canUsePad = () => !blocked() && !preview.editDrag && mobileKeyNudge.checkVisibility({ visibilityProperty: true })
  const readyFrame = () => {
    const frame = layerFrame()
    if (!frame?.target || !frame.artwork || frame.artwork.empty) return
    const slot = foregroundSlot(frame.target.layer)
    if (slot !== undefined) {
      const format = appState.archive?.format
      const key = artworkKeys().find(({ section }) => section === frame.target?.section)
      if (!key || key.foreRect || format === "bda" || format === "ssf" && slot !== 0) return
    }
    return frame
  }
  const start = (): Move | undefined => {
    if (!canUsePad() || drag || preview.keyGeometryDraft || preview.layerDraft || preview.layerMoveDraft || preview.layerStretchDraft) return
    if (!preview.selectionLayer) return keyMove()
    const frame = readyFrame()
    if (!frame) return
    const check = artworkGuard()
    const transforms = (dx: number, dy: number) => transformFrames([frame], "move", dx, dy, false)
    const current = () => layerFrame() === frame
    const cancel = () => {
      clearTransformDrafts()
      if (current()) renderOverlay(frame)
    }
    return {
      current,
      paint: (dx, dy) => {
        if (dx || dy) previewTransforms(transforms(dx, dy))
        else cancel()
      },
      cancel,
      commit(dx, dy) {
        editLayer(async () => {
          try {
            await saveTransforms(transforms(dx, dy), check)
          } finally {
            clearTransformDrafts()
          }
        })
      },
    }
  }
  for (const [direction, [x, y]] of Object.entries(directions)) {
    mobileKeyNudge.querySelector(`[data-direction="${direction}"]`)!.addEventListener("click", () => start()?.commit(x, y))
  }
  const stopRepeat = () => {
    window.clearInterval(repeatTimer)
    repeatTimer = undefined
  }
  const reset = () => {
    const active = drag
    if (!active) return
    drag = undefined
    stopRepeat()
    handle.style.removeProperty("translate")
    active.move.cancel()
  }
  const steps = (active: Drag, x = active.x, y = active.y) => {
    const pixelsPerStep = 4
    return {
      dx: Math.trunc(x / pixelsPerStep + active.repeatedX),
      dy: Math.trunc(y / pixelsPerStep + active.repeatedY),
    }
  }
  const paint = (active: Drag) => {
    const { dx, dy } = steps(active)
    if (dx === active.dx && dy === active.dy) return
    active.dx = dx
    active.dy = dy
    active.move.paint(dx, dy)
  }
  const repeat = () => {
    if (!drag) return
    if (!drag.move.current() || !canUsePad()) return reset()
    const { x, y } = drag
    const distance = Math.hypot(x, y)
    drag.repeatedX += x / distance
    drag.repeatedY += y / distance
    paint(drag)
  }
  handle.addEventListener("pointerdown", (event) => {
    if (event.button !== 0 || !event.isPrimary) return
    const move = start()
    if (!move) return
    handle.focus({ preventScroll: true })
    drag = {
      id: event.pointerId,
      originX: event.clientX, originY: event.clientY,
      x: 0, y: 0, dx: 0, dy: 0, repeatedX: 0, repeatedY: 0,
      radius: handle.offsetWidth / 2,
      move,
    }
    handle.setPointerCapture(event.pointerId)
  })
  handle.addEventListener("pointermove", (event) => {
    if (drag?.id !== event.pointerId) return
    if (!drag.move.current() || !canUsePad()) return reset()
    const x = event.clientX - drag.originX, y = event.clientY - drag.originY
    drag.x = x
    drag.y = y
    const distance = Math.hypot(x, y)
    const scale = distance ? Math.min(1, drag.radius / distance) : 1
    handle.style.translate = `${x * scale}px ${y * scale}px`
    if (distance && distance >= drag.radius) {
      const stepsPerSecond = 30
      repeatTimer ??= window.setInterval(repeat, 1000 / stepsPerSecond)
    } else {
      stopRepeat()
    }
    paint(drag)
  })
  handle.addEventListener("pointerup", (event) => {
    if (drag?.id !== event.pointerId) return
    const { originX, originY, move } = drag
    const commit = move.current() && canUsePad()
    const { dx, dy } = steps(drag, event.clientX - originX, event.clientY - originY)
    reset()
    if (commit && (dx || dy)) move.commit(dx, dy)
  })
  for (const name of ["pointercancel", "lostpointercapture"] as const) {
    handle.addEventListener(name, (event) => { if (drag?.id === event.pointerId) reset() })
  }
  window.addEventListener("blur", reset)
  handle.addEventListener("keydown", (event) => {
    if (drag) {
      if (event.key === "Escape") {
        event.preventDefault()
        reset()
      }
      return
    }
    const direction = event.key.slice(5).toLowerCase()
    if (!event.key.startsWith("Arrow") || !Object.hasOwn(directions, direction)) return
    event.preventDefault()
    const [x, y] = directions[direction as keyof typeof directions]
    const step = event.shiftKey ? 10 : 1
    start()?.commit(x * step, y * step, event.repeat)
  })
  const sync = () => {
    if (drag && (!drag.move.current() || !canUsePad())) reset()
    const layer = mobilePortraitQuery.matches && Boolean(preview.selectionLayer)
    if (layer && readyFrame()) {
      if (styleActions.isConnected) return
      styleActions.append(mobileKeyNudgeHeading, mobileKeyNudge)
      styleAnchor.after(styleActions)
    } else if (styleActions.isConnected) {
      layoutCommands.before(mobileKeyNudgeHeading)
      layoutCommands.after(mobileKeyNudge)
      styleActions.remove()
    }
  }
  mobilePortraitQuery.addEventListener("change", sync)
  return sync
}
