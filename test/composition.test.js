import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { countPluginRows, mergeMissingPluginRows, missingPluginRows, selectMostCompletePreset } from '../lib/composition.js'
import { dumpPlugins, NativePresetManager, NativeStore } from '../lib/native.js'

const standardPlugins = [
  { id: 'persona', name: '@deepseek-ai/dsh-persona', config: { prefix: 'std' } },
  { id: 'tool-cordis', name: '@deepseek-ai/dsh-tool-cordis' },
  { id: 'tool-document', name: '@deepseek-ai/dsh-tool-document' },
  { id: 'tool-subagent', name: '@deepseek-ai/dsh-tool-subagent', config: { provider: 'spawn' } },
  { id: 'tool-subagent-fork', name: '@deepseek-ai/dsh-tool-subagent', config: { provider: 'fork' } },
  { id: 'delegation', name: 'cordis:group', group: true, config: [
    { id: 'tool-subagent-control', name: '@deepseek-ai/dsh-tool-subagent-control' },
  ] },
]

const smallPlugins = [
  { id: 'persona', name: '@deepseek-ai/dsh-persona', config: { prefix: 'small' } },
  { id: 'tool-subagent', name: '@deepseek-ai/dsh-tool-subagent', config: { provider: 'spawn' } },
  { id: 'delegation', name: 'cordis:group', group: true, config: [] },
]

test('countPluginRows includes rows nested inside groups', () => {
  assert.equal(countPluginRows(standardPlugins), 7)
  assert.equal(countPluginRows(smallPlugins), 3)
  assert.equal(countPluginRows(null), 0)
})

test('selectMostCompletePreset uses the largest readable composition and prefers standard on ties', () => {
  const tie = selectMostCompletePreset([
    { id: 'ptc', name: 'ptc', builtIn: true, order: 2, plugins: standardPlugins },
    { id: 'standard', name: 'standard', builtIn: true, order: 1, plugins: standardPlugins },
  ])
  assert.equal(tie.preset.id, 'standard')
  assert.equal(tie.rowCount, 7)

  const custom = selectMostCompletePreset([
    { id: 'standard', name: 'standard', builtIn: true, order: 1, plugins: standardPlugins },
    { id: 'custom', name: 'Custom', order: 9, plugins: [...standardPlugins, { id: 'extra', name: '@example/extra' }] },
  ])
  assert.equal(custom.preset.id, 'custom')
  assert.equal(custom.rowCount, 8)

  const broken = selectMostCompletePreset([
    { id: 'standard', name: 'standard', builtIn: true, order: 1, plugins: standardPlugins },
    { id: 'broken', name: 'Broken', broken: 'never started', plugins: [...standardPlugins, { id: 'x', name: '@example/x' }] },
  ])
  assert.equal(broken.preset.id, 'standard')
  assert.equal(selectMostCompletePreset([]), null)
})

test('mergeMissingPluginRows preserves existing rows and fills top-level and group children', () => {
  const before = JSON.stringify(smallPlugins)
  const merged = mergeMissingPluginRows(smallPlugins, standardPlugins)
  assert.equal(JSON.stringify(smallPlugins), before, 'input rows must not be mutated')
  assert.deepEqual(merged.added.map((row) => row.id), ['tool-cordis', 'tool-document', 'tool-subagent-fork', 'tool-subagent-control'])
  assert.deepEqual(merged.plugins.map((row) => row.id), [
    'persona',
    'tool-subagent',
    'delegation',
    'tool-cordis',
    'tool-document',
    'tool-subagent-fork',
  ])
  const group = merged.plugins.find((row) => row.id === 'delegation')
  assert.deepEqual(group.config.map((row) => row.id), ['tool-subagent-control'])
  assert.equal(merged.plugins.find((row) => row.id === 'tool-subagent').config.provider, 'spawn')

  const again = mergeMissingPluginRows(merged.plugins, standardPlugins)
  assert.deepEqual(again.added, [])
  assert.deepEqual(again.plugins, merged.plugins)
  assert.deepEqual(missingPluginRows(smallPlugins, standardPlugins).map((row) => row.id), ['tool-cordis', 'tool-document', 'tool-subagent-fork', 'tool-subagent-control'])
})

test('NativePresetManager.list exposes the most complete reference and adds individual missing rows', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dspm-composition-'))
  try {
    const store = new NativeStore({
      file: join(dir, 'native.json'),
      limits: { maxPresets: 10, maxPersonaChars: 1000, maxSessionAssignments: 10 },
      logger: { info() {}, warn() {}, error() {}, debug() {} },
    })
    store.loadSync()
    const docs = new Map([
      ['standard', dumpPlugins(standardPlugins)],
      ['shorekeeper', dumpPlugins(smallPlugins)],
    ])
    const fake = {
      get(name) {
        if (name === 'profileContext') return { patchPath: join(dir, 'cordis.patch.yml') }
        if (name === 'agentPresets') return {
          defaultId: 'standard',
          async list() { return [{ id: 'standard', name: 'standard', order: 1 }, { id: 'shorekeeper', name: '守岸人', order: 2 }] },
          async readDocument(id) { return { content: docs.get(id) ?? '' } },
        }
        if (name === 'loader') return { entries: () => [] }
        return undefined
      },
      on() {},
    }
    const native = new NativePresetManager({ ctx: fake, store, logger: { info() {}, warn() {}, error() {}, debug() {} }, config: {} })
    const listed = await native.list()
    assert.equal(listed.compositionReference.id, 'standard')
    assert.equal(listed.compositionReference.rowCount, 7)
    const shore = listed.presets.find((preset) => preset.id === 'shorekeeper')
    assert.deepEqual(shore.missingPlugins.map((row) => row.id).sort(), [
      'tool-cordis',
      'tool-document',
      'tool-subagent-control',
      'tool-subagent-fork',
    ])
    assert.ok(shore.missingPlugins.every((row) => typeof row.key === 'string' && row.key.length > 0))
    const first = await native.addMissingRows({ plugins: shore.plugins, keys: [shore.missingPlugins[0].key] })
    assert.equal(first.reference.id, 'standard')
    assert.equal(first.added.length, 1)
    assert.equal(first.added[0].id, 'tool-cordis')
    assert.equal(first.plugins.length, 4)
    const child = shore.missingPlugins.find((row) => row.id === 'tool-subagent-control')
    const nested = await native.addMissingRows({ plugins: shore.plugins, keys: [child.key] })
    assert.equal(nested.added.length, 1)
    assert.deepEqual(nested.plugins.find((row) => row.id === 'delegation').config.map((row) => row.id), ['tool-subagent-control'])
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
