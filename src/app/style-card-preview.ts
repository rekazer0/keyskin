import { palmInspector } from "./format-modules"
import { setSoundSamplePlaying, soundStyleSample } from "../style-card"
import { createIcon } from "../icons.ts"
import { element } from "../dom-element.ts"
import { asObject } from "../palm/sxi-ini.ts"
import { sxiFragmentPath } from "../palm/sxi-json.ts"
import { playSoundPath, releaseKeySound } from "./canvas-interaction"
import { visualResolver } from "./document-context"
import { openAnimation } from "./animation-resource"
import { availableStyleIDs, openAnimationStylePicker, styleKind } from "./style-picker"
import { showError } from "./file-operations"
import { appState } from "./state"

/** 主窗口的音效试听：再点一次停止，同一时间只响一个音效。 */
export function keySoundSample(filename: string | undefined, path: string | undefined): HTMLElement {
  const sample = soundStyleSample(filename, path ? (root) => {
    const stopping = appState.keySoundPath === path
    releaseKeySound()
    if (!stopping) playSoundPath(path, error => {
      if (root.isConnected) setSoundSamplePlaying(root, appState.keySoundPath === path, error)
    })
    setSoundSamplePlaying(root, !stopping)
  } : undefined)
  setSoundSamplePlaying(sample, Boolean(path && appState.keySoundPath === path))
  return sample
}

/** Palm animation references share the style gallery's real clip sampler, including local overrides. */
export function palmStyleAnimationStates(id: string) {
  const themed = asObject(palmInspector?.openPalmSkin()?.[palmInspector!.palmTheme()])
  const localName = `s_${palmInspector!.palmOrientation()}`
  const local = asObject(asObject(themed?.[localName])?.ss_2) ?? {}
  const table = { ...asObject(asObject(themed?.s_info)?.ss_2), ...local }
  const animations = [...new Set(Object.values(asObject(palmInspector!.palmStyle(id)?.s_5) ?? {}).map(String))]
  const resolver = visualResolver()
  const readFile = resolver instanceof palmInspector!.PalmStyles ? (file: string) => resolver.bytes(file) : undefined
  if (!animations.length) {
    const content = element("span")
    content.append(createIcon("image-off", 16))
    return [{ label: "未设置动画", content }]
  }
  return animations.map((animation) => {
    const path = sxiFragmentPath([palmInspector!.palmTheme(), animation in local ? localName : "s_info", "ss_2"])
    const content = element("span")
    const archive = appState.archive
    void import("../animation-player.ts").then(({ animationPlayer }) => {
      if (appState.archive !== archive || !content.isConnected) return
      content.replaceWith(animationPlayer({
        clip: palmInspector!.palmPreviewClip(table, animation, { readFile }), key: `${path}|${animation}`, resolver, thumbnail: true, readFile,
      }))
    }).catch(error => showError(error, "加载动画预览"))
    return {
      label: `更换动画 ${animation}`,
      content,
      onClick: (edit: boolean) => {
        if (edit) return openAnimation(path, Boolean(asObject(table[animation])?.a4), animation)
        const mode = palmInspector!.palmTheme(), direction = palmInspector!.palmOrientation()
        const fields = Object.entries(asObject(palmInspector!.palmStyle(id)?.s_5) ?? {}).filter(([, value]) => String(value) === animation).map(([key]) => key)
        const choices = new Map<string, string>()
        for (const styleID of availableStyleIDs()) {
          if (styleKind(styleID) !== "anim") continue
          const events = asObject(palmInspector!.palmStyle(styleID)?.s_5) ?? {}
          const next = [...fields.map(key => events[key]), ...Object.values(events)].map(String).find(value => Object.hasOwn(table, value))
          if (next !== undefined) choices.set(styleID, next)
        }
        openAnimationStylePicker(animation, choices, value => {
          if (palmInspector!.palmTheme() !== mode || palmInspector!.palmOrientation() !== direction) return
          palmInspector!.editSxi(skin => {
            const events = asObject(palmInspector!.palmStyle(id, skin)?.s_5)
            for (const [event, current] of Object.entries(events ?? {})) {
              if (String(current) === animation) events![event] = typeof current === "number" ? Number(value) : value
            }
          })
        })
      },
    }
  })
}
