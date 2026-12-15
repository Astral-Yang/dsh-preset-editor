/**
 * Pure helpers for comparing native Agent-preset plugin compositions.
 * @module dsh-preset-editor/composition
 */

import { cloneJson, isPlainObject } from './util.js'

/** Whether two rows identify the same plugin entry. */
function sameRow(left, right) {
  if (!isPlainObject(left) || !isPlainObject(right)) return false
  const leftId = typeof left.id === 'string' ? left.id : ''
  const rightId = typeof right.id === 'string' ? right.id : ''
  if (leftId && rightId) {
    if (leftId !== rightId) return false
    if (typeof left.name === 'string' && typeof right.name === 'string' && left.name && right.name) {
      return left.name === right.name
    }
    return true
  }
  return Boolean(typeof left.name === 'string' && typeof right.name === 'string' && left.name && right.name && left.name === right.name)
}

/** Stable key for one plugin row, used by the individual add action. */
export function pluginRowKey(row) {
  return JSON.stringify([typeof row?.id === 'string' ? row.id : '', typeof row?.name === 'string' ? row.name : ''])
}

/** Count plugin rows, including rows nested inside Cordis groups. */
export function countPluginRows(rows) {
  if (!Array.isArray(rows)) return 0
  let count = 0
  for (const row of rows) {
    if (!isPlainObject(row)) continue
    count += 1
    if (row.group === true && Array.isArray(row.config)) count += countPluginRows(row.config)
  }
  return count
}

function compareCandidates(left, right) {
  if (left.rowCount !== right.rowCount) return right.rowCount - left.rowCount
  const leftStandard = left.preset.id === 'standard' ? 0 : 1
  const rightStandard = right.preset.id === 'standard' ? 0 : 1
  if (leftStandard !== rightStandard) return leftStandard - rightStandard
  const leftBuiltIn = left.preset.builtIn ? 0 : 1
  const rightBuiltIn = right.preset.builtIn ? 0 : 1
  if (leftBuiltIn !== rightBuiltIn) return leftBuiltIn - rightBuiltIn
  const leftOrder = Number.isFinite(left.preset.order) ? left.preset.order : 0
  const rightOrder = Number.isFinite(right.preset.order) ? right.preset.order : 0
  if (leftOrder !== rightOrder) return leftOrder - rightOrder
  return String(left.preset.id).localeCompare(String(right.preset.id))
}

/**
 * Pick the most complete readable preset composition.
 * Ties prefer `standard`, then built-in presets, then roster order/id.
 * @returns {{ preset: object, rowCount: number } | null}
 */
export function selectMostCompletePreset(presets) {
  let best = null
  for (const preset of Array.isArray(presets) ? presets : []) {
    if (!isPlainObject(preset) || !Array.isArray(preset.plugins)) continue
    if (preset.broken || preset.pluginError || preset.missing) continue
    const rowCount = countPluginRows(preset.plugins)
    if (rowCount === 0) continue
    const candidate = { preset, rowCount }
    if (!best || compareCandidates(candidate, best) < 0) best = candidate
  }
  return best
}

function summaryOf(row) {
  return {
    key: pluginRowKey(row),
    id: typeof row.id === 'string' ? row.id : '',
    name: typeof row.name === 'string' ? row.name : '',
    ...(row.group === true ? { group: true } : {}),
  }
}

function collectAdded(row, added) {
  added.push(summaryOf(row))
  if (row.group === true && Array.isArray(row.config)) {
    for (const child of row.config) {
      if (isPlainObject(child)) collectAdded(child, added)
    }
  }
}

function appendMissing(target, reference, added) {
  for (const referenceRow of reference) {
    if (!isPlainObject(referenceRow)) continue
    const existing = target.find((row) => sameRow(row, referenceRow))
    if (referenceRow.group === true && Array.isArray(referenceRow.config)) {
      if (existing && isPlainObject(existing) && existing.group === true) {
        if (!Array.isArray(existing.config)) existing.config = []
        appendMissing(existing.config, referenceRow.config, added)
      } else if (!existing) {
        const copy = cloneJson(referenceRow)
        target.push(copy)
        collectAdded(copy, added)
      }
      continue
    }
    if (existing) continue
    const copy = cloneJson(referenceRow)
    target.push(copy)
    added.push(summaryOf(copy))
  }
}

/** Pick selected reference rows while preserving the group path to each row. */
export function selectReferenceRows(referenceRows, keys) {
  const wanted = new Set(Array.isArray(keys) ? keys : [])
  const pick = (rows) => {
    const picked = []
    for (const row of Array.isArray(rows) ? rows : []) {
      if (!isPlainObject(row)) continue
      if (wanted.has(pluginRowKey(row))) {
        picked.push(cloneJson(row))
        continue
      }
      if (row.group === true && Array.isArray(row.config)) {
        const children = pick(row.config)
        if (children.length > 0) picked.push({ ...cloneJson(row), config: children })
      }
    }
    return picked
  }
  return pick(referenceRows)
}

/** Return the rows present in `referenceRows` but absent from `currentRows`. */
export function missingPluginRows(currentRows, referenceRows) {
  const plugins = cloneJson(Array.isArray(currentRows) ? currentRows : [])
  const added = []
  appendMissing(plugins, Array.isArray(referenceRows) ? referenceRows : [], added)
  return added
}

/** Merge missing rows into a draft composition without mutating either input. */
export function mergeMissingPluginRows(currentRows, referenceRows) {
  const plugins = cloneJson(Array.isArray(currentRows) ? currentRows : [])
  const added = []
  appendMissing(plugins, Array.isArray(referenceRows) ? referenceRows : [], added)
  return { plugins, added }
}
