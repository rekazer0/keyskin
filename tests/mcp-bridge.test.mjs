import assert from "node:assert/strict"
import { test } from "node:test"
import { handleMcpRequest, mcpTools } from "../src/mcp-bridge.ts"

function createMockHost(overrides = {}) {
  const applied = []
  const files = new Map([
    ["light/skin/port/py_9.ini", { path: "light/skin/port/py_9.ini", syntax: "ini", text: "[PANEL]\nKEY_NUM=1\n[KEY1]\nVIEW_RECT=0,0,100,80\nBACK_STYLE=10\nFORE_STYLE=72\n" }],
    ["light/skin/port/res/default.css", { path: "light/skin/port/res/default.css", syntax: "ini", text: "[GLOBAL]\nSTYLE_NUM=72\n[STYLE10]\nNM_COLOR=222222\n[STYLE72]\nSHOW=ABC\nNM_COLOR=FFFFFF\n" }],
    ["skin.json/default/s_port/ss_1", { path: "skin.json/default/s_port/ss_1", syntax: "json", text: JSON.stringify({ ss_1: { 118: { s_1: { c_normal: "111111" } } } }, null, 2) }],
  ])
  const images = new Map([
    ["light/skin/port/res/key.png", { path: "light/skin/port/res/key.png", bytes: new Uint8Array([137, 80, 78, 71, 1, 2, 3]), slices: [{ index: 1, source: [0, 0, 4, 4] }] }],
  ])
  const state = {
    open: true,
    editing: true,
    busy: false,
    hasImageModel: true,
    theme: "light",
    orientation: "port",
    layout: "py_9.ini",
    ...overrides,
  }
  const host = {
    applied,
    state,
    files,
    images,
    projectTemplates() {
      return [{ templateId: "celadon-dew", name: "青瓷玉露", format: "bds", isDefault: true }]
    },
    async openProject(project) {
      host.opened = project
      state.open = true
      return true
    },
    snapshot() {
      if (!state.open) return undefined
      return {
        format: "bds",
        skinName: "测试皮肤",
        skinPath: "test.bds",
        theme: state.theme,
        orientation: state.orientation,
        layout: state.layout,
        availableLayouts: ["py_9.ini", "en_26.ini"],
        panelPath: `${state.theme}/skin/${state.orientation}/${state.layout}`,
        editing: state.editing,
        selectedKey: { label: "ABC", sections: ["KEY1"], values: { BACK_STYLE: "10" } },
        files: [...files.values()].map((f) => ({ ...f })),
        images: [...images.values()].map((img) => ({ ...img, bytes: img.bytes.slice() })),
        hasImageModel: state.hasImageModel,
      }
    },
    previewImage() {
      return { data: "PREVIEW_BASE64", mimeType: "image/jpeg" }
    },
    capturePreviewPng() {
      return new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])
    },
    isBusy() {
      return state.busy
    },
    switchView(view) {
      if (view.theme) state.theme = view.theme
      if (view.orientation) state.orientation = view.orientation
      if (view.layout) state.layout = view.layout
    },
    applyChanges(_scope, _snapshot, changes) {
      applied.push(...changes)
      for (const change of changes) {
        if (change.syntax === "png") {
          const prev = images.get(change.path)
          images.set(change.path, prev ? { ...prev, bytes: change.after.slice() } : { path: change.path, bytes: change.after.slice() })
        } else {
          files.set(change.path, { path: change.path, syntax: change.syntax, text: change.after })
        }
      }
    },
    async generateImage(_path, _slice, prompt, referencePng) {
      assert.ok(prompt.length > 0)
      host.lastGenerateCall = { path: _path, slice: _slice, prompt, referencePng }
      return state.generatedBytes ?? new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 9, 9, 9])
    },
  }
  return host
}

function mockImageApis(t) {
  const origCreate = globalThis.createImageBitmap
  const origCanvas = globalThis.OffscreenCanvas
  globalThis.createImageBitmap = async () => ({ width: 4, height: 4, close() {} })
  globalThis.OffscreenCanvas = class {
    constructor(width, height) { this.width = width; this.height = height }
    getContext() {
      const data = new Uint8ClampedArray(this.width * this.height * 4)
      for (let i = 0; i < data.length; i += 4) { data[i] = 20; data[i + 1] = 100; data[i + 2] = 220; data[i + 3] = 255 }
      return {
        globalCompositeOperation: "source-over",
        drawImage() {},
        clearRect() {},
        getImageData: () => ({ data }),
        putImageData() {},
      }
    }
    async convertToBlob() { return new Blob([new Uint8Array([137, 80, 78, 71, 42])]) }
  }
  t.after(() => {
    globalThis.createImageBitmap = origCreate
    globalThis.OffscreenCanvas = origCanvas
  })
}

test("tools/list respects allowWrite and host generateImage capability even without an open skin", async () => {
  const host = createMockHost({ open: false, hasImageModel: false })
  const ro = await handleMcpRequest({ requestId: "1", method: "tools/list", params: {}, allowWrite: false, defaultScope: "panel" }, host)
  assert.equal(ro.ok, true)
  const roNames = ro.result.tools.map((t) => t.name)
  assert.ok(roNames.includes("get_skin_context"))
  assert.ok(roNames.includes("list_project_templates"))
  assert.ok(!roNames.includes("create_project"))
  assert.ok(!roNames.includes("import_skin"))
  assert.ok(roNames.includes("list_ini_sections"))
  assert.ok(!roNames.includes("set_ini_value"))
  assert.ok(!roNames.includes("paint_image"))
  assert.ok(!roNames.includes("generate_image"))

  const rw = await handleMcpRequest({ requestId: "2", method: "tools/list", params: {}, allowWrite: true, defaultScope: "panel" }, host)
  const rwNames = rw.result.tools.map((t) => t.name)
  assert.ok(rwNames.includes("create_project"))
  assert.ok(rwNames.includes("import_skin"))
  assert.ok(rwNames.includes("set_ini_values"))
  assert.ok(rwNames.includes("paint_image"))
  assert.ok(rwNames.includes("generate_image"))

  const noGenHost = { ...host, generateImage: undefined }
  const rwNoGen = await handleMcpRequest({ requestId: "3", method: "tools/list", params: {}, allowWrite: true, defaultScope: "panel" }, noGenHost)
  assert.ok(!rwNoGen.result.tools.some((t) => t.name === "generate_image"))
  assert.ok(!mcpTools(true, false).some((t) => t.name === "generate_image"))
  assert.ok(mcpTools(true, true).some((t) => t.name === "generate_image"))
})

function callProjectTool(host, name, args = {}, allowWrite = true) {
  return handleMcpRequest({
    requestId: "project", method: "tools/call", params: { name, arguments: args }, allowWrite, defaultScope: "panel",
  }, host).then(response => {
    assert.equal(response.ok, true)
    return response.result
  })
}

test("empty editor asks the user to choose a template or upload, without selecting for them", async () => {
  const host = createMockHost({ open: false })
  for (const name of ["get_skin_context", "get_skin_skill", "get_skin_preview", "create_project"]) {
    const result = await callProjectTool(host, name)
    assert.equal(result.isError, true)
    assert.match(result.content[0].text, /选择一个内置皮肤.*自行上传/)
    assert.match(result.content[0].text, /青瓷玉露/)
  }
  const prompt = await handleMcpRequest({
    requestId: "prompt", method: "prompts/get", params: { name: "design-skin" }, allowWrite: true, defaultScope: "panel",
  }, host)
  assert.match(prompt.result.messages[0].content.text, /等待用户选择/)
  const readOnly = await callProjectTool(host, "get_skin_context", {}, false)
  assert.doesNotMatch(readOnly.content[0].text, /create_project|import_skin/)
  const list = await callProjectTool(host, "list_project_templates", {}, false)
  assert.deepEqual(JSON.parse(list.content[0].text).templates, host.projectTemplates())
  assert.equal(host.opened, undefined)
})

test("project tools support named templates, native paths, uploads and picker from a cold start", async () => {
  for (const [name, args, expected] of [
    ["create_project", { templateId: "celadon-dew", name: "春雨" }, { templateId: "celadon-dew", name: "春雨" }],
    ["import_skin", { path: "/Users/test/春雨.bds" }, { path: "/Users/test/春雨.bds" }],
    ["import_skin", { path: "D:\\test\\demo.MSSF" }, { path: "D:\\test\\demo.MSSF" }],
    ["import_skin", { fileName: "春雨.bds", skinBase64: "data:application/octet-stream;base64,UEs=" }, { fileName: "春雨.bds", bytes: new Uint8Array([80, 75]) }],
    ["import_skin", {}, { picker: true }],
  ]) {
    const host = createMockHost({ open: false })
    const result = await callProjectTool(host, name, { ...args, scope: "project" })
    assert.deepEqual(host.opened, expected)
    assert.equal(result.isError, undefined)
    const context = JSON.parse(result.content[0].text)
    assert.equal(context.scope, "project")
    assert.equal(context.skinName, "测试皮肤")
  }
})

test("project tools reject invalid requests and preserve cancellation and file errors", async () => {
  const host = createMockHost()
  for (const args of [{ templateId: "official-sogou" }, { templateId: "celadon-dew", name: "../test" }]) {
    assert.equal((await callProjectTool(host, "create_project", args)).isError, true)
  }
  for (const args of [
    { path: "../test.bds" }, { path: "/a/../b.bds" }, { path: "https://example.org/demo.bds" }, { path: "/a/config.json" },
    { path: "/a/test.bds", skinBase64: "UEs=" }, { fileName: "../a.bda", skinBase64: "UEs=" },
    { fileName: "a.bds", skinBase64: "!" }, { fileName: "a.bds" }, { skinBase64: "UEs=" }, { typo: 1 }, null,
  ]) assert.equal((await callProjectTool(host, "import_skin", args)).isError, true)
  for (const name of ["create_project", "import_skin"]) {
    const args = name === "create_project" ? { templateId: "celadon-dew" } : {}
    assert.match((await callProjectTool(host, name, args, false)).content[0].text, /只读/)
    host.state.busy = true
    assert.match((await callProjectTool(host, name, args)).content[0].text, /正在运行中/)
    host.state.busy = false
    host.state.editing = false
    assert.match((await callProjectTool(host, name, args)).content[0].text, /预览模式/)
    host.state.editing = true
  }
  assert.equal(host.opened, undefined)
  host.openProject = async () => false
  const cancelled = await callProjectTool(host, "import_skin")
  assert.equal(cancelled.isError, true)
  assert.match(cancelled.content[0].text, /已取消/)
  host.openProject = async () => { throw new Error("解析失败 /Users/test/example.bds") }
  const failed = await callProjectTool(host, "import_skin")
  assert.equal(failed.isError, true)
  assert.match(failed.content[0].text, /解析失败/)
  assert.doesNotMatch(failed.content[0].text, /Users/)
})

test("read tools, resources, prompts, and switch_view work end-to-end", async () => {
  const host = createMockHost()
  const ctx = await handleMcpRequest({ requestId: "1", method: "tools/call", params: { name: "get_skin_context", arguments: {} }, allowWrite: true, defaultScope: "panel" }, host)
  assert.equal(ctx.ok, true)
  const parsed = JSON.parse(ctx.result.content[0].text)
  assert.equal(parsed.format, "bds")
  assert.equal(parsed.files.length, 3)

  const sections = await handleMcpRequest({ requestId: "2", method: "tools/call", params: { name: "list_ini_sections", arguments: { path: "light/skin/port/res/default.css", prefix: "STYLE" } }, allowWrite: true, defaultScope: "panel" }, host)
  assert.deepEqual(JSON.parse(sections.result.content[0].text).sections, ["STYLE10", "STYLE72"])

  const jsonKeys = await handleMcpRequest({ requestId: "2b", method: "tools/call", params: { name: "list_json_keys", arguments: { path: "skin.json/default/s_port/ss_1", pointer: "ss_1" } }, allowWrite: true, defaultScope: "panel" }, host)
  assert.deepEqual(JSON.parse(jsonKeys.result.content[0].text).keys, ["118"])

  const preview = await handleMcpRequest({ requestId: "3", method: "tools/call", params: { name: "get_skin_preview", arguments: {} }, allowWrite: true, defaultScope: "panel" }, host)
  assert.equal(preview.result.content[1].type, "image")
  assert.equal(preview.result.content[1].data, "PREVIEW_BASE64")

  const switched = await handleMcpRequest({ requestId: "4", method: "tools/call", params: { name: "switch_view", arguments: { theme: "dark", layout: "en_26.ini" } }, allowWrite: true, defaultScope: "panel" }, host)
  assert.equal(JSON.parse(switched.result.content[0].text).theme, "dark")
  assert.equal(host.state.layout, "en_26.ini")

  const resList = await handleMcpRequest({ requestId: "5", method: "resources/list", params: {}, allowWrite: true, defaultScope: "panel" }, host)
  assert.equal(resList.result.resources.length, 3)

  const skillRes = await handleMcpRequest({ requestId: "6", method: "resources/read", params: { uri: "keyskin://skin/skill" }, allowWrite: true, defaultScope: "panel" }, host)
  assert.match(skillRes.result.contents[0].text, /BDI\/BDS/)

  const promptRes = await handleMcpRequest({ requestId: "7", method: "prompts/get", params: { name: "design-skin", arguments: { goal: "赛博霓虹风格" } }, allowWrite: true, defaultScope: "panel" }, host)
  assert.match(promptRes.result.messages[0].content.text, /赛博霓虹风格/)
})

test("INI, JSON, and image write tools apply validated changes and enforce guardrails", async (t) => {
  mockImageApis(t)
  const host = createMockHost()

  // INI batch update
  const iniEdit = await handleMcpRequest({
    requestId: "w1",
    method: "tools/call",
    params: {
      name: "set_ini_values",
      arguments: {
        path: "light/skin/port/res/default.css",
        changes: [
          { section: "STYLE10", key: "NM_COLOR", value: "102030" },
          { section: "STYLE72", key: "SHOW", value: "键设" },
        ],
      },
    },
    allowWrite: true,
    defaultScope: "panel",
  }, host)
  assert.equal(iniEdit.result.isError, undefined)
  assert.match(host.files.get("light/skin/port/res/default.css").text, /SHOW=键设/)

  // JSON update
  const jsonEdit = await handleMcpRequest({
    requestId: "w2",
    method: "tools/call",
    params: {
      name: "set_json_value",
      arguments: {
        path: "skin.json/default/s_port/ss_1",
        pointer: "ss_1/118/s_1/c_normal",
        valueJson: '"FF5500"',
      },
    },
    allowWrite: true,
    defaultScope: "panel",
  }, host)
  assert.equal(jsonEdit.result.isError, undefined)
  assert.match(host.files.get("skin.json/default/s_port/ss_1").text, /FF5500/)

  // Recolor image & paint_image & generate_image
  const recolor = await handleMcpRequest({
    requestId: "w3",
    method: "tools/call",
    params: { name: "recolor_image", arguments: { path: "light/skin/port/res/key.png", slice: 1, color: "FF6B9D" } },
    allowWrite: true,
    defaultScope: "panel",
  }, host)
  assert.equal(recolor.result.isError, undefined)
  assert.equal(JSON.parse(recolor.result.content[0].text).applied, true)

  const paint = await handleMcpRequest({
    requestId: "w4",
    method: "tools/call",
    params: { name: "paint_image", arguments: { path: "light/skin/port/res/key.png", slice: 1, pngBase64: "data:image/png;base64,iVBORw0KGgo=", keepShape: true } },
    allowWrite: true,
    defaultScope: "panel",
  }, host)
  assert.equal(paint.result.isError, undefined)
  assert.equal(JSON.parse(paint.result.content[0].text).painted, true)

  const gen = await handleMcpRequest({
    requestId: "w5",
    method: "tools/call",
    params: { name: "generate_image", arguments: { path: "light/skin/port/res/key.png", slice: 1, prompt: "matte porcelain keycap" } },
    allowWrite: true,
    defaultScope: "panel",
  }, host)
  assert.equal(gen.result.isError, undefined)
  assert.equal(JSON.parse(gen.result.content[0].text).painted, true)
  assert.equal(gen.result.content[1].type, "image")
  assert.ok(host.lastGenerateCall.referencePng, "passes existing slice as reference by default")

  // generate_image with useReference: false omits reference
  const genNoRef = await handleMcpRequest({
    requestId: "w5b",
    method: "tools/call",
    params: { name: "generate_image", arguments: { path: "light/skin/port/res/key.png", slice: 1, prompt: "minimalist keycap", useReference: false } },
    allowWrite: true,
    defaultScope: "panel",
  }, host)
  assert.equal(genNoRef.result.isError, undefined)
  assert.equal(host.lastGenerateCall.referencePng, undefined)

  // generate_image to a NEW path creates a PNG asset (even if image model returns JPEG bytes)
  host.state.generatedBytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16])
  const genNew = await handleMcpRequest({
    requestId: "w5c",
    method: "tools/call",
    params: { name: "generate_image", arguments: { path: "light/skin/res/generated_bg.png", prompt: "celadon gradient background" } },
    allowWrite: true,
    defaultScope: "panel",
  }, host)
  assert.equal(genNew.result.isError, undefined)
  const genNewMeta = JSON.parse(genNew.result.content[0].text)
  assert.equal(genNewMeta.created, true)
  assert.equal(genNewMeta.applied, true)
  assert.equal(genNew.result.content[1].type, "image")
  assert.ok(host.images.has("light/skin/res/generated_bg.png"))

  // Standalone generate_image without path works even when no skin is open
  host.state.open = false
  const genStandalone = await handleMcpRequest({
    requestId: "w5d",
    method: "tools/call",
    params: { name: "generate_image", arguments: { prompt: "sakura blossom icon" } },
    allowWrite: true,
    defaultScope: "panel",
  }, host)
  host.state.open = true
  host.state.generatedBytes = undefined
  assert.equal(genStandalone.result.isError, undefined)
  assert.equal(JSON.parse(genStandalone.result.content[0].text).generated, true)
  assert.equal(genStandalone.result.content[1].type, "image")
  assert.equal(genStandalone.result.content[1].mimeType, "image/jpeg")

  // Create anim.ini, preview_animation, create_image, and create_sound
  const createdAnim = await handleMcpRequest({
    requestId: "w6",
    method: "tools/call",
    params: { name: "create_project_file", arguments: { path: "light/skin/res/anim.ini", text: "[GLOBAL]\nANIM_NUM=1\n[ANIM1]\nCATEGORY=0\nTYPE=3\nFROM=100,100\nTO=94,94\nDURATION=120\n" } },
    allowWrite: true,
    defaultScope: "panel",
  }, host)
  assert.equal(createdAnim.result.isError, undefined)
  const animPreview = await handleMcpRequest({
    requestId: "w7",
    method: "tools/call",
    params: { name: "preview_animation", arguments: { path: "light/skin/res/anim.ini", section: "ANIM1" } },
    allowWrite: true,
    defaultScope: "panel",
  }, host)
  assert.equal(animPreview.result.isError, undefined)
  assert.equal(JSON.parse(animPreview.result.content[0].text).duration, 120)

  const createdImg = await handleMcpRequest({
    requestId: "w8",
    method: "tools/call",
    params: { name: "create_image", arguments: { path: "light/skin/res/dew.png", pngBase64: "iVBORw0KGgo=" } },
    allowWrite: true,
    defaultScope: "panel",
  }, host)
  assert.equal(createdImg.result.isError, undefined)

  // Valid minimal RIFF/WAVE header (16 bytes)
  const wavBase64 = Buffer.from("RIFF\x08\x00\x00\x00WAVEfmt ", "binary").toString("base64")
  const createdSound = await handleMcpRequest({
    requestId: "w9",
    method: "tools/call",
    params: { name: "create_sound", arguments: { path: "light/skin/res/tap.wav", audioBase64: wavBase64 } },
    allowWrite: true,
    defaultScope: "panel",
  }, host)
  assert.equal(createdSound.result.isError, undefined)
  assert.equal(JSON.parse(createdSound.result.content[0].text).created, true)

  const updatedDemo = await handleMcpRequest({
    requestId: "w10",
    method: "tools/call",
    params: { name: "update_skin_preview", arguments: {} },
    allowWrite: true,
    defaultScope: "panel",
  }, host)
  assert.equal(updatedDemo.result.isError, undefined)
  assert.equal(JSON.parse(updatedDemo.result.content[0].text).path, "demo.png")

  // Guardrails: read-only mode
  const roBlocked = await handleMcpRequest({
    requestId: "g1",
    method: "tools/call",
    params: { name: "set_ini_value", arguments: { path: "light/skin/port/res/default.css", section: "STYLE10", key: "NM_COLOR", value: "000000" } },
    allowWrite: false,
    defaultScope: "panel",
  }, host)
  assert.equal(roBlocked.result.isError, true)
  assert.match(roBlocked.result.content[0].text, /只读模式/)

  // Guardrails: preview-only mode
  host.state.editing = false
  const previewBlocked = await handleMcpRequest({
    requestId: "g2",
    method: "tools/call",
    params: { name: "set_ini_value", arguments: { path: "light/skin/port/res/default.css", section: "STYLE10", key: "NM_COLOR", value: "000000" } },
    allowWrite: true,
    defaultScope: "panel",
  }, host)
  assert.equal(previewBlocked.result.isError, true)
  assert.match(previewBlocked.result.content[0].text, /交互预览模式/)

  // Guardrails: busy AI design
  host.state.editing = true
  host.state.busy = true
  const busyBlocked = await handleMcpRequest({
    requestId: "g3",
    method: "tools/call",
    params: { name: "set_ini_value", arguments: { path: "light/skin/port/res/default.css", section: "STYLE10", key: "NM_COLOR", value: "000000" } },
    allowWrite: true,
    defaultScope: "panel",
  }, host)
  assert.equal(busyBlocked.result.isError, true)
  assert.match(busyBlocked.result.content[0].text, /正在运行中/)

  // Guardrails: no open skin
  host.state.open = false
  const noSkin = await handleMcpRequest({
    requestId: "g4",
    method: "tools/call",
    params: { name: "get_skin_context", arguments: {} },
    allowWrite: true,
    defaultScope: "panel",
  }, host)
  assert.equal(noSkin.result.isError, true)
  assert.match(noSkin.result.content[0].text, /未打开任何皮肤/)
})

test("validate_skin reports Info.txt overflow, .til INNER_RECT errors, and Android toolbar activation issues", async () => {
  const host = createMockHost()
  host.files.set("Info.txt", {
    path: "Info.txt",
    syntax: "ini",
    text: `Name=测试皮肤.bds\r\nDescription=${"粉樱少女心动效皮肤说明".repeat(6)}\r\n`,
  })
  host.files.set("light/skin/port/gen.ini", {
    path: "light/skin/port/gen.ini",
    syntax: "ini",
    text: "[PANEL]\nSIZE=1080,585\n",
  })
  host.files.set("light/skin/res/space.til", {
    path: "light/skin/res/space.til",
    syntax: "ini",
    text: "[GLOBAL]\nTILE_NUM=2\n[IMG1]\nSOURCE_RECT=0,0,128,86\n[IMG2]\nSOURCE_RECT=0,86,128,86\nINNER_RECT=40,36,48,14\n",
  })
  host.files.set("light/skin/res/logo/pop_menu_icons.til", {
    path: "light/skin/res/logo/pop_menu_icons.til",
    syntax: "ini",
    text: "[GLOBAL]\nTILE_NUM=67\n[IMG25]\nSOURCE_RECT=0,0,72,72\n[IMG67]\nSOURCE_RECT=72,0,72,72\n",
  })
  host.images.set("light/skin/res/logo/pop_menu_icons.png", {
    path: "light/skin/res/logo/pop_menu_icons.png",
    bytes: new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 144, 0, 0, 0, 72]),
  })

  const res = await handleMcpRequest({
    requestId: "v1",
    method: "tools/call",
    params: { name: "validate_skin", arguments: { scope: "project" } },
    allowWrite: false,
    defaultScope: "project",
  }, host)
  assert.equal(res.ok, true)
  const report = JSON.parse(res.result.content[0].text)
  assert.equal(report.ok, false)
  const errorCodes = new Set(report.errors.map((item) => item.code))
  assert.ok(errorCodes.has("info_line_too_long"))
  assert.ok(errorCodes.has("til_inner_rect_outside_source"))
  assert.ok(errorCodes.has("toolbar_tile_num_too_small"))
  assert.ok(errorCodes.has("toolbar_missing_gen_logo"))
  assert.ok(report.warnings.some((item) => item.code === "info_name_extension"))

  // Fix every reported error and verify validate_skin passes cleanly
  host.files.set("Info.txt", { path: "Info.txt", syntax: "ini", text: "Name=测试皮肤\r\nStyle=default\r\n" })
  host.files.set("light/skin/port/gen.ini", { path: "light/skin/port/gen.ini", syntax: "ini", text: "[PANEL]\nSIZE=1080,585\n[LOGO]\nLAYOUT_NAME=logo\n" })
  host.files.set("light/skin/port/logo.ini", { path: "light/skin/port/logo.ini", syntax: "ini", text: "[GLOBAL]\nICON_NUM=1\nVERSION=1\n[PANEL]\nBACK_STYLE=10\n" })
  host.files.set("light/skin/res/space.til", { path: "light/skin/res/space.til", syntax: "ini", text: "[GLOBAL]\nTILE_NUM=2\n[IMG1]\nSOURCE_RECT=0,0,128,86\n[IMG2]\nSOURCE_RECT=0,86,128,86\nINNER_RECT=40,122,48,14\n" })
  host.files.set("light/skin/res/logo/pop_menu_icons.til", { path: "light/skin/res/logo/pop_menu_icons.til", syntax: "ini", text: "[GLOBAL]\nUSE_ALPHA=1\nTILE_NUM=68\n[IMG25]\nSOURCE_RECT=0,0,72,72\n[IMG67]\nSOURCE_RECT=72,0,72,72\n" })

  const clean = await handleMcpRequest({
    requestId: "v2",
    method: "tools/call",
    params: { name: "validate_skin", arguments: { scope: "project" } },
    allowWrite: false,
    defaultScope: "project",
  }, host)
  const cleanReport = JSON.parse(clean.result.content[0].text)
  assert.equal(cleanReport.ok, true)
  assert.deepEqual(cleanReport.errors, [])
})

test("MCP responses explicitly identify the connected KeySkin application instance", async () => {
  const instance = {
    instanceId: "ks-4242-abc123",
    appName: "键设 KeySkin",
    version: "2.10.162",
    mode: "dev",
    pid: 4242,
    executablePath: "/Users/dev/bdi-edit/src-tauri/target/debug/keyskin",
    endpoint: "http://127.0.0.1:23579/mcp",
    port: 23579,
    label: "键设 KeySkin v2.10.162（开发版 · PID 4242）",
  }
  const host = createMockHost({ open: false })
  host.appInstance = () => ({ webviewOrigin: "http://localhost:1420", windowTitle: "键设 KeySkin v2.10.162" })

  const emptyCtx = await handleMcpRequest({
    requestId: "inst-1",
    method: "tools/call",
    params: { name: "get_skin_context", arguments: {} },
    allowWrite: true,
    defaultScope: "project",
    instance,
  }, host)
  assert.equal(emptyCtx.ok, true)
  assert.equal(emptyCtx.result.isError, true)
  assert.match(emptyCtx.result.content[0].text, /当前连接实例：键设 KeySkin v2\.10\.162（开发版 · PID 4242）/)
  assert.match(emptyCtx.result.content[0].text, /http:\/\/127\.0\.0\.1:23579\/mcp/)
  assert.match(emptyCtx.result.content[0].text, /http:\/\/localhost:1420/)

  const templates = await handleMcpRequest({
    requestId: "inst-2",
    method: "tools/call",
    params: { name: "list_project_templates", arguments: {} },
    allowWrite: false,
    defaultScope: "project",
    instance,
  }, host)
  const templatesPayload = JSON.parse(templates.result.content[0].text)
  assert.equal(templatesPayload.appInstance.instanceId, instance.instanceId)
  assert.equal(templatesPayload.appInstance.webviewOrigin, "http://localhost:1420")
  assert.equal(templatesPayload.appInstance.windowTitle, "键设 KeySkin v2.10.162")

  host.state.open = true
  const openCtx = await handleMcpRequest({
    requestId: "inst-3",
    method: "tools/call",
    params: { name: "get_skin_context", arguments: {} },
    allowWrite: true,
    defaultScope: "project",
    instance,
  }, host)
  const openPayload = JSON.parse(openCtx.result.content[0].text)
  assert.equal(openPayload.appInstance.instanceId, instance.instanceId)
  assert.equal(openPayload.appInstance.pid, 4242)

  const preview = await handleMcpRequest({
    requestId: "inst-4",
    method: "tools/call",
    params: { name: "get_skin_preview", arguments: {} },
    allowWrite: true,
    defaultScope: "project",
    instance,
  }, host)
  const previewMeta = JSON.parse(preview.result.content[0].text)
  assert.equal(previewMeta.appInstance.instanceId, instance.instanceId)

  const resourceCtx = await handleMcpRequest({
    requestId: "inst-5",
    method: "resources/read",
    params: { uri: "keyskin://skin/context" },
    allowWrite: true,
    defaultScope: "project",
    instance,
  }, host)
  const resourcePayload = JSON.parse(resourceCtx.result.contents[0].text)
  assert.equal(resourcePayload.appInstance.instanceId, instance.instanceId)
})

test("switch_view supports skinState switching and preview/capture await async rendering", async () => {
  const host = createMockHost()
  let previewWaited = false
  let captureWaited = false
  host.switchView = async (view) => {
    if (view.theme) host.state.theme = view.theme
    if (view.orientation) host.state.orientation = view.orientation
    if (view.layout) host.state.layout = view.layout
    if (view.state !== undefined) host.state.skinState = view.state === 0 ? undefined : view.state
  }
  const origSnapshot = host.snapshot.bind(host)
  host.snapshot = (scope) => {
    const snap = origSnapshot(scope)
    return snap ? { ...snap, skinState: host.state.skinState } : undefined
  }
  host.previewImage = async () => {
    await Promise.resolve()
    previewWaited = true
    return { data: "ASYNC_PREVIEW", mimeType: "image/jpeg" }
  }
  host.capturePreviewPng = async () => {
    await Promise.resolve()
    captureWaited = true
    return new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 7])
  }

  const switched = await handleMcpRequest({
    requestId: "sv-1",
    method: "tools/call",
    params: { name: "switch_view", arguments: { layout: "en_26.ini", state: 34 } },
    allowWrite: true,
    defaultScope: "project",
  }, host)
  assert.equal(switched.result.isError, undefined)
  assert.equal(JSON.parse(switched.result.content[0].text).skinState, 34)

  const preview = await handleMcpRequest({
    requestId: "sv-2",
    method: "tools/call",
    params: { name: "get_skin_preview", arguments: {} },
    allowWrite: true,
    defaultScope: "project",
  }, host)
  assert.equal(previewWaited, true)
  assert.equal(JSON.parse(preview.result.content[0].text).skinState, 34)
  assert.equal(preview.result.content[1].data, "ASYNC_PREVIEW")

  const reset = await handleMcpRequest({
    requestId: "sv-3",
    method: "tools/call",
    params: { name: "switch_view", arguments: { state: 0 } },
    allowWrite: true,
    defaultScope: "project",
  }, host)
  assert.equal(JSON.parse(reset.result.content[0].text).skinState, undefined)

  const invalid = await handleMcpRequest({
    requestId: "sv-4",
    method: "tools/call",
    params: { name: "switch_view", arguments: { state: 200 } },
    allowWrite: true,
    defaultScope: "project",
  }, host)
  assert.equal(invalid.result.isError, true)

  const demo = await handleMcpRequest({
    requestId: "sv-5",
    method: "tools/call",
    params: { name: "update_skin_preview", arguments: {} },
    allowWrite: true,
    defaultScope: "project",
  }, host)
  assert.equal(demo.result.isError, undefined)
  assert.equal(captureWaited, true)
})

test("validate_skin detects gen.ini OFFSET_NUM overflow, STAT_STYLE/TIP shadowing, and BDS cross-key Z-order occlusion", async () => {
  const host = createMockHost()
  host.files.set("light/skin/port/gen.ini", {
    path: "light/skin/port/gen.ini",
    syntax: "ini",
    text: "[PANEL]\nSIZE=1080,585\nOFFSET_NUM=10\n[OFFSET125]\nPOS=116,-71\n",
  })
  host.files.set("light/skin/res/stickers.til", {
    path: "light/skin/res/stickers.til",
    syntax: "ini",
    text: "[GLOBAL]\nUSE_ALPHA=1\nTILE_NUM=2\n[IMG1]\nSOURCE_RECT=0,0,80,80\n[IMG2]\nSOURCE_RECT=80,0,65,65\n",
  })
  host.files.set("light/skin/port/res/default.css", {
    path: "light/skin/port/res/default.css",
    syntax: "ini",
    text: [
      "[GLOBAL]", "STYLE_NUM=820",
      "[STYLE118]", "NM_COLOR=FFFFFF",
      "[STYLE414]", "NM_COLOR=FF4444",
      "[STYLE801]", "NM_IMG=stickers,1",
      "[STYLE804]", "NM_IMG=stickers,2",
      "[STYLE812]", "NM_COLOR=FFE066",
      "[STYLE816]", "NM_COLOR=FF5566",
    ].join("\n"),
  })
  host.files.set("light/skin/port/py_9.ini", {
    path: "light/skin/port/py_9.ini",
    syntax: "ini",
    text: [
      "[PANEL]", "KEY_NUM=4",
      "[KEY6]", "VIEW_RECT=663,145,230,136", "BACK_STYLE=118", "FORE_STYLE=804", "POS_TYPE=125",
      "[KEY10]", "VIEW_RECT=362,434,356,136", "BACK_STYLE=812", "FORE_STYLE=512,503,801", "STAT_STYLE=S34_7|S36_8|S37_9",
      "[KEY11]", "VIEW_RECT=901,1,167,135", "BACK_STYLE=118",
      "[KEY12]", "VIEW_RECT=901,290,167,280", "BACK_STYLE=816", "STAT_STYLE=S17_1|S21_4",
      "[KEY17]", "VIEW_RECT=901,145,167,136", "BACK_STYLE=118",
      "[TIP1]", "BACK_STYLE=414",
      "[TIP4]", "BACK_STYLE=414",
      "[TIP7]", "BACK_STYLE=118", "FORE_STYLE=512",
      "[TIP8]", "BACK_STYLE=118", "FORE_STYLE=512,503",
      "[TIP9]", "BACK_STYLE=118", "FORE_STYLE=512",
    ].join("\n"),
  })

  const res = await handleMcpRequest({
    requestId: "v3",
    method: "tools/call",
    params: { name: "validate_skin", arguments: { scope: "project" } },
    allowWrite: false,
    defaultScope: "project",
  }, host)
  const report = JSON.parse(res.result.content[0].text)
  assert.equal(report.ok, false)
  assert.ok(report.errors.some((item) => item.code === "gen_offset_num_too_small"))
  const tipWarnings = report.warnings.filter((item) => item.code === "stat_style_tip_shadows_key")
  assert.equal(tipWarnings.length, 3, "reports space BACK_STYLE, space FORE_STYLE STYLE801, and enter BACK_STYLE shadowing")
  const occWarnings = report.warnings.filter((item) => item.code === "cross_key_fore_occluded")
  assert.equal(occWarnings.length, 1)
  assert.match(occWarnings[0].message, /KEY6.*STYLE804.*KEY11.*KEY17/)

  // Verify get_skin_skill documents STAT_STYLE/TIP sync, cross-key Z-order, OFFSET_NUM, and author/metadata rules across formats
  for (const [format, patterns] of [
    ["bds", [/S34\/S36\/S37/, /跨键前景/, /OFFSET_NUM/, /Author/, /严禁遗留内置模板原作者/]],
    ["bda", [/Info\.txt/, /Author/, /模板原作者/]],
    ["ssf", [/phoneTheme\.ini/, /skin_author/, /skin_name/, /模板原作者/]],
    ["sxi", [/skin\.json\/info/, /author/, /description/, /模板原作者/]],
  ]) {
    const skill = await handleMcpRequest({
      requestId: `sk-${format}`,
      method: "tools/call",
      params: { name: "get_skin_skill", arguments: { format } },
      allowWrite: false,
      defaultScope: "project",
    }, host)
    const text = skill.result.content[0].text
    for (const pattern of patterns) assert.match(text, pattern, `${format} skill matches ${pattern}`)
  }
})

test("get_skin_context exposes skinAuthor and validate_skin checks author/name metadata across formats", async () => {
  const host = createMockHost()
  const origSnap = host.snapshot.bind(host)
  host.snapshot = (scope) => {
    const snap = origSnap(scope)
    return snap ? { ...snap, skinAuthor: "测试作者" } : undefined
  }
  const ctx = await handleMcpRequest({
    requestId: "meta-1",
    method: "tools/call",
    params: { name: "get_skin_context", arguments: {} },
    allowWrite: false,
    defaultScope: "project",
  }, host)
  assert.equal(JSON.parse(ctx.result.content[0].text).skinAuthor, "测试作者")

  // BDI/BDS: missing Author + mismatched light/skin/Info.txt
  host.files.set("Info.txt", { path: "Info.txt", syntax: "ini", text: "Name=云朵口袋\r\n" })
  host.files.set("light/skin/Info.txt", { path: "light/skin/Info.txt", syntax: "ini", text: "Name=原模板\r\nAuthor=模板作者\r\n" })
  const bdsRes = await handleMcpRequest({
    requestId: "meta-2",
    method: "tools/call",
    params: { name: "validate_skin", arguments: { scope: "project" } },
    allowWrite: false,
    defaultScope: "project",
  }, host)
  const bdsCodes = new Set(JSON.parse(bdsRes.result.content[0].text).warnings.map((w) => w.code))
  assert.ok(bdsCodes.has("info_missing_author"))
  assert.ok(bdsCodes.has("info_theme_mismatch"))

  // SSF: missing skin_author
  const ssfHost = createMockHost()
  const ssfOrig = ssfHost.snapshot.bind(ssfHost)
  ssfHost.snapshot = (scope) => ({ ...ssfOrig(scope), format: "ssf" })
  ssfHost.files.set("phoneTheme.ini", { path: "phoneTheme.ini", syntax: "ini", text: "[General]\nskin_name=测试搜狗\n" })
  const ssfRes = await handleMcpRequest({
    requestId: "meta-3",
    method: "tools/call",
    params: { name: "validate_skin", arguments: { scope: "project" } },
    allowWrite: false,
    defaultScope: "project",
  }, ssfHost)
  assert.ok(JSON.parse(ssfRes.result.content[0].text).warnings.some((w) => w.code === "info_missing_author"))

  // SXI: missing author in skin.json/info
  const sxiHost = createMockHost()
  const sxiOrig = sxiHost.snapshot.bind(sxiHost)
  sxiHost.snapshot = (scope) => ({ ...sxiOrig(scope), format: "sxi" })
  sxiHost.files.set("skin.json/info", { path: "skin.json/info", syntax: "json", text: JSON.stringify({ name: "测试手心", author: "" }) })
  const sxiRes = await handleMcpRequest({
    requestId: "meta-4",
    method: "tools/call",
    params: { name: "validate_skin", arguments: { scope: "project" } },
    allowWrite: false,
    defaultScope: "project",
  }, sxiHost)
  assert.ok(JSON.parse(sxiRes.result.content[0].text).warnings.some((w) => w.code === "info_missing_author"))
})

test("image tools accept local filePath and referenceFilePath with validation", async (t) => {
  mockImageApis(t)
  const readCalls = []
  const pngBytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3])
  const jpgBytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16])
  const host = createMockHost()
  host.readLocalImage = async (filePath) => {
    readCalls.push(filePath)
    return /\.jpe?g$/i.test(filePath) ? jpgBytes : pngBytes
  }

  // Schema exposes filePath / referenceFilePath and makes pngBase64 optional
  const tools = new Map(mcpTools(true, true).map((tool) => [tool.name, tool]))
  assert.deepEqual(tools.get("paint_image").inputSchema.required, ["path"])
  assert.ok(tools.get("paint_image").inputSchema.properties.filePath)
  assert.deepEqual(tools.get("create_image").inputSchema.required, ["path"])
  assert.ok(tools.get("create_image").inputSchema.properties.filePath)
  assert.ok(tools.get("update_skin_preview").inputSchema.properties.filePath)
  assert.ok(tools.get("generate_image").inputSchema.properties.referenceFilePath)

  // paint_image via POSIX filePath
  const painted = await callProjectTool(host, "paint_image", {
    path: "light/skin/port/res/key.png",
    slice: 1,
    filePath: "/Users/test/generated/key.png",
    keepShape: false,
  })
  assert.equal(painted.isError, undefined)
  assert.equal(JSON.parse(painted.content[0].text).painted, true)
  assert.equal(readCalls.at(-1), "/Users/test/generated/key.png")

  // create_image via Windows JPEG filePath (transcoded to PNG)
  const created = await callProjectTool(host, "create_image", {
    path: "light/skin/res/banner.png",
    filePath: "D:\\art\\banner.JPG",
  })
  assert.equal(created.isError, undefined)
  assert.equal(JSON.parse(created.content[0].text).created, true)
  assert.equal(readCalls.at(-1), "D:\\art\\banner.JPG")
  assert.ok(host.images.has("light/skin/res/banner.png"))

  // update_skin_preview via JPEG filePath (transcoded to PNG)
  const updatedPreview = await callProjectTool(host, "update_skin_preview", {
    filePath: "/tmp/preview.jpeg",
  })
  assert.equal(updatedPreview.isError, undefined)
  assert.equal(JSON.parse(updatedPreview.content[0].text).path, "demo.png")
  assert.deepEqual(host.images.get("demo.png").bytes.slice(0, 4), new Uint8Array([137, 80, 78, 71]))

  // generate_image with referenceFilePath (both standalone and targeting a path)
  const genWithRef = await callProjectTool(host, "generate_image", {
    path: "light/skin/port/res/key.png",
    slice: 1,
    prompt: "porcelain keycap",
    referenceFilePath: "/tmp/ref.webp",
  })
  assert.equal(genWithRef.isError, undefined)
  assert.equal(readCalls.at(-1), "/tmp/ref.webp")
  assert.ok(host.lastGenerateCall.referencePng)

  host.state.open = false
  const genStandaloneRef = await callProjectTool(host, "generate_image", {
    prompt: "sakura badge",
    referenceFilePath: "/tmp/ref.png",
  })
  host.state.open = true
  assert.equal(genStandaloneRef.isError, undefined)
  assert.equal(readCalls.at(-1), "/tmp/ref.png")
  assert.ok(host.lastGenerateCall.referencePng)

  // Validation errors: missing input, conflicting inputs, unsafe paths, unsupported extensions
  for (const [tool, args] of [
    ["paint_image", { path: "light/skin/port/res/key.png" }],
    ["create_image", { path: "light/skin/res/a.png" }],
    ["paint_image", { path: "light/skin/port/res/key.png", filePath: "/tmp/a.png", pngBase64: "iVBORw0KGgo=" }],
    ["create_image", { path: "light/skin/res/a.png", filePath: "/tmp/a.png", pngBase64: "iVBORw0KGgo=" }],
    ["update_skin_preview", { filePath: "/tmp/a.png", pngBase64: "iVBORw0KGgo=" }],
    ["generate_image", { prompt: "x", referenceFilePath: "/tmp/a.png", referencePngBase64: "iVBORw0KGgo=" }],
    ["paint_image", { path: "light/skin/port/res/key.png", filePath: "relative.png" }],
    ["paint_image", { path: "light/skin/port/res/key.png", filePath: "/tmp/../secret.png" }],
    ["paint_image", { path: "light/skin/port/res/key.png", filePath: "https://example.com/a.png" }],
    ["create_image", { path: "light/skin/res/a.png", filePath: "/etc/passwd" }],
    ["create_image", { path: "light/skin/res/a.png", filePath: "/tmp/icon.svg" }],
  ]) {
    const res = await callProjectTool(host, tool, args)
    assert.equal(res.isError, true, `${tool} should reject ${JSON.stringify(args)}`)
  }

  // Host read errors are sanitized and missing host capability is reported cleanly
  host.readLocalImage = async () => { throw new Error("读取失败 /Users/secret/a.png") }
  const readFailed = await callProjectTool(host, "create_image", { path: "light/skin/res/fail.png", filePath: "/tmp/a.png" })
  assert.equal(readFailed.isError, true)
  assert.match(readFailed.content[0].text, /读取失败/)
  assert.doesNotMatch(readFailed.content[0].text, /Users\/secret/)

  host.readLocalImage = undefined
  const unsupported = await callProjectTool(host, "paint_image", { path: "light/skin/port/res/key.png", filePath: "/tmp/a.png" })
  assert.equal(unsupported.isError, true)
  assert.match(unsupported.content[0].text, /不支持读取本地图片/)
})
