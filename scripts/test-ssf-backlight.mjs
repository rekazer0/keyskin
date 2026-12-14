// End-to-end Playwright verification of SSF backlight preview, animated WebP, opening animation,
// key inspector backlight binding, and visual op.ini editing (using SSF_BACKLIGHT_SAMPLE if set, else fixture).

import assert from "node:assert/strict"
import { existsSync, readFileSync } from "node:fs"
import { basename } from "node:path"
import { strToU8, unzipSync, zipSync } from "fflate"
import { chromium } from "playwright"
import { createServer } from "vite"
import { encodePng } from "../src/ssf/ssf-png.ts"
import { COLORS, SIZES, solid, ssfFixture } from "../tests/helpers/ssf-fixture.mjs"
import { dismissStartupDisclaimer } from "../tests/helpers/open-editor-template.mjs"

const REAL_SSF = process.env.SSF_BACKLIGHT_SAMPLE ?? ""

function skinUpload(sample = REAL_SSF) {
  if (sample && existsSync(sample)) {
    return { name: basename(sample), mimeType: "application/octet-stream", buffer: readFileSync(sample) }
  }
  const base = unzipSync(ssfFixture())
  const op = [
    "[General]",
    "theme_bg_type=4",
    "[OpInfo]",
    "pop_start_item=StartItem1",
    "[StartItem1]",
    "pic_path=day_keyboard_start.webp",
    "time_status=status1",
    "[KeyBackgroundAnimationInfo]",
    "key_bg_animation_item=KeyBgAnimationDay",
    "[KeyBgAnimationDay]",
    "key_bg_animation_data=DayKeyBgAnimiation1,DayKeyBgAnimiation2",
    "keyboard_bg=bg.png",
    "time_status=status1",
    "key_info_9key=Day9KeyBgAnimationInfo",
    "key_info_26key=Day26KeyBgAnimationInfo",
    "[DayKeyBgAnimiation1]",
    "time_delay=40",
    "image_list=effects3_1.png,effects3_2.png",
    "[DayKeyBgAnimiation2]",
    "time_delay=40",
    "image_list=effects4_1.png,effects4_2.png",
    "[Day9KeyBgAnimationInfo]",
    "animation_key_52=DayKeyBgAnimiation1",
    "animation_key_53=DayKeyBgAnimiation2",
    "[Day26KeyBgAnimationInfo]",
    "animation_key_113=DayKeyBgAnimiation2",
    "",
  ].join("\r\n")
  const zip = zipSync({
    ...base,
    "op.ini": strToU8(op),
    "1080/status1/9key.png": encodePng(solid(...SIZES.key9, COLORS.light.nineKey, 128)),
    "1080/status1/effects3_1.png": encodePng(solid(120, 120, [255, 80, 160], 220)),
    "1080/status1/effects3_2.png": encodePng(solid(120, 120, [255, 140, 200], 220)),
    "1080/status1/effects4_1.png": encodePng(solid(120, 120, [80, 120, 255], 220)),
    "1080/status1/effects4_2.png": encodePng(solid(120, 120, [130, 170, 255], 220)),
  })
  return { name: "backlight-fixture.ssf", mimeType: "application/octet-stream", buffer: Buffer.from(zip) }
}

// Two transparent WebP frames with red marks at opposite edges, outside a 3.4× key crop.
async function checkConvertedPress(page) {
  const files = unzipSync(skinUpload("").buffer)
  files["1080/status1/effects.webp"] = Buffer.from(
    "UklGRpoAAABXRUJQVlA4WAoAAAASAAAAEwAAEwAAQU5JTQYAAAD/////AABBTk1GMgAAAAAAAAAAABMAABMAAFAAAAJWUDhMGgAAAC8TwAQQDxDzH/MfDIFAssn+piFE9H8CsgMMQU5NRjQAAAAAAAAAAAATAAATAABQAAACVlA4TBwAAAAvE8AEEA8Q8x/zHwyCbJsZTPn2H0JE/yeAeH4t", "base64")
  files["1080/status1/anim.ini"] = strToU8([
    "[Anim_Style_Key_Qwertys]", "FG_ANIM=Bounce", "DECO_ANIM=Stars", "DECO_ANIM_NUMBER=-1",
    "[Bounce]", "DOWN_ANIM_OBJ=Key", "[Key]", "ANIM=Scale",
    "[Scale]", "TYPE=2", "DURATION=160", "KEYFRAME=Size,Size", "[Size]", "TIME=0,1", "VALUE=1,0.9",
    "[Stars]", "DOWN_ANIM_OBJ=Decoration", "[Decoration]", "IMG=effects.webp",
    "POS_ANCHOR=0", "RATE_KEY_W=3.4", "RATE_KEY_H=3.4",
  ].join("\n"))
  files["1080/status1/day_bg.mp4"] = Uint8Array.of(0, 0, 0, 8, 102, 116, 121, 112)
  files["1080/status1/day_bg.png"] = encodePng(solid(64, 64, [40, 50, 80], 255))
  files["op.ini"] = strToU8(new TextDecoder().decode(files["op.ini"]) +
    "[VideoInfo]\r\nvideo_item=VideoItem1\r\n[VideoItem1]\r\nvideo_path=day_bg.mp4\r\nkeyboard_bg=day_bg.png\r\ntime_status=status1\r\n")
  await page.route("**/press-test.ssf", route => route.fulfill({ body: Buffer.from(zipSync(files)) }))
  const reports = await page.evaluate(async () => {
    const { SkinArchive } = await import("/src/skin.ts")
    const { convertSsfDocument } = await import("/src/ssf/ssf-convert.ts")
    const { decodeBdaAnimation } = await import("/src/bda-decode.ts")
    const { BdaResolver } = await import("/src/bda-resolver.ts")
    const { Preview } = await import("/src/preview.ts")
    const { previewItems } = await import("/src/preview-items.ts")
    const { parseLegacyAnimation } = await import("/src/preview-animation.ts")
    const read = async (name, format) => SkinArchive.open(new Uint8Array(await (await fetch(name)).arrayBuffer()), format)
    const source = await read("/press-test.ssf", "ssf")
    const templates = { bda: await read("/default-template.bda", "bda"), sogou: await read("/sogou-template.bds", "bds") }
    const reports = []
    for (const format of ["bdi", "bds", "bda"]) {
      const result = await convertSsfDocument(source, format, templates)
      const output = SkinArchive.open(result.bytes, format)
      const preview = new Preview(document.createElement("canvas"), () => {}, () => {})
      const port = "light/skin/port/"
      const res = "light/skin/res/"
      const layout = (format === "bda" ? templates.sogou : output).readIni(port + "py_26.ini")
      const key = previewItems(layout).find(item => item.center === "q")
      if (format === "bda") {
        preview.animation = decodeBdaAnimation(output.getBytes(port + "animationConfig"))
        preview.resolver = new BdaResolver(output, output.getBytes(port + "appearanceConfig"))
      } else {
        preview.legacyAnimation = parseLegacyAnimation(output.readIni(res + "default.css"), output.readIni(res + "anim.ini"))
        preview.legacyClipResolver = name => output.getBytes(res + name)
      }
      await preview.playAnimation(key)
      if (format !== "bda") {
        for (let i = 0; i < 30 && !preview.legacyClipStates.length; i++) await new Promise(requestAnimationFrame)
      }
      const glow = preview.animationVisuals.some(item => item.underlay) || preview.legacyClipStates.some(state => state.underlay)
      let sides
      if (format === "bda") {
        const keyBindings = preview.animation.targetBindings.get("KEY_Q") ?? []
        const scope1Binding = keyBindings.find(b => b.kind === "image" && !b.isolated && b.scope === 1)
        const hasIsolated = keyBindings.some(b => b.kind === "image" && b.isolated)
        const seq = scope1Binding && preview.animation.sequences.get(scope1Binding.key)
        const visuals = seq ? await Promise.all(seq.frames.map(f => preview.resolveResource(f.resourceID))) : []
        const playingBack = preview.animationVisuals.some(item => item.underlay && item.layer === "back")
        const videoEffect = [...preview.animation.effects.values()].find(e => e.kind === "video")
        const placeholderKept = Boolean(videoEffect?.placeholder?.resourceID && output.getBytes(res + videoEffect.placeholder.resourceID + ".png"))
        const uniform = placeholderKept && visuals.length > 0 && visuals.every(v => v?.image && v.image.width === visuals[0].image.width && v.image.height === visuals[0].image.height)
        sides = !hasIsolated && playingBack && uniform ? visuals.filter(v => v?.image).map(visual => {
          const canvas = new OffscreenCanvas(20, 20)
          const context = canvas.getContext("2d")
          context.drawImage(visual.image, 0, 0, 20, 20)
          return [2, 17].map(x => context.getImageData(x, 10, 1, 1).data[0] > 200)
        }) : undefined
      } else {
        const stars = preview.legacyClipStates.find(state => !state.underlay)
        sides = stars?.frames.map(({ visual }) => {
          const canvas = new OffscreenCanvas(20, 20)
          const context = canvas.getContext("2d")
          context.drawImage(visual.image, 0, 0, 20, 20)
          return [2, 17].map(x => context.getImageData(x, 10, 1, 1).data[0] > 200)
        })
      }
      const bounce = format === "bda"
        ? preview.animation.targetBindings.get("KEY_Q").some(binding => binding.scope === 0 && ["scale", "group"].includes(binding.kind))
        : key.foreAnimStyles.some(style => preview.legacyAnimation.get(style)?.frames.length)
      reports.push({ format, glow, bounce, first: sides?.[0], last: sides?.at(-1) })
      preview.destroy()
    }
    return reports
  })
  for (const { format, glow, bounce, first, last } of reports) {
    assert.ok(glow && bounce, `${format} plays the backlight and label transform`)
    assert.deepEqual(first, [true, false], `${format} preserves the left decoration`)
    assert.deepEqual(last, [false, true], `${format} preserves the right decoration`)
  }
}

const server = await createServer({ logLevel: "error", server: { host: "127.0.0.1", port: 41962, strictPort: false, hmr: false } })
await server.listen()
try {
  const browser = await chromium.launch()
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } })
    const errors = []
    page.on("pageerror", (error) => errors.push(error.message))
    await page.addInitScript(() => localStorage.setItem("onboarding-tour-v1", "done"))
    await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/`)
    await dismissStartupDisclaimer(page)

    await checkConvertedPress(page)

    // 1. Open SSF skin
    await page.locator("#browser-open").setInputFiles(skinUpload())
    await page.waitForFunction(() => !document.querySelector("#open").disabled &&
      (!document.querySelector("#file-operation-dialog").open || !document.querySelector("#file-operation-close").disabled),
      undefined, { timeout: 30_000 })
    const close = page.locator("#file-operation-dialog[open] #file-operation-close")
    if (await close.isVisible()) await close.click()

    // 2. Verify opening animation entry is present for SSF
    const options = await page.locator("#preview-layout option").allTextContents()
    assert.ok(options.includes("开场动画"), `Expected 开场动画 in layout picker, got ${options}`)

    // 3. Verify backlight underlay + concurrent multi-press preview on py_9
    const previewReport = await page.evaluate(async () => {
      const { preview } = await import("/src/app/canvas-interaction.ts")
      await preview.whenDrawn()
      const scene = await preview.sceneForState()
      const key5 = preview.keys.find((k) => k.section === "KEY5")
      const key6 = preview.keys.find((k) => k.section === "KEY6")
      if (!scene?.effects || !key5 || !key6) return { ok: false, reason: "missing scene/keys" }
      const d5 = scene.effects.pressDuration(key5.section, 1)
      const d6 = scene.effects.pressDuration(key6.section, 1)
      const elapsed = Math.min(120, d5 / 2, d6 / 2)
      const frame5 = scene.effects.press(key5.section, elapsed, 1)
      const frame6 = scene.effects.press(key6.section, elapsed, 1)
      const sprite = frame5.sprites.find((s) => s.underlay)
      const { appState } = await import("/src/app/state.ts")
      const { ssfPackage } = await import("/src/app/ssf-documents.ts")
      const { SsfStyles } = await import("/src/ssf/ssf-scene.ts")
      const { SsfMotion } = await import("/src/ssf/ssf-motion.ts")
      const styles = new SsfStyles(appState.archive, ssfPackage(), "light")
      const board = { width: preview.panelWidth, height: preview.panelHeight }
      const standalone = await SsfMotion.loadBacklightPreview(styles, board, "DayKeyBgAnimiation1")
      const standaloneRect = standalone?.(key5).press(key5.section, elapsed, 1).sprites[0]?.rect

      // Capture baseline around KEY5 center, then trigger concurrent presses on KEY5 + KEY6
      const ctx = preview.canvas.getContext("2d")
      const sx = Math.round((key5.rect.x + key5.rect.width / 2) / preview.panelWidth * preview.canvas.width)
      const sy = Math.round((key5.rect.y + key5.rect.height / 2) / preview.surfaceHeight * preview.canvas.height)
      const pixels = () => [...ctx.getImageData(sx - 8, sy - 8, 16, 16).data]
      const before = pixels()
      const realNow = Date.now
      let now = realNow()
      let after, concurrent
      Date.now = () => now
      try {
        await preview.playAnimation(key5)
        await preview.playAnimation(key6)
        now += elapsed
        await preview.draw()
        await preview.whenDrawn()
        after = pixels()
        concurrent = preview.nativePresses.length
      } finally {
        Date.now = realNow
      }
      return {
        ok: true,
        d5,
        d6,
        underlay5: frame5.sprites.filter((s) => s.underlay).length,
        underlay6: frame6.sprites.filter((s) => s.underlay).length,
        concurrent,
        scale: sprite && sprite.rect.width / sprite.visual.source[2],
        centerOffset: sprite && [sprite.rect.x + (sprite.rect.width - key5.rect.width) / 2 - key5.rect.x,
          sprite.rect.y + (sprite.rect.height - key5.rect.height) / 2 - key5.rect.y],
        rect: sprite?.rect,
        standaloneRect,
        before,
        after,
      }
    })
    assert.equal(previewReport.ok, true, previewReport.reason)
    assert.ok(previewReport.d5 >= 80 && previewReport.d6 >= 80, 'both backlight clips retain their duration')
    assert.equal(previewReport.underlay5, 1, "KEY5 emits backlight underlay sprite")
    assert.equal(previewReport.underlay6, 1, "KEY6 emits backlight underlay sprite")
    assert.equal(previewReport.scale, 0.5, "a 1080-wide SSF draws backlight frames at half their source size")
    assert.deepEqual(previewReport.centerOffset, [0, 0], "the frame stays centered over its own key")
    assert.deepEqual(previewReport.standaloneRect, previewReport.rect, "the animation player uses the same backlight geometry")
    assert.equal(previewReport.concurrent, 2, "Both KEY5 and KEY6 stay concurrently active")
    assert.ok(previewReport.before.some((v, i) => Math.abs(v - previewReport.after[i]) > 2),
      "the backlight shows through the translucent key cap")

    // 4. Verify board inspector shows 背光动效 group when no key is selected
    const boardBacklightRail = page.locator(".inspector-rail button", { hasText: "背光动效" })
    if (await boardBacklightRail.isVisible()) await boardBacklightRail.click()
    const boardHasBacklight = await page.locator("#document-fields .document-section-heading", { hasText: "背光动效" }).isVisible()
    assert.equal(boardHasBacklight, true, "Board inspector shows 背光动效 group")

    // 5. Select KEY5 and verify 背光动效 field inside 动画 group + edit & undo
    await page.evaluate(async () => {
      const { preview } = await import("/src/app/canvas-interaction.ts")
      const { populateKeyInspector } = await import("/src/app/key-inspector.ts")
      const { appState } = await import("/src/app/state.ts")
      appState.selectedKeySections = ["KEY5"]
      preview.setSelected(["KEY5"])
      populateKeyInspector()
    })
    // Switch inspector category to 动画 if single-group mode is on
    const animRailBtn = page.locator(".inspector-rail button", { hasText: "动画" })
    if (await animRailBtn.isVisible()) await animRailBtn.click()
    const backlightInput = page.locator('#document-fields input[aria-label="背光动效"]')
    await backlightInput.waitFor({ state: "visible" })
    const initialClip = await backlightInput.inputValue()
    assert.ok(initialClip.length > 0, "Selected key shows its current backlight clip")

    // Edit backlight clip name & undo
    await backlightInput.fill("DayKeyBgAnimiation2")
    await backlightInput.press("Enter")
    await backlightInput.blur()
    const editedOp = await page.evaluate(async () => (await import("/src/app/state.ts")).appState.archive.getText("op.ini"))
    assert.ok(editedOp.includes("animation_key_52=DayKeyBgAnimiation2"), "op.ini updated after editing key backlight")
    await page.evaluate(async () => (await import("/src/app/edit-history.ts")).undo())
    const restoredOp = await page.evaluate(async () => (await import("/src/app/state.ts")).appState.archive.getText("op.ini"))
    assert.ok(restoredOp.includes(`animation_key_52=${initialClip}`), "Undo restored original op.ini backlight binding")

    // 6. Open op.ini and verify visual backlight clip editor (player + 帧间隔 + 帧序列 + Chinese key labels)
    await page.evaluate(async () => {
      const { selectFile } = await import("/src/app/navigation.ts")
      selectFile("op.ini")
    })
    const clipSectionRail = page.locator(".inspector-rail button", { hasText: "浅色背光动效 1" })
    await clipSectionRail.waitFor({ state: "visible" })
    await clipSectionRail.click()
    const visibleSection = page.locator("#document-fields .ui-section", { hasText: "DayKeyBgAnimiation1" })
    await visibleSection.locator(".ui-animation-player").waitFor({ state: "visible" })
    const delayInput = visibleSection.locator('input[aria-label="帧间隔"]')
    await delayInput.waitFor({ state: "visible" })
    await delayInput.fill("35")
    await delayInput.dispatchEvent("change")
    const afterDelay = await page.evaluate(async () => (await import("/src/app/state.ts")).appState.archive.getText("op.ini"))
    assert.ok(afterDelay.includes("time_delay=35"), "Editing 帧间隔 writes time_delay to op.ini")

    // 7. Click the left workspace navigation "动画" button and verify SSF opens the shared BDS Animation Workspace
    const navAnimBtn = page.locator('[data-workspace-page="animation"]')
    await navAnimBtn.waitFor({ state: "visible" })
    assert.equal(await navAnimBtn.isDisabled(), false, "Workspace 动画 button must be enabled for SSF")
    await navAnimBtn.click()
    await page.waitForFunction(() => document.body.classList.contains("animation-workspace"), undefined, { timeout: 10_000 })
    const libOptions = page.locator("#animation-library .ui-listbox [role='option']")
    await libOptions.first().waitFor({ state: "visible" })
    const optionCount = await libOptions.count()
    assert.ok(optionCount >= 2, `Expected SSF animation items in #animation-library, got ${optionCount}`)
    await page.locator("#animation-stage .ui-animation-player").waitFor({ state: "visible" })
    // Select second animation item in the shared library and verify parameter inspector updates
    await libOptions.nth(1).click()
    await page.locator("#document-fields .ui-section").first().waitFor({ state: "visible" })

    assert.deepEqual(errors, [], `Unexpected page errors: ${errors.join("; ")}`)
    console.log("PASS: test-ssf-backlight.mjs (preview + concurrent backlight + opening + key inspector + op.ini editor + animation workspace)")
  } finally {
    await browser.close()
  }
} finally {
  await server.close()
}
