// Where each tab keeps its recovery copy: the autosaved chart on screen, so a
// refresh, crash or closed tab doesn't lose work. This module decides which
// copy belongs to which tab; what's in one is main.ts's business, apart from
// `dirty` and `usedAt`. No UI, and the browser features are passed in, so the
// unit tests can run several tabs side by side.
//
// Every tab has an id, kept in sessionStorage (which survives a refresh, and is
// separate for each tab), and a copy in localStorage under that id. That isn't
// enough to tell whether a copy is in use, because sessionStorage comes along
// when a tab is duplicated, and is gone once a tab closes. So each tab also
// holds a Web Lock named after its id for as long as it's open. The browser
// frees it however the tab ends, crashes included. A copy nobody holds the lock
// for is an ORPHAN: its tab has closed (or the browser unloaded it to save
// memory, in which case it may still come back for it).
//
// Never read-then-write another tab's copy without holding its lock.

const LEGACY_KEY = 'stageplan_working_chart'   // the one copy all tabs used to share
const COPY_PREFIX = LEGACY_KEY + ':'
const TAB_ID_KEY = 'stageplan_tab'
const TAB_LOCK_PREFIX = 'stageplan_tab:'
const STARTUP_LOCK = 'stageplan_startup'

// A refreshed page can start before the old one's lock is freed, so wait a
// moment before deciding this is a duplicate of a tab that's still open.
const OWN_LOCK_WAIT = 700
const STARTUP_LOCK_WAIT = 3000

type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem' | 'key' | 'length'>
type Locks = Pick<LockManager, 'request' | 'query'>

export interface RecoveryEnv {
  local: Store | null      // null = the browser blocks it
  session: Store | null
  locks: Locks | null      // null = not supported (older browsers)
}

export interface Claim {
  raw: string | null       // the copy to start from, if any
  source:
    | 'own'        // this tab again, after a refresh
    | 'duplicate'  // a duplicated tab: starts from the original's copy
    | 'resumed'    // a new tab carrying on from the last one closed
    | 'new'        // a new tab starting afresh
    | 'shared'     // no Web Locks: all tabs share one copy, as they used to
}

export interface Orphan {
  id: string
  raw: string
  usedAt: number
  unsaved: boolean
}

// What this module needs to know about a copy. null = unreadable.
function inspect(raw: string): { usedAt: number; unsaved: boolean } | null {
  try {
    const w = JSON.parse(raw) as { config?: unknown; usedAt?: unknown; dirty?: unknown }
    if (!w || typeof w !== 'object' || !w.config) return null
    // If it doesn't say, assume there's work in it.
    return { usedAt: typeof w.usedAt === 'number' ? w.usedAt : 0, unsaved: w.dirty !== false }
  } catch { return null }
}

export class Recovery {
  private id: string | null = null
  private key: string | null = null   // where this tab's copy goes

  constructor(private env: RecoveryEnv) {}

  /** Work out which copy is this tab's. Call once, before write(). */
  async claim(): Promise<Claim> {
    if (!this.env.locks) return this.share()

    const id = this.read(this.env.session, TAB_ID_KEY)
    if (id) {
      if (await this.hold(id, OWN_LOCK_WAIT)) {
        this.use(id)
        return { raw: this.read(this.env.local, COPY_PREFIX + id), source: 'own' }
      }
      const raw = this.read(this.env.local, COPY_PREFIX + id)
      return await this.useNewId() ? { raw, source: 'duplicate' } : this.share()
    }
    // One new tab at a time, or two opened together could each see no others
    // open and both resume something.
    return this.duringStartup(() => this.claimForNewTab())
  }

  private async claimForNewTab(): Promise<Claim> {
    // Left by the version where all tabs shared one copy: move it to this tab.
    // That version's tabs have no id, so this is also how they pick their
    // chart up when they refresh into this one.
    const legacy = this.read(this.env.local, LEGACY_KEY)
    if (legacy !== null) {
      if (!await this.useNewId()) return this.share()
      this.moveLegacyCopy(legacy)
      return { raw: legacy, source: 'resumed' }
    }
    // With other tabs open this is an extra one, so start afresh. Otherwise
    // the app is being reopened, so carry on from the last tab used.
    if ((await this.openTabs()).size === 0) {
      for (const orphan of await this.orphans()) {
        if (await this.hold(orphan.id)) {
          this.use(orphan.id)
          return { raw: this.read(this.env.local, this.key!), source: 'resumed' }
        }
      }
    }
    return await this.useNewId() ? { raw: null, source: 'new' } : this.share()
  }

  /** Save this tab's copy. Throws if it can't be stored (e.g. out of space). */
  write(raw: string) {
    if (!this.key || !this.env.local) throw new Error('No storage for a recovery copy')
    this.env.local.setItem(this.key, raw)
  }

  /** Readable copies that no open tab is using, most recently used first. */
  async orphans(): Promise<Orphan[]> {
    const { local, locks } = this.env
    if (!local || !locks) return []
    const open = await this.openTabs()
    const found: Orphan[] = []
    for (const id of this.copyIds()) {
      if (id === this.id || open.has(id)) continue
      const raw = this.read(local, COPY_PREFIX + id)
      const info = raw === null ? null : inspect(raw)
      if (raw !== null && info) found.push({ id, raw, ...info })
    }
    return found.sort((a, b) => b.usedAt - a.usedAt)
  }

  /**
   * Hand an orphan's copy to `accept`, and delete it if that returns true.
   * Returns false if it wasn't accepted, or it's gone or back in use.
   */
  async take(id: string, accept: (raw: string) => boolean): Promise<boolean> {
    const { local, locks } = this.env
    if (!local || !locks || id === this.id) return false
    // Holding the lock keeps its tab from coming back for it meanwhile.
    return locks.request(TAB_LOCK_PREFIX + id, { ifAvailable: true }, async lock => {
      if (!lock) return false
      const raw = this.read(local, COPY_PREFIX + id)
      if (raw === null || !accept(raw)) return false
      local.removeItem(COPY_PREFIX + id)
      return true
    })
  }

  /**
   * Delete orphans that have no unsaved work and haven't been used for
   * `olderThan` ms. Unsaved work is never deleted here. Returns how many went.
   */
  async prune(olderThan: number, now = Date.now()): Promise<number> {
    let removed = 0
    for (const orphan of await this.orphans()) {
      const gone = await this.take(orphan.id, raw => {
        const info = inspect(raw)   // checked again now that it's locked
        return info !== null && !info.unsaved && now - info.usedAt >= olderThan
      })
      if (gone) removed++
    }
    return removed
  }

  // --- Internals ---

  private use(id: string) {
    this.id = id
    this.key = COPY_PREFIX + id
    // If this fails, a refresh counts as a new tab, which is still safe.
    try { this.env.session?.setItem(TAB_ID_KEY, id) } catch { /* see above */ }
  }

  private async useNewId(): Promise<boolean> {
    const id = crypto.randomUUID()
    if (!await this.hold(id)) return false   // locks don't work here after all
    this.use(id)
    return true
  }

  private share(): Claim {
    this.key = LEGACY_KEY
    return { raw: this.read(this.env.local, LEGACY_KEY), source: 'shared' }
  }

  private moveLegacyCopy(raw: string) {
    const local = this.env.local!
    try {
      // Remove it first: with a big photo, there isn't room for both.
      local.removeItem(LEGACY_KEY)
      local.setItem(this.key!, raw)
    } catch {
      try { local.setItem(LEGACY_KEY, raw) } catch { /* it's still on screen */ }
    }
  }

  private read(store: Store | null, key: string): string | null {
    try { return store?.getItem(key) ?? null } catch { return null }
  }

  private copyIds(): string[] {
    const local = this.env.local!
    const ids: string[] = []
    for (let i = 0; i < local.length; i++) {
      const key = local.key(i)
      if (key?.startsWith(COPY_PREFIX)) ids.push(key.slice(COPY_PREFIX.length))
    }
    return ids
  }

  private async openTabs(): Promise<Set<string>> {
    const { held = [] } = await this.env.locks!.query()
    return new Set(held.flatMap(l =>
      l.name?.startsWith(TAB_LOCK_PREFIX) ? [l.name.slice(TAB_LOCK_PREFIX.length)] : []))
  }

  // Take a tab id's lock and keep it until this tab goes away, waiting up to
  // `wait` ms for it. Resolves as soon as it's known whether we got it.
  private hold(id: string, wait = 0): Promise<boolean> {
    return new Promise(resolve => {
      const giveUp = new AbortController()
      const timer = wait ? setTimeout(() => giveUp.abort(), wait) : undefined
      this.env.locks!.request(
        TAB_LOCK_PREFIX + id,
        wait ? { signal: giveUp.signal } : { ifAvailable: true },
        lock => {
          clearTimeout(timer)
          resolve(lock !== null)
          return lock ? new Promise<void>(() => {}) : undefined   // never settles
        },
      ).catch(() => resolve(false))
    })
  }

  private async duringStartup<T>(action: () => Promise<T>): Promise<T> {
    const giveUp = new AbortController()
    const timer = setTimeout(() => giveUp.abort(), STARTUP_LOCK_WAIT)
    let started = false
    try {
      return await this.env.locks!.request(STARTUP_LOCK, { signal: giveUp.signal }, () => {
        started = true
        clearTimeout(timer)
        return action()
      })
    } catch (err) {
      if (started) throw err
      return action()   // another tab is stuck: carry on without taking turns
    }
  }
}

/** The real browser features, or null for any that are blocked or missing. */
export function browserEnv(): RecoveryEnv {
  const attempt = <T>(get: () => T | undefined): T | null => {
    try { return get() ?? null } catch { return null }
  }
  return {
    local: attempt(() => localStorage),
    session: attempt(() => sessionStorage),
    locks: attempt(() => navigator.locks),
  }
}
