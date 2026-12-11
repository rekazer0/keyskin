import assert from 'node:assert/strict'
import { test } from 'node:test'
import { runAiSkinDesign } from '../src/ai-design.ts'
import { compactAgentContext, recentConversation } from '../src/ai-design-tools.ts'

const config = { provider: 'openai-compatible', protocol: 'openai-chat', apiUrl: 'https://example.test/v1', apiKey: 'test', model: 'test-chat' }
const path = 'skin.ini'
const project = {
  format: 'bds', skinName: 'Test', skinPath: '', theme: 'light', orientation: 'portrait', layout: '', keyboard: '', panelPath: path,
  panelScope: 'panel', selectedKey: { label: '', sections: [], values: {} }, files: [{ path, syntax: 'ini', text: '[STYLE1]\nSHOW=Before\n' }],
}

function mockModel(t, ...replies) {
  const requests = []
  const send = (delta, finishReason = null) => `data: ${JSON.stringify({ id: 'test', choices: [{ index: 0, delta, finish_reason: finishReason }] })}\n\n`
  const fetch = globalThis.fetch
  globalThis.window = { __TAURI_INTERNALS__: {
    transformCallback: () => 0,
    invoke: async (command, { request, events }) => {
      assert.equal(command, 'model_http_request')
      requests.push(JSON.parse(request.body))
      const reply = replies.shift()
      const body = reply?.map(([delta, reason]) => send(delta, reason)).join('') ?? ''
      events.onmessage({ type: 'headers', status: reply ? 200 : 400, headers: [['content-type', 'text/event-stream']] })
      events.onmessage({ type: 'chunk', body: [...new TextEncoder().encode(`${body}data: [DONE]\n\n`)] })
      events.onmessage({ type: 'end' })
    },
  } }
  t.after(() => {
    assert.equal(globalThis.fetch, fetch)
    delete globalThis.window
  })
  return requests
}

const tool = (name, args, id = name) => [[{ tool_calls: [{ index: 0, type: 'function', id, function: { name, arguments: JSON.stringify(args) } }] }, 'tool_calls']]
const read = tool('read_ini_sections', { path, sections: ['STYLE1'] })
const edit = tool('set_ini_value', { path, section: 'STYLE1', key: 'SHOW', value: 'After' })
const interrupted = [[{ reasoning_content: 'Thinking' }]]

test('retries only the interrupted model turn and keeps previous tool results', async t => {
  const requests = mockModel(t, read, edit, interrupted, [[{ content: '文字已调整。' }, 'stop']])
  const result = await runAiSkinDesign(config, project, '修改文字')
  assert.equal(requests.length, 4)
  assert.deepEqual(requests[3].messages, requests[2].messages)
  assert.equal(requests[3].messages.at(-1).role, 'tool')
  assert.equal(result.toolCalls, 2)
  assert.match(result.changes[0].after, /SHOW=After/)
  assert.equal(result.response, '文字已调整。')
  assert.equal(result.notice, undefined)
})

test('keeps reviewable changes after a second interruption', async t => {
  const requests = mockModel(t, read, edit, interrupted, interrupted)
  const result = await runAiSkinDesign(config, project, '修改文字')
  assert.equal(requests.length, 4)
  assert.match(result.notice, /回复中断.*部分修改/)
  assert.equal(result.changes[0].before, project.files[0].text)
  assert.match(result.changes[0].after, /SHOW=After/)
  assert.ok(result.conversation.every(message => message.role !== 'assistant'))
})

test('does not replay streamed text or execute a tool call from an unfinished response', async t => {
  const incomplete = [[{ content: '未结束', tool_calls: edit[0][0].tool_calls }]]
  const requests = mockModel(t, read, incomplete)
  const text = []
  await assert.rejects(runAiSkinDesign(config, project, '修改文字', { onTextDelta: value => { text.push(value) } }), /回复中断.*没有生成修改/)
  assert.deepEqual(text, ['未结束'])
  assert.equal(requests.length, 2)
})

test('strips stale preview images and dynamic context blocks from kept history and keeps system prompt static', async t => {
  const requests = mockModel(t, [[{ content: '第一轮完成。' }, 'stop']], [[{ content: '第二轮完成。' }, 'stop']])
  const preview = { type: 'image', mimeType: 'image/jpeg', data: 'AAAA' }
  const first = await runAiSkinDesign(config, { ...project, preview, selectedKey: { label: 'A', sections: ['KEY1'], values: {} } }, '调亮一点', { sessionId: 'sess-1' })
  assert.equal(first.conversation.length, 2)
  assert.equal(first.conversation[0].content, '调亮一点')
  const second = await runAiSkinDesign(config, { ...project, preview, selectedKey: { label: 'B', sections: ['KEY2'], values: {} } }, '再加粗一点', { history: first.conversation, sessionId: 'sess-1' })
  assert.equal(second.response, '第二轮完成。')
  assert.equal(requests[0].messages[0].content, requests[1].messages[0].content, 'static system prompt stays byte-identical across turns')
  assert.equal(requests[1].messages[1].content, '调亮一点', 'prior user history carries no stale image or context block')
})

test('compactAgentContext folds old view_image payloads and oversized read_project_file dumps', () => {
  const filler = { role: 'assistant', content: [{ type: 'text', text: 'ok' }], stopReason: 'stop', timestamp: 1 }
  const messages = [
    { role: 'toolResult', toolCallId: '1', toolName: 'read_project_file', content: [{ type: 'text', text: 'x'.repeat(6000) }], isError: false, timestamp: 1 },
    { role: 'toolResult', toolCallId: '2', toolName: 'view_image', content: [{ type: 'text', text: '{"path":"a.png"}' }, { type: 'image', mimeType: 'image/png', data: 'BASE64' }], isError: false, timestamp: 2 },
    filler, filler, filler, filler, filler, filler,
  ]
  const compacted = compactAgentContext(messages)
  assert.ok(compacted[0].content[0].text.length < 800)
  assert.ok(compacted[1].content.every(part => part.type !== 'image'))
  assert.equal(recentConversation([{ role: 'user', content: [{ type: 'text', text: '<skin-context>meta</skin-context>\n你好' }, { type: 'image', mimeType: 'image/jpeg', data: 'IMG' }], timestamp: 1 }])[0].content, '你好')
})

test('routes canonicalized model URLs through native proxy and binds non-model fetch to globalThis', async t => {
  const originalFetch = globalThis.fetch
  let passedThrough = false
  globalThis.fetch = function (input) {
    if (this !== globalThis) throw new TypeError("Failed to execute 'fetch' on 'Window': Illegal invocation")
    passedThrough = String(input) === 'https://other.invalid/asset'
    return Promise.resolve(new Response('ok'))
  }
  const requests = mockModel(t, [[{ content: '已完成' }, 'stop']])
  t.after(() => { globalThis.fetch = originalFetch })
  const mixedConfig = { ...config, apiUrl: 'HTTPS://Example.Test:443/v1/' }
  const result = await runAiSkinDesign(mixedConfig, project, '检查代理路由', {
    onTextDelta: async () => {
      const response = await globalThis.fetch('https://other.invalid/asset')
      assert.equal(await response.text(), 'ok')
    },
  })
  assert.equal(result.response, '已完成')
  assert.equal(requests.length, 1)
  assert.equal(passedThrough, true)
})
