import { openEditorTemplate } from "../tests/helpers/open-editor-template.mjs"
import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { createServer } from 'vite'
import { mkdirSync } from 'node:fs'

const server = await createServer({ root: new URL('..', import.meta.url).pathname, logLevel: 'error', server: { host: '127.0.0.1', port: 41766, strictPort: false, hmr: false } })
await server.listen()
let browser
try {
  browser = await chromium.launch()
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, bypassCSP: true, reducedMotion: 'reduce' })
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  await page.route('**/src/ai-design.ts', route => route.fulfill({
    contentType: 'application/javascript',
    body: `export { aiDesignAttachments, generateAiImagePreview } from '/src/ai-design.ts?image-test-real';
    export async function runAiSkinDesign(config, project, prompt, options) {
      if (window.sessionMode) {
        await options.onStatus('reading', '读取测试文件');
        await options.onThinking('测试思考');
        await options.onTextDelta('回答 ' + prompt);
        return { response: '回答 ' + prompt, conversation: [], changes: [] };
      }
      window.designStarted = true;
      if (window.delayDesign) await new Promise(resolve => { window.finishDesign = resolve });
      const file = project.files.find(file => file.syntax === 'ini');
      return { response: '测试设计建议', conversation: [{ role: 'user', content: prompt, timestamp: 1 }],
        changes: [{ path: file.path, syntax: file.syntax, before: file.text, after: file.text + '\\n; AI draft\\n' }] };
    }`,
  }))
  const thinkingRequests = []
  page.on('request', request => {
    if (new URL(request.url()).pathname === '/src/model-thinking.ts') thinkingRequests.push(request.url())
  })
  await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/`)
  await openEditorTemplate(page, 'official-android-bds')
  await page.waitForFunction(() => !document.querySelector('#open').disabled && !document.querySelector('#file-operation-dialog').open)
  await page.evaluate(async () => {
    const { appState } = await import('/src/app/state.ts')
    window.modelCalls = []
    window.__TAURI_INTERNALS__ = { metadata: { currentWindow: { label: 'main' } }, invoke: async (command, args) => {
      window.modelCalls.push({ command, args })
      if (command === 'plugin:window|set_theme') return
      if (command === 'model_http_request') {
        const canvas = document.createElement('canvas')
        const encoded = canvas.toDataURL('image/png').split(',')[1]
        args.events.onmessage({ type: 'headers', status: 200, headers: [['content-type', 'application/json']] })
        args.events.onmessage({ type: 'chunk', body: [...new TextEncoder().encode(JSON.stringify({ data: [{ b64_json: encoded }] }))] })
        args.events.onmessage({ type: 'end' })
        return
      }
      if (command === 'fetch_model_thinking_levels') return args.configuration.model === 'deepseek-flash'
        ? ['off', 'low', 'high', 'max'] : ['low', 'medium', 'high', 'xhigh']
      if (command === 'model_oauth_accounts') return [{ provider: 'chatgpt-subscription', email: 'test@example.com' }]
      if (command === 'save_model_configuration') {
        window.savedModelConfigurations = args.configurations
        return { path: 'test.json', configurations: args.configurations }
      }
      if (command === 'load_model_configuration') return { path: 'test.json', configurations: window.savedModelConfigurations ?? [
        { provider: 'chatgpt-subscription', protocol: 'openai-codex', apiUrl: 'https://chatgpt.com/backend-api/codex', apiKey: '', model: 'gpt-image-test', kind: 'image' },
        { provider: 'openai-compatible', protocol: 'openai-chat', apiUrl: 'https://example.com/v1', apiKey: 'test', model: 'custom-test' },
        { provider: 'openai-compatible', protocol: 'openai-chat', apiUrl: 'https://example.com/v1', apiKey: 'test', model: 'another-model' },
      ] }
      if (command === 'fetch_model_list') {
        if (window.failImageList) throw new Error('test API unavailable')
        return window.imageList ?? ['gpt-6', 'gpt-image-official', 'gpt-image-next']
      }
      throw new Error(`Unexpected command: ${command}`)
    } }
    appState.savedModels = [
      { provider: 'chatgpt-subscription', protocol: 'openai-codex', model: 'account-model', apiUrl: '', apiKey: '' },
      { provider: 'openai', protocol: 'openai-chat', model: 'gpt-4o', apiUrl: '', apiKey: '' },
      { provider: 'deepseek', protocol: 'openai-chat', model: 'deepseek-flash', apiUrl: 'https://api.deepseek.com/v1', apiKey: 'test' },
      { provider: 'openai-compatible', protocol: 'openai-chat', model: 'custom-test', apiUrl: 'https://example.com/v1', apiKey: 'test', thinkingOverride: ['off', 'xhigh'] },
    ]
    const select = document.querySelector('#ai-design-model')
    select.replaceChildren(...appState.savedModels.map((model, index) => new Option(model.model, String(index))))
    select.hidden = false
    document.querySelector('#ai-design-thinking').hidden = false
    document.querySelector('#ai-design-intensity').hidden = false
    document.querySelector('.ai-design-toolbar .ai-design-settings').hidden = true
    for (const el of document.querySelectorAll('[data-inspector-tab="ai"], [data-workspace-page="ai"]')) el.hidden = false
  })
  assert.equal(thinkingRequests.length, 0, 'opening a skin does not load model thinking catalogs')
  const aiPage = page.locator('[data-workspace-page="ai"]')
  await aiPage.click()
  await page.locator('#ai-design-chat .ai-resize').waitFor()
  await page.waitForFunction(() => !document.querySelector('#ai-design-thinking').disabled)
  assert.equal(thinkingRequests.length, 1, 'opening AI loads the catalog once')
  const thinking = page.locator('#ai-design-thinking')
  assert.equal(await thinking.isVisible(), false)
  assert.equal(await page.locator('#ai-design-intensity').isVisible(), false)
  await page.getByRole('button', { name: '设计选项', exact: true }).click()
  assert.ok(await thinking.isVisible())
  assert.ok(await page.locator('#ai-design-intensity').isVisible())
  await page.keyboard.press('Escape')
  await page.locator('#ai-design-options-sheet').waitFor({ state: 'hidden' })
  assert.deepEqual(await thinking.locator('option').allTextContents(), ['low', 'medium', 'high', 'xhigh'])
  assert.equal(await thinking.inputValue(), 'medium')
  await page.locator('#ai-design-model').selectOption('1')
  assert.deepEqual(await thinking.locator('option').allTextContents(), ['off'])
  await page.locator('#ai-design-model').selectOption('2')
  assert.deepEqual(await thinking.locator('option').allTextContents(), ['off', 'low', 'high', 'max'])
  assert.equal(await thinking.inputValue(), 'high')
  await page.locator('#ai-design-model').selectOption('3')
  assert.deepEqual(await thinking.locator('option').allTextContents(), ['off', 'xhigh'])
  assert.equal(await thinking.inputValue(), 'xhigh')
  await page.locator('#ai-design-model').selectOption('0')
  assert.equal(await thinking.inputValue(), 'medium')
  assert.equal(await page.locator('#ai-sessions').isVisible(), false)
  const composer = page.locator('#ai-design-chat #text-input-container')
  const send = page.getByRole('button', { name: '发送消息', exact: true })
  assert.ok(await send.isDisabled(), 'empty composer must not advertise an active send action')
  await composer.screenshot({ path: '/tmp/keyskin-ai-composer-empty.png' })

  // The welcome is visible without style-inspiration cards; choosing a quick adjustment only fills the composer.
  const welcome = page.locator('#ai-design-chat .ai-welcome')
  const heading = await welcome.locator('h2').boundingBox()
  const bar = await page.locator('#ai-design-panel .ai-bar').boundingBox()
  const composerBox = await composer.boundingBox()
  assert.ok(heading.y >= bar.y + bar.height && heading.y + heading.height <= composerBox.y)
  assert.equal(await welcome.locator('button[data-palette]').count(), 0)
  const samples = welcome.locator('button[data-ai-prompt]')
  assert.equal(await samples.count(), 3)
  await samples.first().click()
  assert.equal(await page.locator('#ai-design-chat #text-input').innerText(), await samples.first().getAttribute('data-ai-prompt'))
  assert.equal(await page.locator('#ai-design-chat .ai-run').count(), 0)

  const layouts = page.locator('#preview-layout')
  const originalLayout = await layouts.inputValue()
  const alternateLayout = await layouts.locator('option[value$="/py_26.ini"]').getAttribute('value')
  const prompt = await page.locator('#ai-design-chat #text-input').innerText()
  const layoutSelection = () => page.evaluate(async () => {
    const { appState } = await import('/src/app/state.ts')
    return [appState.layoutPath, appState.selectedPath, appState.undoStack.length]
  })
  const [, , undoCount] = await layoutSelection()
  await page.setViewportSize({ width: 1024, height: 900 })
  await layouts.selectOption(alternateLayout)
  assert.deepEqual(await layoutSelection(), [alternateLayout, alternateLayout, undoCount])
  assert.equal(await aiPage.getAttribute('aria-current'), 'page')
  await aiPage.press('Control+ArrowLeft')
  assert.deepEqual(await layoutSelection(), [originalLayout, originalLayout, undoCount])
  assert.equal(await aiPage.getAttribute('aria-current'), 'page')
  const orientation = page.locator('[data-mobile-choice="orientation"]')
  await orientation.click()
  assert.match((await layoutSelection())[0], /\/land\//)
  assert.equal(await aiPage.getAttribute('aria-current'), 'page')
  await orientation.click()
  assert.equal(await layouts.inputValue(), originalLayout)
  await page.locator('[data-mode-choice="edit"]').click()
  const keyPoint = await page.evaluate(async () => {
    const { preview } = await import('/src/app/canvas-interaction.ts')
    await preview.whenDrawn()
    const { rect } = preview.keys.find(key => key.editable && key.rect.width && key.rect.height)
    const box = preview.canvas.getBoundingClientRect()
    return {
      x: box.left + (rect.x + rect.width / 2) * box.width / preview.panelWidth,
      y: box.top + (rect.y + rect.height / 2) * box.height / preview.surfaceHeight,
    }
  })
  const keyContext = page.locator('#ai-context-key')
  await page.mouse.click(keyPoint.x, keyPoint.y)
  await keyContext.waitFor()
  await page.locator('.canvas-wrap').click({ position: { x: 5, y: 5 } })
  await keyContext.waitFor({ state: 'hidden' })
  assert.equal(await aiPage.getAttribute('aria-current'), 'page')
  assert.equal(await page.locator('#ai-design-chat #text-input').innerText(), prompt)
  await page.setViewportSize({ width: 1440, height: 1000 })

  // Run the real panel request with a model result that proposes a file change.
  const archiveBefore = await page.evaluate(async () => {
    const { appState } = await import('/src/app/state.ts')
    document.querySelector('#mode').value = 'preview'
    return appState.archive.names().map(path => [path, Array.from(appState.archive.getBytes(path))])
  })
  await page.evaluate(async () => {
    const { appState } = await import('/src/app/state.ts')
    window.__TAURI_INTERNALS__.transformCallback = () => 1
    appState.savedImageModel = { provider: 'openai', protocol: 'openai-chat', apiUrl: 'https://example.com/v1', apiKey: 'test', model: 'gpt-image-test', kind: 'image' }
  })
  await page.locator('#ai-design-chat #text-input').fill('测试生图模型：画一个橙色按键')
  await send.click()
  const generatedImage = page.locator('#ai-design-chat img[src^="data:image/png;base64,"]')
  await generatedImage.waitFor()
  await page.waitForFunction(() => document.querySelector('#ai-design-chat').shadowRoot.querySelector('img[src^="data:image/png;base64,"]')?.naturalWidth > 0)
  await page.locator('#ai-design-chat .ai-run[data-state="done"]').waitFor()
  assert.deepEqual(await page.evaluate(() => window.modelCalls.filter(call => call.command === 'model_http_request').map(({ args }) => [args.request.url, JSON.parse(args.request.body).prompt])), [
    ['https://example.com/v1/images/generations', '画一个橙色按键'],
  ])
  await page.evaluate(async () => {
    const { appState } = await import('/src/app/state.ts')
    if (appState.aiDesignVariants || appState.aiDesignConversation.length) throw new Error('A model test must not change the skin or the design conversation')
    appState.savedImageModel = undefined
  })
  await page.locator('#ai-design-chat #text-input').fill('试试生图模型')
  await send.click()
  await page.getByText(/未配置生图模型，请在设置/).waitFor()
  assert.equal(await page.evaluate(() => window.modelCalls.filter(call => call.command === 'model_http_request').length), 1)
  await page.locator('#ai-design-chat #text-input').fill('分析当前设计')
  assert.equal(await send.getAttribute('data-variant'), 'primary')
  await composer.screenshot({ path: '/tmp/keyskin-ai-composer-send.png' })
  await send.click()
  await page.waitForFunction(() => document.querySelector('#ai-design-status').textContent.includes('不能修改皮肤'))
  assert.deepEqual(await page.evaluate(async () => {
    const { appState } = await import('/src/app/state.ts')
    return appState.archive.names().map(path => [path, Array.from(appState.archive.getBytes(path))])
  }), archiveBefore)
  assert.equal(await page.evaluate(async () => {
    const { appState } = await import('/src/app/state.ts')
    return !appState.aiDesignVariants && appState.aiDesignConversation[0].content === '分析当前设计'
  }), true)
  assert.equal(await page.locator('#ai-draft-panel').isVisible(), false)
  await page.evaluate(async () => {
    const { appState } = await import('/src/app/state.ts')
    appState.aiChatController.clear()
    document.querySelector('#mode').value = 'edit'
    window.delayDesign = true
    window.designStarted = false
  })
  await page.locator('#ai-design-chat #text-input').fill('请求期间切回预览')
  await page.locator('#ai-design-chat #text-input').press('Enter')
  await page.waitForFunction(() => window.designStarted)
  await page.evaluate(() => {
    document.querySelector('#mode').value = 'preview'
    window.finishDesign()
  })
  await page.waitForFunction(() => document.querySelector('#ai-design-panel').dataset.state === 'error')
  assert.equal(await page.evaluate(async () => {
    const { appState } = await import('/src/app/state.ts')
    return !appState.aiDesignVariants
  }), true)

  await page.waitForFunction(() => document.querySelector('#ai-design-send').getAttribute('aria-label') === '发送消息')
  await page.evaluate(() => { window.designStarted = false })
  await page.locator('#ai-design-chat #text-input').fill('测试停止生成')
  await page.locator('#ai-design-chat #text-input').press('Enter')
  await page.waitForFunction(() => window.designStarted)
  const stop = page.getByRole('button', { name: '停止生成', exact: true })
  assert.equal(await stop.getAttribute('data-variant'), 'filled')
  await composer.screenshot({ path: '/tmp/keyskin-ai-composer-stop.png' })
  await stop.focus()
  await stop.press('Space')
  assert.ok(await stop.isDisabled(), 'stop is disabled while cancellation settles')
  await page.evaluate(() => window.finishDesign())
  await page.getByRole('status').filter({ hasText: '已停止 · 未应用任何修改' }).waitFor()
  await send.waitFor()
  assert.ok(await send.isDisabled())

  // Exercise real deep-chat messages, timeline nodes, attachments and typed input across switches.
  await page.evaluate(async () => {
    const { appState } = await import('/src/app/state.ts')
    appState.aiChatController.clear()
    window.sessionMode = true
    document.querySelector('#mode').value = 'edit'
  })
  const chat = page.locator('#ai-design-chat')
  await chat.locator('.ai-resize').waitFor()
  await chat.locator('#text-input').fill('第一个会话。请保留布局，只调整配色')
  await chat.locator('#text-input').press('Enter')
  await chat.locator('.ai-run[data-state="done"]').waitFor()
  await page.evaluate(async () => {
    const { appState } = await import('/src/app/state.ts')
    appState.aiDesignConversation = [{ role: 'user', content: '保留模型上下文', timestamp: 1 }]
    appState.aiChatController.setInput('未发送内容')
    const transfer = new DataTransfer()
    transfer.items.add(new File(['attachment'], 'notes.txt', { type: 'text/plain' }))
    document.querySelector('#ai-design-chat').shadowRoot.querySelector('#text-input')
      .dispatchEvent(new ClipboardEvent('paste', { clipboardData: transfer, bubbles: true }))
  })
  await page.getByRole('button', { name: '会话', exact: true }).click()
  await page.locator('#ai-sessions').waitFor()
  assert.ok(await page.getByRole('button', { name: '清理记录', exact: true }).isDisabled())
  await page.locator('[data-session-filter="applied"]').click()
  assert.equal(await page.locator('#ai-session-list').innerText(), '暂无已应用的会话')
  await page.locator('[data-session-filter="all"]').click()
  assert.equal(await page.locator('#ai-session-list [role="option"]').count(), 1)
  assert.equal(await page.locator('#ai-session-list [role="option"] strong').innerText(), '第一个会话')
  assert.equal(await page.locator('#ai-new-session [data-icon="message-square"]').count(), 1)
  await page.locator('#ai-design-panel').click({ position: { x: 8, y: 8 } })
  assert.equal(await page.locator('#ai-sessions').isVisible(), false)
  assert.equal(await page.locator('#ai-new-session').getAttribute('aria-expanded'), 'false')
  await page.getByRole('button', { name: '会话', exact: true }).click()
  await page.getByRole('button', { name: '新建会话', exact: true }).click()
  assert.equal(await chat.locator('.ai-run').count(), 0)
  assert.equal(await chat.locator('#text-input').innerText(), '')
  await page.getByRole('button', { name: '会话', exact: true }).click()
  await page.getByRole('option', { name: '第一个会话', exact: true }).click()
  assert.match(await chat.locator('#messages').innerText(), /回答 第一个会话/)
  assert.equal(await chat.locator('.ai-run').count(), 1)
  assert.equal(await chat.locator('#text-input').innerText(), '未发送内容')
  assert.match(await chat.locator('.ai-attachments').innerText(), /notes.txt/)
  assert.equal(await page.evaluate(async () => (await import('/src/app/state.ts')).appState.aiDesignConversation[0].content), '保留模型上下文')
  await page.locator('#ai-session-list').press('Home')
  assert.equal(await chat.locator('.ai-run').count(), 0)
  await page.locator('#ai-session-list').press('End')
  assert.equal(await chat.locator('.ai-run').count(), 1)
  await page.screenshot({ path: '/tmp/keyskin-ai-sessions.png' })
  await page.emulateMedia({ colorScheme: 'dark' })
  await page.waitForFunction(() => document.documentElement.dataset.appTheme === 'dark')
  await page.screenshot({ path: '/tmp/keyskin-ai-sessions-dark.png' })
  await page.emulateMedia({ colorScheme: 'light' })
  await page.waitForFunction(() => document.documentElement.dataset.appTheme === 'light')
  await page.locator('#ai-session-list [aria-selected="true"]').press('Escape')
  assert.equal(await page.locator('#ai-sessions').isVisible(), false)
  assert.equal(await page.getByRole('button', { name: '会话', exact: true }).evaluate(el => el === document.activeElement), true)
  await page.evaluate(async () => {
    const { appState } = await import('/src/app/state.ts')
    const { syncAiDesignControls } = await import('/src/app/ai-panel.ts')
    appState.aiDesignBusy = true
    syncAiDesignControls()
  })
  assert.equal(await page.getByRole('button', { name: '会话', exact: true }).isDisabled(), true)

  // Direct apply in edit mode: no confirmation panel, immediately written and undoable.
  await page.evaluate(async () => {
    const { appState } = await import('/src/app/state.ts')
    const panel = await import('/src/app/ai-panel.ts')
    appState.aiDesignBusy = false
    window.sessionMode = false
    window.delayDesign = false
    document.querySelector('#mode').value = 'edit'
    const file = panel.aiEditableProjectFiles(appState.archive, 'panel').find(entry => entry.syntax === 'ini')
    window.directTargetPath = file.path
    window.directBefore = file.text
    window.directUndoLength = appState.undoStack.length
    panel.syncAiDesignControls()
  })
  await chat.locator('#text-input').fill('直接修改配色')
  await chat.locator('#text-input').press('Enter')
  await page.waitForFunction(() => document.querySelector('#ai-design-status').textContent.includes('撤销'))
  assert.equal(await page.locator('#ai-draft-panel').isVisible(), false, 'direct edit does not open confirmation panel')
  assert.equal(await page.evaluate(async () => {
    const { appState } = await import('/src/app/state.ts')
    return appState.archive.getText(window.directTargetPath) === window.directBefore + '\n; AI draft\n'
      && appState.undoStack.length === window.directUndoLength + 1
  }), true)
  await page.evaluate(async () => { (await import('/src/app/edit-history.ts')).undo() })
  assert.equal(await page.evaluate(async () => {
    const { appState } = await import('/src/app/state.ts')
    return appState.archive.getText(window.directTargetPath) === window.directBefore
  }), true, 'undo reverts direct AI edit cleanly')
  await page.evaluate(async () => { (await import('/src/app/edit-history.ts')).redo() })
  assert.equal(await page.evaluate(async () => {
    const { appState } = await import('/src/app/state.ts')
    return appState.archive.getText(window.directTargetPath) === window.directBefore + '\n; AI draft\n'
  }), true, 'redo restores direct AI edit cleanly')
  await page.evaluate(async () => { (await import('/src/app/edit-history.ts')).undo() })

  // Picking one of multiple directions also applies directly and supports undo.
  await page.evaluate(async () => {
    const { appState } = await import('/src/app/state.ts')
    const panel = await import('/src/app/ai-panel.ts')
    const before = appState.archive.getText(window.directTargetPath)
    const drafts = [{ path: window.directTargetPath, syntax: 'ini', before, after: before + '\n; variant 1\n' }]
    panel.setAiDesignVariants({
      target: appState.archive,
      variants: [
        { id: 'bright', title: '明快高对比', drafts, changes: panel.validatedAiChanges(appState.archive, drafts), conversation: [], response: '方向 1 说明' },
      ],
    })
  })
  assert.equal(await page.locator('#ai-draft-panel').isVisible(), true)
  await page.locator('.ai-variant-select').first().click()
  assert.equal(await page.locator('#ai-draft-panel').isVisible(), false)
  assert.equal(await page.evaluate(async () => {
    const { appState } = await import('/src/app/state.ts')
    return appState.archive.getText(window.directTargetPath) === window.directBefore + '\n; variant 1\n'
  }), true)
  await page.evaluate(async () => { (await import('/src/app/edit-history.ts')).undo() })
  assert.equal(await page.evaluate(async () => {
    const { appState } = await import('/src/app/state.ts')
    return appState.archive.getText(window.directTargetPath) === window.directBefore
  }), true)

  mkdirSync('.ui-current/mobile-visual', { recursive: true })
  for (const width of [320, 393, 430]) for (const theme of ['light', 'dark']) {
    await page.setViewportSize({ width, height: width === 320 ? 568 : width === 430 ? 932 : 852 })
    await page.emulateMedia({ colorScheme: theme })
    await page.evaluate(async () => { (await import('/src/app/mobile-layout.ts')).setMobilePane('inspector') })
    await page.waitForFunction(theme => document.documentElement.dataset.appTheme === theme, theme)
    await page.waitForFunction(() => {
      const keyboard = document.querySelector('#device-shell').getBoundingClientRect()
      const canvas = document.querySelector('.canvas-wrap').getBoundingClientRect()
      return keyboard.width > 0 && keyboard.left >= canvas.left - 1 && keyboard.right <= canvas.right + 1
        && keyboard.top >= canvas.top - 1 && keyboard.bottom <= canvas.bottom + 1
    })
    await page.evaluate(async () => {
      await (await import('/src/app/canvas-interaction.ts')).preview.whenDrawn()
    })
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${width}-${theme}: AI overflow`)
    assert.equal(await page.locator('#ai-design-panel').isVisible(), true)
    assert.equal(await page.locator('.canvas-wrap').isVisible(), true, `${width}-${theme}: canvas stays visible above docked AI`)
  }
  await page.getByRole('button', { name: '会话', exact: true }).click()
  await page.locator('[data-session-filter="applied"]').click()
  assert.equal(await page.locator('#ai-session-list [role="option"]').count(), 1)
  assert.match(await page.locator('#ai-session-list').innerText(), /已应用 2 个文件/)
  await page.screenshot({ path: '.ui-current/mobile-visual/430-dark-ai-history.png' })
  await page.getByRole('button', { name: '清理记录', exact: true }).click()
  await page.getByRole('dialog', { name: '清理 AI 历史？' }).getByRole('button', { name: '清理记录', exact: true }).click()
  await page.waitForFunction(async () => (await import('/src/app/state.ts')).appState.aiSessions.length === 1)
  if (await page.locator('#ai-sessions').isVisible()) await page.locator('#ai-sessions-close').click()
  await page.setViewportSize({ width: 320, height: 568 })
  const mobileInput = chat.locator('#text-input')
  await mobileInput.fill('调整配色')
  const touch = await send.boundingBox()
  const input = await composer.boundingBox()
  const options = page.getByRole('button', { name: '设计选项', exact: true })
  const optionsTarget = await options.boundingBox()
  assert.ok(touch.width >= 44 && touch.height >= 44)
  assert.ok(optionsTarget.width >= 44 && optionsTarget.height >= 44)
  assert.ok(input.height <= 58 && touch.y === optionsTarget.y, 'one-line composer shares a row with both actions')
  assert.ok(touch.x + touch.width <= input.x + input.width)
  assert.equal(await page.locator('#ai-design-model').isVisible(), false)
  await options.click()
  const optionsSheet = page.getByRole('dialog', { name: '设计选项' })
  await optionsSheet.waitFor()
  await optionsSheet.locator('#ai-design-model').selectOption('1')
  await optionsSheet.locator('#ai-design-intensity').selectOption('bold')
  await page.keyboard.press('Escape')
  await optionsSheet.waitFor({ state: 'hidden' })
  assert.equal(await page.locator('#ai-design-model').inputValue(), '1')
  assert.equal(await page.locator('#ai-design-intensity').inputValue(), 'bold')
  assert.equal(await mobileInput.innerText(), '调整配色')
  await mobileInput.fill('调整配色\n让回车键更明显\n保留其余按键')
  assert.ok((await composer.boundingBox()).height > input.height, 'multiline input grows upward')
  assert.equal((await send.boundingBox()).y, touch.y, 'send remains anchored at the bottom')
  await mobileInput.fill('调整配色')
  await composer.screenshot({ path: '/tmp/keyskin-ai-composer-mobile-dark.png' })
  await page.evaluate(async () => (await import('/src/app/state.ts')).appState.aiChatController.clear())
  const mobileSuggestions = chat.locator('.ai-suggestions')
  await mobileSuggestions.waitFor()
  assert.equal(await mobileSuggestions.evaluate(el => el.scrollWidth > el.clientWidth), true, 'suggestions scroll horizontally on narrow phones')
  const lastSuggestion = mobileSuggestions.getByRole('button', { name: '优化当前按键' })
  await lastSuggestion.click()
  assert.equal(await mobileInput.innerText(), await lastSuggestion.getAttribute('data-ai-prompt'))
  await page.locator('#mobile-inspector-fullscreen').click()
  assert.equal(await page.locator('#ai-design-scope').isVisible(), true)
  assert.equal(await page.getByRole('button', { name: '会话', exact: true }).isVisible(), true)
  await page.locator('#mobile-inspector-fullscreen').click()
  await page.setViewportSize({ width: 1440, height: 1000 })

  // A desktop settings instance uses API results for subscriptions as well as API-key providers.
  await page.evaluate(async () => {
    delete window.__TAURI_INTERNALS__.transformCallback
    const old = document.querySelector('#settings-model-section')
    const section = old.cloneNode(true)
    old.replaceWith(section)
    const { initializeModelSettings } = await import('/src/model-settings.ts')
    window.desktopModelSettings = initializeModelSettings(section, { desktop: true, icon: () => document.createElement('span'), onSaved() {} })
    document.querySelector('#workspace-navigation [data-settings-entry=settings]').click()
  })
  await page.locator('#settings-workspace').waitFor({ state: 'visible' })
  await page.evaluate(() => {
    const nav = document.querySelector('#settings-model-nav')
    const section = document.querySelector('#settings-model-section')
    nav.hidden = false
    section.removeAttribute('data-platform-hidden')
    nav.click()
    section.hidden = false
  })
  await page.waitForFunction(() => document.querySelector('#image-model-name').value === 'gpt-image-test')
  const thinkingTarget = page.locator('#model-thinking-target')
  const thinkingOverride = page.locator('#model-thinking-override')
  assert.equal(await thinkingTarget.isVisible(), false)
  await page.locator('#model-advanced summary').click()
  await thinkingTarget.selectOption('custom-test')
  await thinkingOverride.fill('off, high, max')
  await thinkingTarget.selectOption('another-model')
  assert.equal(await thinkingOverride.inputValue(), '')
  await page.evaluate(() => window.desktopModelSettings.save())
  assert.deepEqual(await page.evaluate(() => window.savedModelConfigurations.find(model => model.model === 'custom-test').thinkingOverride), ['off', 'high', 'max'])
  await page.evaluate(() => window.desktopModelSettings.begin())
  assert.equal(await thinkingTarget.isVisible(), false)
  await page.locator('#model-advanced summary').click()
  await thinkingTarget.selectOption('custom-test')
  assert.equal(await thinkingOverride.inputValue(), 'off, high, max')
  assert.equal(await page.locator('#refresh-image-model-list').isVisible(), false)
  await page.getByRole('button', { name: '生图模型', exact: true }).click()
  assert.equal(await thinkingTarget.isVisible(), false)
  await page.locator('#refresh-image-model-list').click()
  await page.waitForFunction(() => document.querySelector('#image-model-status').textContent.includes('2 个生图模型'))
  const imageOptions = () => page.locator('#image-model-options option').evaluateAll(items => items.map(item => item.value))
  const builtIn = ['gpt-image-2.6', 'gpt-image-2.6-flare', 'gpt-image-2.6-sunburst', 'gpt-image-2.5']
  assert.deepEqual(await imageOptions(), ['gpt-image-official', 'gpt-image-next'])
  assert.equal(await page.evaluate(() => modelCalls.findLast(call => call.command === 'fetch_model_list').args.configuration.kind), 'image')
  assert.equal(await page.locator('#image-model-api-key').isVisible(), false)
  await page.evaluate(() => { window.failImageList = true })
  await page.locator('#refresh-image-model-list').click()
  await page.waitForFunction(() => document.querySelector('#image-model-status').textContent.includes('test API unavailable'))
  assert.equal(await page.locator('#refresh-image-model-list').isDisabled(), false)
  assert.deepEqual(await imageOptions(), builtIn)
  assert.equal(await page.locator('#image-model-name').inputValue(), 'gpt-image-test')
  await page.evaluate(() => { window.failImageList = false; window.imageList = ['gpt-6'] })
  await page.locator('#image-model-provider').selectOption('openai-image')
  await page.locator('#refresh-image-model-list').click()
  await page.waitForFunction(() => document.querySelector('#image-model-status').textContent.includes('内置模型'))
  assert.deepEqual(await imageOptions(), builtIn)
  await page.evaluate(() => { window.imageList = ['gpt-image-live'] })
  await page.locator('#refresh-image-model-list').click()
  assert.deepEqual(await imageOptions(), ['gpt-image-live'])
  await page.evaluate(() => { window.imageList = [] })
  await page.locator('#refresh-image-model-list').click()
  assert.deepEqual(await imageOptions(), builtIn)
  await page.locator('#image-model-provider').selectOption('google-image')
  await page.locator('#refresh-image-model-list').click()
  assert.deepEqual(await imageOptions(), [])
  assert.deepEqual(errors, [])
  console.log('PASS: model efforts/default, image test preview, preview read-only and mode switch, send and stop controls, session title/icon/dismiss/transcript/input/attachments/context/keyboard, subscription image API list and errors')
} finally {
  await browser?.close()
  await server.close()
}
