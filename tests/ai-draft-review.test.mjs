import { test } from 'node:test'
import assert from 'node:assert/strict'
import { declarations, run } from './helpers/app-source.mjs'

const directFunctions = ['applyAiChanges', 'validatedAiChanges', 'sameBytes']
const functions = declarations(...directFunctions)

function setup(editing = true, stale = false) {
  const files = new Map([['keys.ini', stale ? 'manual edit' : 'old']])
  const target = {
    format: 'bdi',
    getBytes: () => undefined,
    getText: path => files.get(path),
    setText: (path, text) => files.set(path, text),
  }
  const drafts = [{ path: 'keys.ini', syntax: 'ini', before: 'old', after: 'new' }]
  let commits = 0
  let applications = 0
  let refreshed = 0
  const context = run(functions, {
    archive: target, aiDesignVariants: undefined, aiDesignBusy: false, aiDesignConversation: [],
    aiDesignStatus: { textContent: '' }, aiDesignPanel: { dataset: {} },
    isEditing: () => editing, source: { commit() {} },
    aiEditableProjectFiles: () => [{ path: 'keys.ini', syntax: 'ini', text: files.get('keys.ini') }],
    aiEditableProjectImages: () => [{ path: 'keys.png' }],
    commitBatch: (changes) => {
      commits++
      for (const change of changes) if (change.kind === 'text') target.setText(change.path, change.after)
    },
    aiDesignErrorMessage: error => error.message,
    recordAiApplication: () => { applications++ },
    refreshAfterAiChanges: () => { refreshed++ },
  })
  return { context, target, drafts, text: () => files.get('keys.ini'), commits: () => commits, applications: () => applications, refreshed: () => refreshed }
}

test('validated AI changes apply directly in one undoable batch and advance conversation', () => {
  const s = setup()
  const changes = s.context.validatedAiChanges(s.target, s.drafts)
  s.context.applyAiChanges(s.target, changes, ['applied'])
  assert.equal(s.commits(), 1)
  assert.equal(s.applications(), 1)
  assert.equal(s.refreshed(), 1)
  assert.equal(s.text(), 'new')
  assert.equal(s.context.aiDesignConversation[0], 'applied')
  assert.match(s.context.aiDesignStatus.textContent, /撤销/)
})

test('stale AI changes are rejected without overwriting manual edits', () => {
  const s = setup(true, true)
  assert.throws(() => s.context.validatedAiChanges(s.target, s.drafts), /文件已变化/)
  assert.equal(s.text(), 'manual edit')
  assert.equal(s.commits(), 0)
  assert.equal(s.context.aiDesignConversation.length, 0)
})

test('project switch prevents applying changes to another archive', () => {
  const s = setup()
  const changes = s.context.validatedAiChanges(s.target, s.drafts)
  s.context.archive = {}
  s.context.applyAiChanges(s.target, changes, ['applied'])
  assert.equal(s.commits(), 0)
  assert.equal(s.text(), 'old')
})

test('image changes become byte changes and are rejected once the PNG changed', () => {
  const { context } = setup()
  const png = new Uint8Array([1, 2, 3])
  const target = { format: 'bdi', getBytes: () => png }
  const draft = { path: 'keys.png', syntax: 'png', before: new Uint8Array([1, 2, 3]), after: new Uint8Array([9]) }
  assert.deepEqual([...context.validatedAiChanges(target, [draft])[0].after], [9])
  assert.throws(() => context.validatedAiChanges(target, [{ ...draft, before: new Uint8Array([1]) }]), /图片已变化/)
  assert.throws(() => context.validatedAiChanges(target, [{ ...draft, path: 'other.png' }]), /未授权图片/)
})
