// Pure helpers behind the Save / Save as / New flow: telling whether a chart
// has changed, and suggesting names. No DOM or storage, so it's unit-tested.

import type { ChartConfig } from './types'

export const UNTITLED = 'Untitled chart'

// A short hash of everything visible in a chart. Two charts with the same
// fingerprint look the same, so comparing against the one taken at the last
// save answers "are there unsaved changes?" — including after an edit is
// undone. A hash rather than the JSON itself because it's also kept in the
// autosave, and a chart with a background photo runs to megabytes.
//
// Ids are left out (they're only runtime identity, and fresh defaults get new
// random ones), and keys are sorted, since deleting and re-adding a field
// changes key order but not the chart.
export function fingerprint(config: ChartConfig): string {
  return hash(JSON.stringify(config, (key, value) => {
    if (key === 'id') return undefined
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      return Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1)))
    }
    return value
  }))
}

// cyrb53: a small, fast, well-mixed 53-bit string hash (not cryptographic).
function hash(s: string): string {
  let h1 = 0xdeadbeef, h2 = 0x41c6ce57
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i)
    h1 = Math.imul(h1 ^ c, 2654435761)
    h2 = Math.imul(h2 ^ c, 1597334677)
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909)
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909)
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36)
}

export function isNameTaken(name: string, taken: string[]): boolean {
  const n = name.trim().toLowerCase()
  return taken.some(t => t.trim().toLowerCase() === n)
}

// `name`, or "name (2)", "name (3)"… if that's already used.
export function uniqueName(name: string, taken: string[]): string {
  let candidate = name
  for (let n = 2; isNameTaken(candidate, taken); n++) candidate = `${name} (${n})`
  return candidate
}

// "Gala" → "Gala (copy)" → "Gala (copy 2)"…, without stacking up suffixes when
// the chart being copied is itself a copy.
export function copyName(name: string, taken: string[]): string {
  const base = name.replace(/ \(copy(?: \d+)?\)$/, '')
  let candidate = `${base} (copy)`
  for (let n = 2; isNameTaken(candidate, taken); n++) candidate = `${base} (copy ${n})`
  return candidate
}

// What to offer in the Save as prompt. A title edited since the last save is
// the best clue to what the new chart is; otherwise it's a copy of this one.
export function suggestSaveAsName(
  name: string, title: string, savedTitle: string, taken: string[],
): string {
  const t = title.trim()
  if (t && t !== savedTitle.trim() && !isNameTaken(t, taken)) return t
  return copyName(name, taken)
}
