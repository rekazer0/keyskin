import type { Preview } from "./preview.ts"
import { effectivePreviewItem, isAdditiveSelection, isFullPanelPreviewItem, isSpacingKey, isTouchLongPress, previewHitRect, visiblePreviewItems, type PreviewItem } from "./preview-items.ts"
import { createDragSnap, gestureDirection, isListCell } from "./layout.ts"
import { legacyHintCandidates, legacyHintHasHold, legacyHintSelectedIndex } from "./preview-hints.ts"

function nativeHold(self: Preview, key: PreviewItem) {
  return self.drawnScene?.keys.find((item) => item.section === key.section)?.holdPopup
}

function hasHold(self: Preview, key: PreviewItem): boolean {
  return Boolean(nativeHold(self, key)) || legacyHintHasHold(key, self.longHint ?? self.shortHint,
    Boolean(self.stateDocument) || self.bdaHints || Boolean((self.longHint ?? self.shortHint)?.defaultCandidates))
}

function holdCandidates(self: Preview, key: PreviewItem): string[] {
  return nativeHold(self, key)?.candidates ?? legacyHintCandidates(key, "hold",
    Boolean(self.stateDocument) || self.bdaHints || Boolean((self.longHint ?? self.shortHint)?.defaultCandidates))
}

export function pointerDown(self: Preview, event: PointerEvent): void {
  if (self.pointerInteractionLocked || event.button !== 0) return
  const point = self.point(event)
  const key = self.hit(point)
  const move = key?.editable && !isListCell(key.section) && !self.animationView && !self.layerFocus
    && (event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey && self.canMoveKeys()
  if (self.mode === "edit" && !self.toolbarSlots && (move || event.pointerType === "mouse")) {
    self.marquee = { pointerId: event.pointerId, start: point, clientX: event.clientX, clientY: event.clientY, key, move }
    self.canvas.setPointerCapture(event.pointerId)
    if (move) self.updateCursor()
    if (key) {
      if (!self.animationView) self.flashPress(key)
      playPressedKey(self, key)
    }
    return
  }
  if (self.mode === "edit" && event.pointerType === "touch") {
    self.editTouch = {
      pointerId: event.pointerId,
      pointerType: event.pointerType,
      key,
      clientX: event.clientX,
      clientY: event.clientY,
      startedAt: Date.now(),
      longPress: false,
    }
    const touch = self.editTouch
    if (key) touch.longPressTimer = window.setTimeout(() => {
      if (self.editTouch !== touch) return
      touch.longPress = true
      holdSelection(self, key)
    }, 450)
    self.canvas.setPointerCapture(event.pointerId)
    return
  }
  if (self.animationView) {
    if (self.mode !== "edit") {
      if (key) playPressedKey(self, key)
      return
    }
    if (key) pickKey(self, key, event)
    else self.selected.clear()
    self.onAnimationKeys([...self.selected])
    if (key) playPressedKey(self, key)
    void self.draw()
    return
  }
  if (!key) {
    if (self.mode === "edit") {
      self.selected.clear()
      self.mobileMultiSelect = false
      notifySelection(self, true)
      void self.draw()
    }
    return
  }
  if (self.mode === "edit") {
    if (pickLayerItem(self, key, event)) return
    pickKey(self, key, event)
    notifySelection(self)
    self.flashPress(key)
    playPressedKey(self, key)
    void self.draw()
    return
  }
  self.canvas.setPointerCapture(event.pointerId)
  self.active = {
    pointerId: event.pointerId,
    key,
    startX: point.x,
    startY: point.y,
    startedAt: Date.now(),
    clearOnHold: key.center.trim() === "F36",
    holdTriggered: false,
    direction: "center",
  }
  const hasNativeHold = Boolean(self.drawnScene?.effects?.holdDuration?.(key.section, 0))
  if (self.active.clearOnHold || hasHold(self, key) || hasNativeHold) {
    const active = self.active
    active.holdTimer = window.setTimeout(() => {
      if (self.active !== active) return
      active.direction = "hold"
      if (hasNativeHold) void self.playAnimation(key, "hold")
      if (active.clearOnHold) {
        active.holdTriggered = true
        self.onEvent({ section: key.section, direction: "hold", code: "F48" })
      }
      void self.draw()
    }, 450)
  }
  playPressedKey(self, key)
  void self.draw()
}

function updateMarquee(self: Preview, event: PointerEvent) {
  const drag = self.marquee!
  if (!drag.rect && Math.hypot(event.clientX - drag.clientX, event.clientY - drag.clientY) < 3) return
  const { x, y } = self.point(event)
  return drag.rect = { x: Math.min(x, drag.start.x), y: Math.min(y, drag.start.y),
    width: Math.abs(x - drag.start.x), height: Math.abs(y - drag.start.y) }
}

export function pointerMove(self: Preview, event: PointerEvent, pointAt = () => self.point(event)): void {
  const marquee = self.marquee
  if (marquee?.pointerId === event.pointerId) {
    const { key } = marquee
    if (!marquee.move || !key) {
      if (updateMarquee(self, event)) void self.draw()
      return
    }
    if (Math.hypot(event.clientX - marquee.clientX, event.clientY - marquee.clientY) < 3) return
    if (!self.itemSelected(key)) {
      self.selected = new Set([key.section])
      self.selectionAnchor = key.section
      notifySelection(self)
    }
    const sections = new Set(self.expandSections([...self.selected]).filter(section => !isListCell(section)))
    const original = new Map(self.keys.filter(item => sections.has(item.section)).map(item => [item.section, { ...item.rect }]))
    const moving = [...original].filter(([section]) => section !== key.section).map(([, rect]) => rect)
    const primary = original.get(key.section)
    if (primary) moving.unshift(primary)
    const fixed = visiblePreviewItems(self.keys, self.skinState)
      .filter(item => !sections.has(item.section) && isSpacingKey(item, self))
      .map(item => item.rect)
    self.marquee = undefined
    self.editDrag = {
      pointerId: event.pointerId,
      startX: marquee.start.x,
      startY: marquee.start.y,
      original,
      snap: createDragSnap(moving, fixed),
      guides: [],
    }
    self.updateCursor()
  }
  if (self.active && event.pointerId === self.active.pointerId) {
    const point = self.point(event)
    if (self.active.direction === "hold" && self.active.hintCellWidth && !self.active.clearOnHold) {
      const candidates = holdCandidates(self, self.active.key)
      const index = Math.max(0, Math.min(candidates.length - 1, (nativeHold(self, self.active.key)?.selected ?? legacyHintSelectedIndex(self.active.key, candidates))
        + Math.round((point.x - self.active.startX) / self.active.hintCellWidth)))
      if (self.active.hintIndex !== index) {
        self.active.hintIndex = index
        void self.draw()
      }
      return
    }
    const direction = gestureDirection(
      point.x - self.active.startX,
      point.y - self.active.startY,
      Date.now() - self.active.startedAt,
      hasHold(self, self.active.key) || self.active.clearOnHold,
    )
    if (direction !== self.active.direction) {
      self.active.direction = direction
      void self.draw()
    }
    if (Math.max(
      Math.abs(point.x - self.active.startX),
      Math.abs(point.y - self.active.startY),
    ) >= 20 && self.active.holdTimer !== undefined) {
      window.clearTimeout(self.active.holdTimer)
      self.active.holdTimer = undefined
    }
  }
  if (self.editTouch?.pointerId === event.pointerId && !self.editTouch.longPress) {
    const distance = Math.hypot(event.clientX - self.editTouch.clientX, event.clientY - self.editTouch.clientY)
    if (distance > 12) self.cancelEditTouch()
  }
  if (!self.editDrag || self.editDrag.pointerId !== event.pointerId) return
  const point = pointAt()
  const { x: dx, y: dy, guides } = dragDelta(self, point)
  self.editDrag.guides = guides
  for (const key of self.keys) {
    const original = self.editDrag.original.get(key.section)
    if (original) key.rect = { ...original, x: original.x + dx, y: original.y + dy }
  }
  if (!self.dragDrawFrame) {
    self.dragDrawFrame = window.requestAnimationFrame(() => {
      self.dragDrawFrame = 0
      if (self.editDrag) void self.drawSync()
    })
  }
}

export function pointerUp(self: Preview, event: PointerEvent, pointAt = () => self.point(event)): void {
  if (self.marquee?.pointerId === event.pointerId) {
    const { key, move } = self.marquee
    const box = !move && updateMarquee(self, event)
    self.marquee = undefined
    if (move) self.updateCursor()
    if (box) {
      if (self.onLayerMultiSelect?.({ box, additive: isAdditiveSelection(event) })) { void self.draw(); return }
      const hits = visiblePreviewItems(self.keys, self.skinState).filter(item => {
        if (!item.editable || isFullPanelPreviewItem(item, self.panelWidth, self.panelHeight)) return false
        const rect = previewHitRect(item, "edit") ?? item.rect
        return rect.x < box.x + box.width && rect.x + rect.width > box.x &&
          rect.y < box.y + box.height && rect.y + rect.height > box.y
      })
      self.selected = new Set([...(isAdditiveSelection(event) ? self.selected : []), ...hits.map(item => item.section)])
      self.selectionAnchor = hits.at(-1)?.section
    } else if (key) {
      if (pickLayerItem(self, key, event)) return
      pickKey(self, key, event)
    } else self.selected.clear()
    if (!self.selected.size) self.mobileMultiSelect = false
    notifySelection(self)
    void self.draw()
    return
  }
  if (self.editTouch?.pointerId === event.pointerId) {
    const touch = self.editTouch
    self.cancelEditTouch()
    const distance = Math.hypot(event.clientX - touch.clientX, event.clientY - touch.clientY)
    if (touch.longPress || distance > 12) return
    if (!touch.key) {
      self.selected.clear()
      self.mobileMultiSelect = false
      notifySelection(self, true)
      void self.draw()
      return
    }
    if (isTouchLongPress(touch.pointerType, Date.now() - touch.startedAt, distance)) {
      holdSelection(self, touch.key)
      return
    }
    const modifiers = {
      metaKey: event.metaKey,
      ctrlKey: event.ctrlKey || self.mobileMultiSelect,
      shiftKey: event.shiftKey,
    }
    if (pickLayerItem(self, touch.key, modifiers)) return
    pickKey(self, touch.key, modifiers)
    notifySelection(self)
    if (!self.animationView) self.flashPress(touch.key)
    playPressedKey(self, touch.key)
    void self.draw()
    return
  }
  if (self.editDrag?.pointerId === event.pointerId) {
    const drag = self.editDrag
    const point = pointAt()
    const { x: dx, y: dy } = dragDelta(self, point)
    self.cancelDragDraw()
    self.editDrag = undefined
    self.updateCursor()
    // 拖拽结束，清除缓存以便下次正常渲染
    self.lastRenderCache = undefined
    if (dx || dy) {
      self.onMove([...drag.original.keys()], dx, dy)
    }
    else {
      for (const key of self.keys) {
        const original = drag.original.get(key.section)
        if (original) key.rect = original
      }
      void self.draw()
    }
    return
  }
  if (!self.active || self.active.pointerId !== event.pointerId) return
  const point = self.point(event)
  const active = self.active
  const { key, startX, startY, startedAt } = active
  if (active.holdTimer !== undefined) window.clearTimeout(active.holdTimer)
  if (active.holdTriggered) {
    self.active = undefined
    void self.draw()
    return
  }
  const dx = point.x - startX
  const dy = point.y - startY
  const clearOnHold = key.center.trim() === "F36"
  const direction = active.direction === "hold" && active.hintCellWidth ? "hold" : gestureDirection(
    dx,
    dy,
    Date.now() - startedAt,
    hasHold(self, key) || clearOnHold,
  )
  const candidates = direction === "hold" ? holdCandidates(self, key) : []
  const index = active.hintIndex ?? nativeHold(self, key)?.selected ?? legacyHintSelectedIndex(key, candidates)
  const code = direction === "hold" && clearOnHold ? "F48" : direction === "hold" && candidates.length ? candidates[index] : key[direction]
  self.onEvent({
    section: key.section,
    direction,
    code,
    holdSymbols: direction === "hold" && !active.hintCellWidth ? key.holdSymbols : undefined,
  })
  void self.playAnimation(key, "release")
  const release = () => {
    if (self.active !== active) return
    self.active = undefined
    void self.draw()
  }
  globalThis.setTimeout(release, 160)
}

/** A canvas press takes over from the paused player and uses the state currently drawn. */
function playPressedKey(self: Preview, key: PreviewItem): void {
  self.setPlayerParticles()
  void self.playAnimation(self.stateDocument
    ? effectivePreviewItem(self.stateDocument, key, self.skinState ?? 0)
    : key)
}

function notifySelection(self: Preview, background = false): void {
  if (self.animationView) self.onAnimationKeys([...self.selected])
  else self.onSelect([...self.selected], background)
}

function holdSelection(self: Preview, key: PreviewItem): void {
  if (self.onLayerMultiSelect?.({ section: key.section, keep: true })) return
  self.mobileMultiSelect = true
  self.selected.add(key.section)
  self.selectionAnchor = key.section
  notifySelection(self)
  void self.draw()
}

function pickLayerItem(self: Preview, key: PreviewItem, event: Pick<PointerEvent, "metaKey" | "ctrlKey" | "shiftKey">): boolean {
  return isAdditiveSelection(event) && Boolean(self.onLayerMultiSelect?.({ section: key.section, range: event.shiftKey }))
}

/** 点按键改选择：Shift 连选、Cmd/Ctrl 加减选；不通知。 */
function pickKey(self: Preview, key: PreviewItem, event: Pick<PointerEvent, "metaKey" | "ctrlKey" | "shiftKey">): void {
  if (self.mode === "edit" && event.shiftKey && self.selectionAnchor) {
    const sections = visiblePreviewItems(self.keys, self.skinState)
      .filter((item) => item.editable).map((item) => item.section)
    const from = sections.indexOf(self.selectionAnchor)
    const to = sections.indexOf(key.section)
    if (from >= 0 && to >= 0) {
      self.selected = new Set(sections.slice(Math.min(from, to), Math.max(from, to) + 1))
    }
  } else if (self.mode === "edit" && isAdditiveSelection(event)) {
    if (self.itemSelected(key)) key.sections.forEach((section) => self.selected.delete(section))
    else self.selected.add(key.section)
  } else {
    self.selected = new Set([key.section])
  }
  if (self.mobileMultiSelect && !self.selected.size) self.mobileMultiSelect = false
  if (self.mode === "edit" && !event.shiftKey) self.selectionAnchor = key.section
}

function dragDelta(self: Preview, point: { x: number; y: number }) {
  const drag = self.editDrag!
  return drag.snap({ x: Math.round(point.x - drag.startX), y: Math.round(point.y - drag.startY) }, self.snapThreshold())
}
