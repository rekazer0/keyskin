import type { VisualResolver } from "../atlas.ts"
import { bdaConfigPath, type BdaAnimation, type BdaAnimationBinding } from "../bda.ts"
import { decodeBdaAnimation } from "../bda-decode.ts"
import { BDA_EVENT_LABELS } from "../bda-motion.ts"
import { element } from "../dom-element.ts"
import { createIcon } from "../icons.ts"
import { bdaTargetForKey } from "../preview-animation.ts"
import type { PreviewItem } from "../preview-items.ts"
import { styleKindIcon, styleReferenceCard, type StyleReferenceState } from "../style-card.ts"
import { openAnimation } from "./animation-entry"
import { preview } from "./canvas-interaction"
import { orientation, theme } from "./dom"
import { showError } from "./file-operations"
import { bdaAnimationInspector, loadAnimationInspector } from "./format-modules"
import { fieldCaption, section } from "./property-rows"
import { appState } from "./state"

export type BdaAnimationSectionOptions = {
  scope: "key" | "panel" | "candidate"
  keySections: readonly string[]
  keyNames: readonly string[]
  resolver?: VisualResolver
  onReady?: () => void
}

type BindingGroup = {
  key: string
  order: number
  event: number
  label: string
  bindings: BdaAnimationBinding[]
}

const SHARED_KEY_TARGETS = new Set(["MAIN_KEY", "FUNCTION_KEY"])

function targetForName(animation: BdaAnimation, name: string): string | undefined {
  const upper = name.toUpperCase()
  return animation.targets.find((value) => value.toUpperCase() === upper)
}

function bindingSignature(bindings: readonly BdaAnimationBinding[]): string {
  return bindings.map((item) => `${item.isolated ? 1 : 0}:${item.scope}:${item.event}:${item.kind}:${item.key}`).join("|")
}

function scopeInfo(binding: BdaAnimationBinding, scope: BdaAnimationSectionOptions["scope"]): { order: number; label: string } {
  if (binding.isolated) return { order: 3, label: "独立动画" }
  if (binding.scope === 2) return { order: 0, label: scope === "key" ? "整键动画" : "整体动画" }
  if (binding.scope === 1) return { order: 1, label: "背景动画" }
  if (binding.scope === 0) return { order: 2, label: "前景动画" }
  return { order: 4, label: "动画" }
}

function groupBindings(bindings: readonly BdaAnimationBinding[], scope: BdaAnimationSectionOptions["scope"]): BindingGroup[] {
  const groups = new Map<string, BindingGroup>()
  for (const binding of bindings) {
    const info = scopeInfo(binding, scope)
    const eventLabel = BDA_EVENT_LABELS[binding.event] ?? `事件 ${binding.event}`
    const key = `${info.order}:${binding.event}`
    const existing = groups.get(key)
    if (existing) existing.bindings.push(binding)
    else groups.set(key, { key, order: info.order, event: binding.event, label: `${info.label} · ${eventLabel}`, bindings: [binding] })
  }
  return [...groups.values()].sort((left, right) => left.order - right.order || left.event - right.event)
}

function hoverPhase(event: number): "press" | "release" | "hold" | undefined {
  if (event === 1) return "press"
  if (event === 2) return "release"
  if (event === 7) return "hold"
}

function note(text: string): HTMLElement {
  const node = element("p", "ui-field-note")
  node.textContent = text
  return node
}

export function bdaAnimationSection(options: BdaAnimationSectionOptions): HTMLElement | undefined {
  const archive = appState.archive
  if (!archive) return
  const path = bdaConfigPath(archive, theme.value, orientation.value, "animation")
  const bytes = path ? archive.getBytes(path) : undefined
  if (!path || !bytes) return
  const animation = decodeBdaAnimation(bytes)

  const previewKeys = options.scope === "key"
    ? options.keySections.map((name) => preview.keys.find((item) => item.section === name)).filter((item): item is PreviewItem => Boolean(item))
    : []

  let target: string | undefined
  let bindings: BdaAnimationBinding[] = []
  let mixed = false

  if (options.scope === "panel") {
    target = targetForName(animation, "PANEL")
    bindings = target ? animation.targetBindings.get(target) ?? [] : []
    if (!bindings.length) return
  } else if (options.scope === "candidate") {
    target = targetForName(animation, "CAND")
    bindings = target ? animation.targetBindings.get(target) ?? [] : []
    if (!bindings.length) return
  } else {
    const resolvedTargets = previewKeys.length
      ? previewKeys.map((item) => bdaTargetForKey(animation, item))
      : options.keyNames.map((name) => targetForName(animation, name))
    const resolvedBindings = resolvedTargets.map((name) => name ? animation.targetBindings.get(name) ?? [] : [])
    const signatures = new Set(resolvedBindings.map(bindingSignature))
    if (signatures.size > 1) {
      mixed = true
    } else {
      target = resolvedTargets[0]
      bindings = resolvedBindings[0] ?? []
    }
  }

  const title = options.scope === "panel" ? "面板动画" : options.scope === "candidate" ? "候选栏动画" : "动画"
  const rows: HTMLElement[] = []
  let needsInspector = false

  if (mixed) {
    const row = element("div", "ui-field style-reference-field")
    fieldCaption(row, "bdaAnimation", "动画")
    const list = element("span", "ui-style-ref-list")
    const input = element("input", "ui-style-ref-name")
    input.placeholder = "混合"
    input.disabled = true
    input.setAttribute("aria-label", "动画名称")
    list.append(styleReferenceCard({
      name: input,
      kind: styleKindIcon("anim"),
      states: [{ label: "混合", content: "混合" }],
      disabled: true,
    }))
    row.append(list)
    rows.push(row)
  } else if (!bindings.length) {
    rows.push(note("当前按键未绑定动画"))
  } else {
    const hoverKey = options.scope === "key" ? previewKeys[0] : undefined
    for (const group of groupBindings(bindings, options.scope)) {
      const row = element("div", "ui-field style-reference-field")
      fieldCaption(row, `bdaAnimation.${group.key}`, group.label)
      const list = element("span", "ui-style-ref-list")
      for (const binding of group.bindings) {
        const effectID = `${binding.kind}:${binding.key}`
        const effect = animation.effects.get(effectID)
        const name = element("input", "ui-style-ref-name")
        name.value = binding.key
        name.readOnly = true
        name.title = binding.key
        name.setAttribute("aria-label", `${group.label}名称`)
        const open = () => openAnimation(path, effect?.kind === "emitter", effect ? effectID : "")
        let states: StyleReferenceState[]
        if (!effect) {
          states = [{ label: "引用缺失", content: "引用缺失" }]
        } else if (bdaAnimationInspector) {
          const sample = options.scope === "key"
            ? () => import("./animation-key-sample").then(({ animationKeySample }) => animationKeySample(new Set()))
            : undefined
          states = [{
            label: `编辑动画 ${binding.key}`,
            content: bdaAnimationInspector.bdaAnimationThumbnail(animation, path, effectID, options.resolver, sample),
            onClick: () => open(),
          }]
        } else {
          needsInspector = true
          states = [{
            label: `编辑动画 ${binding.key}`,
            content: createIcon("clapperboard", 16),
            onClick: () => open(),
          }]
        }
        const card = styleReferenceCard({
          name,
          kind: effect ? styleKindIcon("anim") : styleKindIcon("missing", "引用缺失", "image-off"),
          reference: { label: effect ? "编辑动画" : "查看动画配置", run: () => open() },
          states,
          previewActions: [{ label: effect ? "编辑动画" : "查看动画配置", run: () => open() }],
        })
        card.dataset.bdaAnimationId = effectID
        const phase = hoverPhase(binding.event)
        if (hoverKey && phase) {
          card.addEventListener("mouseenter", () => { void preview.playAnimation(hoverKey, phase) })
        }
        list.append(card)
      }
      row.append(list)
      rows.push(row)
    }
    if (options.scope === "key" && target && SHARED_KEY_TARGETS.has(target.toUpperCase())) {
      rows.push(note(`继承自 ${target}，点击卡片前往动画工作区编辑`))
    }
  }

  const host = section(title, rows)
  if (needsInspector) {
    void loadAnimationInspector("bda").then(() => {
      if (appState.archive === archive && host.isConnected) options.onReady?.()
    }).catch((error) => showError(error, "加载动画预览"))
  }
  return host
}
