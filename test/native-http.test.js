import test from 'node:test'
import assert from 'node:assert/strict'

import { installNativeRoutes, NATIVE_ROUTES } from '../lib/native-http.js'

function harness() {
  const routes = []
  const calls = []
  const native = {
    store: { generation: 2, warnings: [] },
    backupEnabled() { return true },
    backupKeep() { return 20 },
    async listSnapshots() { return [] },
    async restoreSnapshot(names) { calls.push(['restoreSnapshot', names]); return { restored: names, kind: 'patch', application: 'applied', generation: 4 } },
    async setBackupEnabled(enabled) { calls.push(['setBackupEnabled', enabled]); return { enabled } },
    async setBackupKeep(keep) { calls.push(['setBackupKeep', keep]); return { keep } },
    async listBackups() { return [] },
    async restoreBackup(name) { calls.push(['restore', name]); return { restored: name, kind: 'patch', application: 'applied', generation: 4 } },
    async list() { return { presets: [{ id: 'standard', name: 'standard' }], defaultId: 'standard', warnings: [] } },
    async addMissingRows(input) { calls.push(['addMissingRows', input]); return { reference: { id: 'standard', name: 'standard', rowCount: 1 }, added: [{ id: 'tool-x', name: '@example/tool-x' }], plugins: [...(input.plugins || []), { id: 'tool-x', name: '@example/tool-x' }] } },
    async read(id) { if (id === 'missing') throw new Error('missing'); return { id, name: id, plugins: [], mode: 'builtin', builtIn: true } },
    overlay() { return null },
    async save(input, generation) { calls.push(['save', input, generation]); return { preset: { id: input.id }, application: 'applied', generation: 3 } },
    async reset(id, generation) { calls.push(['reset', id, generation]); return { removed: true, application: 'applied', generation: 3 } },
    async setOverlay(id, input, generation) { calls.push(['setOverlay', id, input, generation]); return { overlay: { tools: { mode: 'deny' } }, generation: 3 } },
    async clearOverlay(id, generation) { calls.push(['clearOverlay', id, generation]); return { generation: 3 } },
  }
  const runtime = { refreshAll() {}, }
  const scope = {
    connection: { fetch: { register(route) { routes.push(route); return async () => {} } } },
    systemPrompt: { async assemble() { return { sections: [], contexts: [], variables: {}, tools: [] } } },
    get(name) {
      if (name === 'tools') return { definitions: () => [] }
      if (name === 'agentPresets') return { async acquireScope() { return { key: {}, async [Symbol.asyncDispose]() {} } } }
      return undefined
    },
  }
  installNativeRoutes(scope, { native, runtime, config: { diagnostics: true, backup: true, backupKeep: 20 }, logger: { info() {}, warn() {}, error() {}, debug() {} } })
  async function call(method, path, { body, write = true } = {}) {
    const routePath = path.split('?')[0]
    const route = routes.find((item) => item.path === routePath && item.methods.includes(method))
    assert.ok(route, `missing ${method} ${path}`)
    const request = new Request('http://localhost' + path, {
      method,
      headers: body === undefined ? {} : { 'content-type': 'application/json', ...(write ? { 'x-dsh-preset-action': '1' } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    const response = await route.fetch(request)
    return { status: response.status, body: await response.json() }
  }
  return { routes, calls, call }
}

test('native routes combine methods on one path and list state', async () => {
  const h = harness()
  assert.equal(h.routes.length, 7)
  const state = await h.call('GET', NATIVE_ROUTES.native + '?catalog=1', { write: false })
  assert.equal(state.status, 200)
  assert.equal(state.body.presets[0].id, 'standard')
  assert.deepEqual(state.body.catalog.tools, [])
  assert.deepEqual(state.body.catalog.promptSections, [])
})

test('native add-missing route adds one selected row without writing the preset', async () => {
  const h = harness()
  const result = await h.call('POST', NATIVE_ROUTES.addMissing, { body: { plugins: [{ id: 'persona', name: '@deepseek-ai/dsh-persona' }], keys: ['row-key'] } })
  assert.equal(result.status, 200)
  assert.equal(h.calls[0][0], 'addMissingRows')
  assert.deepEqual(h.calls[0][1].keys, ['row-key'])
  assert.equal(result.body.added[0].id, 'tool-x')
  assert.equal(result.body.plugins.length, 2)
})

test('native write routes require the action header and dispatch by method', async () => {
  const h = harness()
  const denied = await h.call('POST', NATIVE_ROUTES.native, { body: { id: 'x' }, write: false })
  assert.equal(denied.status, 403)
  const created = await h.call('POST', NATIVE_ROUTES.native, { body: { id: 'x', name: 'X', plugins: [] } })
  assert.equal(created.status, 200)
  assert.equal(h.calls[0][0], 'save')
  const reset = await h.call('DELETE', NATIVE_ROUTES.native, { body: { id: 'x', generation: 2 } })
  assert.equal(reset.status, 200)
  assert.equal(h.calls[1][0], 'reset')
})

test('native overlay routes set and clear', async () => {
  const h = harness()
  const set = await h.call('PUT', NATIVE_ROUTES.overlay, { body: { id: 'standard', enabled: true, tools: { mode: 'deny', deny: ['bash'] }, prompts: { mode: 'deny', deny: ['dsh-expression:companion'] }, generation: 2 } })
  assert.equal(set.status, 200)
  assert.equal(h.calls[0][0], 'setOverlay')
  assert.deepEqual(h.calls[0][2].prompts, { mode: 'deny', deny: ['dsh-expression:companion'] })
  const clear = await h.call('DELETE', NATIVE_ROUTES.overlay, { body: { id: 'standard', generation: 3 } })
  assert.equal(clear.status, 200)
  assert.equal(h.calls[1][0], 'clearOverlay')
})

test('native preview route returns a summary and on-demand parts', async () => {
  const h = harness()
  const summary = await h.call('GET', NATIVE_ROUTES.preview + '?id=standard', { write: false })
  assert.equal(summary.status, 200)
  assert.equal(summary.body.preview.id, 'standard')
  assert.deepEqual(summary.body.preview.tools.items, [])
  const prompt = await h.call('GET', NATIVE_ROUTES.preview + '?id=standard&part=prompt', { write: false })
  assert.equal(prompt.status, 200)
  assert.equal(typeof prompt.body.text, 'string')
  const missing = await h.call('GET', NATIVE_ROUTES.preview + '?id=missing', { write: false })
  assert.equal(missing.status, 500)
})

test('native backup restore requires the action header and dispatches', async () => {
  const h = harness()
  const denied = await h.call('POST', NATIVE_ROUTES.restore, { body: { name: 'patch-x.yml' }, write: false })
  assert.equal(denied.status, 403)
  const restored = await h.call('POST', NATIVE_ROUTES.restore, { body: { name: 'patch-x.yml' } })
  assert.equal(restored.status, 200)
  assert.equal(h.calls[0][0], 'restoreSnapshot')
  assert.equal(restored.body.restored[0], 'patch-x.yml')
})

test('native backup policy can be toggled', async () => {
  const h = harness()
  const denied = await h.call('PUT', NATIVE_ROUTES.policy, { body: { enabled: false }, write: false })
  assert.equal(denied.status, 403)
  const off = await h.call('PUT', NATIVE_ROUTES.policy, { body: { enabled: false } })
  assert.equal(off.status, 200)
  assert.equal(off.body.enabled, true)
  assert.equal(h.calls[0][0], 'setBackupEnabled')
  assert.equal(h.calls[0][1], false)
  const kept = await h.call('PUT', NATIVE_ROUTES.policy, { body: { keep: 5 } })
  assert.equal(kept.status, 200)
  assert.equal(h.calls[1][0], 'setBackupKeep')
  assert.equal(h.calls[1][1], 5)
})

test('native invalid bodies map to structured errors', async () => {
  const h = harness()
  const missing = await h.call('PUT', NATIVE_ROUTES.native, { body: { id: '', name: 'X', plugins: [] } })
  assert.equal(missing.status, 400)
  assert.equal(missing.body.code, 'INVALID_INPUT')
})
