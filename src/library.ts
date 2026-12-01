// Browser-only chart library backed by IndexedDB. Charts and folders are
// stored in two separate object stores; folders can exist independently
// of charts so the user can set up a folder structure first and assign
// later. All data lives in this browser — clearing browser data wipes
// the library, which is why the Library tab carries a prominent warning
// and pushes users toward downloading backup files.

import { copyName } from './chart-file'
import type { ChartConfig } from './types'

const DB_NAME = 'stageplan'
const DB_VERSION = 1

export interface SavedChart {
  id: string             // crypto.randomUUID
  // The chart's name in My charts. Separate from config.title (what's printed
  // on the chart): saving never changes it, only renaming does.
  title: string
  folder: string         // '' = unfiled / root
  createdAt: number      // Date.now()
  updatedAt: number      // when the contents were last saved (not renamed/moved)
  config: ChartConfig
  // The version the last save replaced, so an accidental save can be undone
  // even after the tab has closed. Absent until a chart is first saved over.
  previous?: { config: ChartConfig; savedAt: number }
}

export interface Folder {
  name: string
}

let dbPromise: Promise<IDBDatabase> | null = null
function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION)
    req.onupgradeneeded = () => {
      const db = req.result
      if (!db.objectStoreNames.contains('charts')) {
        db.createObjectStore('charts', { keyPath: 'id' })
      }
      if (!db.objectStoreNames.contains('folders')) {
        db.createObjectStore('folders', { keyPath: 'name' })
      }
    }
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
  return dbPromise
}

/**
 * Wrap one IDBRequest as a promise inside a one-shot transaction. Settles with
 * the TRANSACTION, not the request: running out of storage only shows up when
 * the transaction commits, so a write whose request succeeded can still be
 * thrown away — and we'd have told the user it was saved.
 */
function run<T>(storeName: string, mode: IDBTransactionMode,
                action: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return openDb().then(db => new Promise<T>((resolve, reject) => {
    const tx = db.transaction(storeName, mode)
    const req = action(tx.objectStore(storeName))
    tx.oncomplete = () => resolve(req.result)
    tx.onabort = () => reject(tx.error ?? req.error)
  }))
}

// --- Charts ---

export async function listCharts(): Promise<SavedChart[]> {
  return (await run<SavedChart[]>('charts', 'readonly', s => s.getAll()))
    .sort((a, b) => b.updatedAt - a.updatedAt)
}

export async function loadChart(id: string): Promise<SavedChart | undefined> {
  return run<SavedChart | undefined>('charts', 'readonly', s => s.get(id))
}

/** Add a new chart and return its id. */
export async function createChart(name: string, folder: string, config: ChartConfig): Promise<string> {
  const now = Date.now()
  const record: SavedChart = {
    id: crypto.randomUUID(), title: name, folder, createdAt: now, updatedAt: now, config,
  }
  await run('charts', 'readwrite', s => s.put(record))
  return record.id
}

/**
 * Save over an existing chart, keeping its name and folder, and keeping the
 * version being replaced as `previous`. Callers must skip this when nothing
 * has changed, or a repeated save would replace `previous` with an identical
 * copy. If there isn't room for both versions, the new one wins.
 */
export async function updateChart(
  id: string, config: ChartConfig,
): Promise<'saved' | 'saved-without-previous' | 'missing'> {
  const existing = await loadChart(id)
  if (!existing) return 'missing'
  const { previous: _older, ...rest } = existing
  const record: SavedChart = { ...rest, config, updatedAt: Date.now() }
  try {
    await run('charts', 'readwrite', s => s.put({
      ...record, previous: { config: existing.config, savedAt: existing.updatedAt },
    }))
    return 'saved'
  } catch (err) {
    if ((err as DOMException | null)?.name !== 'QuotaExceededError') throw err
    await run('charts', 'readwrite', s => s.put(record))
    return 'saved-without-previous'
  }
}

/**
 * Swap a chart's saved version with its previous one, so restoring can itself
 * be reversed. Returns the updated record, or null if there's nothing to
 * restore.
 */
export async function restorePrevious(id: string): Promise<SavedChart | null> {
  const chart = await loadChart(id)
  if (!chart?.previous) return null
  const record: SavedChart = {
    ...chart,
    config: chart.previous.config,
    updatedAt: Date.now(),
    previous: { config: chart.config, savedAt: chart.updatedAt },
  }
  await run('charts', 'readwrite', s => s.put(record))
  return record
}

export async function deleteChart(id: string): Promise<void> {
  await run('charts', 'readwrite', s => s.delete(id))
}

export async function duplicateChart(id: string): Promise<string | null> {
  const charts = await listCharts()
  const chart = charts.find(c => c.id === id)
  if (!chart) return null
  return createChart(copyName(chart.title, charts.map(c => c.title)), chart.folder, chart.config)
}

export async function renameChart(id: string, newTitle: string): Promise<void> {
  const chart = await loadChart(id)
  if (!chart) return
  await run('charts', 'readwrite', s => s.put({ ...chart, title: newTitle }))
}

export async function moveChart(id: string, folder: string): Promise<void> {
  const chart = await loadChart(id)
  if (!chart) return
  await run('charts', 'readwrite', s => s.put({ ...chart, folder }))
}

// --- Folders ---

export async function listFolders(): Promise<string[]> {
  const arr = await run<Folder[]>('folders', 'readonly', s => s.getAll())
  return arr.map(f => f.name).sort()
}

export async function createFolder(name: string): Promise<void> {
  await run('folders', 'readwrite', s => s.put({ name }))
}

/**
 * Delete a folder. Charts that were in it become "unfiled" (folder set
 * to ''). This keeps the user's data — they just need to re-file the
 * charts if they want.
 */
export async function deleteFolder(name: string): Promise<void> {
  const charts = await listCharts()
  for (const c of charts) {
    if (c.folder === name) await moveChart(c.id, '')
  }
  await run('folders', 'readwrite', s => s.delete(name))
}
