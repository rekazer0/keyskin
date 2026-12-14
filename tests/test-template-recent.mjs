import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { createServer } from 'vite'
import { zipSync } from 'fflate'

const server = await createServer({ logLevel: 'error', server: { host: '127.0.0.1', port: 41879, strictPort: false, hmr: false } })
await server.listen()
const browser = await chromium.launch()
const url = `http://127.0.0.1:${server.httpServer.address().port}/`
const template = 'official-android-bds'
const savedPath = '/tmp/自定义皮肤.bds'
const editedMarker = 'TemplateAutosave=kept'

try {
  for (const [mobile, withSource] of [[false, true], [true, false], [true, true]]) {
    const sourceRoot = mobile ? 'content://provider/tree/sources' : '/tmp/sources'
    const page = await browser.newPage(mobile ? {
      viewport: { width: 393, height: 852 }, isMobile: true, hasTouch: true,
      userAgent: 'Mozilla/5.0 (Linux; Android 15) AppleWebKit/537.36 Chrome/131.0.0.0 Mobile Safari/537.36',
    } : { viewport: { width: 1440, height: 1000 } })
    const errors = []
    page.on('pageerror', error => errors.push(error.stack))
    const workspaces = new Map()
    await page.exposeFunction('sourceCommand', (command, args) => {
      if (command === 'create_source_workspace') {
        const path = `${sourceRoot}/${workspaces.size + 1}`
        workspaces.set(path, new Map(args.files.map(file => [file.path, file.data])))
        return path
      }
      const files = workspaces.get(args.path)
      assert.ok(files, args.path)
      if (command === 'apply_source_changes') {
        for (const { path, data } of args.changes) files.set(path, Buffer.from(data).toString('base64'))
      } else if (command === 'open_source_workspace_archive') {
        const archive = zipSync(Object.fromEntries([...files].map(([path, data]) => [path, Buffer.from(data, 'base64')])))
        return { name: '百度 BDS 旧版', archive: Buffer.from(archive).toString('base64') }
      } else {
        return [...files].map(([path, data]) => ({ path, data }))
      }
    })
    await page.addInitScript(({ savedPath, sourceRoot, mobile, withSource }) => {
      localStorage.setItem('onboarding-tour-v1', 'done')
      localStorage.setItem('keyskin-disclaimer-shown', '1')
      localStorage.setItem('source-directory-enabled', String(withSource))
      if (mobile && withSource) localStorage.setItem('source-directory', sourceRoot)
      window.workspaceNames = []
      window.nativeReadPaths = []
      window.__TAURI_INTERNALS__ = {
        metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main' } },
        transformCallback: () => 1,
        invoke: async (command, args) => {
          if (['take_opened_files', 'model_oauth_accounts', 'plugin:window|get_all_windows'].includes(command)) return []
          if (command === 'plugin:window|scale_factor') return 1
          if (command === 'plugin:dialog|save') return savedPath
          if (command === 'prepare_source_directory') return sourceRoot
          if (command === 'create_source_workspace') window.workspaceNames.push(args.name)
          if (['create_source_workspace', 'apply_source_changes', 'open_source_workspace', 'open_source_workspace_archive'].includes(command)) return window.sourceCommand(command, args)
          if (command === 'plugin:fs|watch') return 1
          if (command === 'write_binary_file') window.savedSkinSize = args.byteLength
          if (['skin_file_stamp', 'skin_file_size', 'read_file'].includes(command)) {
            window.nativeReadPaths.push(args.path)
            throw new Error('No local preview fixture')
          }
          return null
        },
      }
    }, { savedPath, sourceRoot, mobile, withSource })
    await page.goto(url)
    const home = page.locator(mobile ? '#mobile-back' : '[data-workspace-page=files]')
    const create = page.locator(mobile ? '#mobile-welcome-new' : `#new-project-form [data-template="${template}"]`)
    const recent = page.locator('#welcome-recent-grid .recent-card')
    const editor = page.locator('.canvas-wrap:not(.empty)')
    const ready = () => page.waitForFunction(() => !document.querySelector('#open').disabled)
    const records = () => page.evaluate(() => JSON.parse(localStorage.getItem('recent-files') || '[]'))
    await create.click()
    if (mobile) {
      const dialog = page.locator('#new-project-dialog')
      await dialog.waitFor()
      assert.equal(await dialog.getByRole('button').count(), 1, 'the chooser exposes only a back button')
      await dialog.getByRole('button', { name: '返回上一页', exact: true }).click()
      await dialog.waitFor({ state: 'hidden' })
      assert.equal((await records()).length, 0, 'cancel does not create a template record')
      assert.equal(await editor.count(), 0, 'cancel does not create a document')
      await create.click()
      await dialog.locator(`[data-template="${template}"]`).click()
    }
    await editor.waitFor()
    await ready()
    const workspacePath = `${sourceRoot}/1`
    if (withSource) {
      await page.waitForFunction(path => JSON.parse(localStorage.getItem('recent-files'))[0]?.source === path, workspacePath)
      assert.deepEqual(await page.evaluate(() => window.workspaceNames), ['百度 BDS 旧版'])
      assert.ok(workspaces.get(workspacePath).size > 0, 'opening a template writes real source files before saving a package')
      await page.evaluate(async marker => {
        const { appState } = await import('/src/app/state.ts')
        const { commitText } = await import('/src/app/edit-history.ts')
        const before = appState.archive.getText('Info.txt')
        commitText('Info.txt', before, `${before}\n${marker}\n`)
      }, editedMarker)
      await page.waitForFunction(() => document.querySelector('#share-document-status').textContent === '已写入本地源码文件夹')
      assert.equal(await page.evaluate(() => window.savedSkinSize), undefined, 'source autosave does not export a skin package')
    } else {
      assert.equal(workspaces.size, 0, 'Android without directory authorization does not write source files')
    }
    await page.evaluate(async () => { window.originalArchive = (await import('/src/app/state.ts')).appState.archive })
    await home.click()
    await recent.waitFor()
    assert.equal(await recent.locator('.template-name').textContent(), '百度 BDS 旧版')
    await recent.locator('.template-preview[data-preview=rendered] img').waitFor()
    assert.equal((await records()).length, 1)
    assert.deepEqual(await page.evaluate(() => window.nativeReadPaths), [], 'template previews never read native paths')
    await recent.click()
    await editor.waitFor()
    assert.equal(await page.evaluate(async () => window.originalArchive === (await import('/src/app/state.ts')).appState.archive), true)

    await page.reload()
    if (!mobile || !withSource) {
      await recent.waitFor()
      await recent.click()
    }
    await editor.waitFor()
    await ready()
    assert.equal(await page.locator('#document-name').textContent(), '未命名.bds')
    assert.equal((await records()).length, 1, 'reopening a template record does not duplicate it')
    assert.equal(workspaces.size, Number(withSource), 'resuming a template does not create another folder')
    if (withSource) {
      assert.match(await page.evaluate(async () => (await import('/src/app/state.ts')).appState.archive.getText('Info.txt')), new RegExp(editedMarker))
      assert.equal(await page.evaluate(async () => (await import('/src/app/state.ts')).appState.currentPath), '', 'reopened source is not a skin package path')
    }
    if (!mobile) {
      const original = (await records())[0]
      const skipExport = () => page.getByRole('button', { name: '不导出', exact: true }).click()
      await home.click()
      await create.click()
      await skipExport()
      await page.waitForFunction(path => JSON.parse(localStorage.getItem('recent-files'))[0]?.source === path, `${sourceRoot}/2`)
      const [second, first] = await records()
      assert.equal(first.path, original.path)
      assert.notEqual(second.path, first.path, 'two projects from one template have separate records')
      await home.click()
      await recent.and(page.locator(`[data-recent="${original.path}"]`)).click()
      await skipExport()
      await ready()
      assert.match(await page.evaluate(async () => (await import('/src/app/state.ts')).appState.archive.getText('Info.txt')), new RegExp(editedMarker))
      await page.evaluate(async () => {
        const { runFileOperation } = await import('/src/app/file-operations.ts')
        const { saveArchive } = await import('/src/app/archive-io.ts')
        await runFileOperation('保存', () => saveArchive(false, 'bds'))
      })
      assert.equal(await page.locator('#file-operation-dialog[open]').count(), 1)
      assert.equal(await page.locator('#file-operation-dialog').getAttribute('data-outcome'), 'success')
      await page.locator('#file-operation-close').click()
      await page.locator('#file-operation-dialog').waitFor({ state: 'hidden' })
      assert.equal(await page.locator('#event-log').textContent(), '保存完成')
      assert.ok(await page.evaluate(() => window.savedSkinSize > 0))
      await page.waitForFunction(workspace => JSON.parse(localStorage.getItem('recent-files'))[0]?.source === workspace, workspacePath)
      assert.deepEqual((await records()).map(({ path }) => path), [savedPath, second.path])
      assert.equal(workspaces.size, 2, 'the first package save keeps the existing workspace')
      await home.click()
      assert.equal(await recent.first().locator('.template-name').textContent(), '自定义皮肤.bds')
    }
    assert.deepEqual(errors, [])
    await page.close()
  }
  console.log('Template recents passed: desktop and Android, folder authorization, autosave, reopen, first save')
} finally {
  await browser.close()
  await server.close()
}
