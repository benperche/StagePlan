import { beforeEach, describe, expect, it } from 'vitest'
import { Recovery, type RecoveryEnv } from '../src/recovery'

class FakeStore {
  map = new Map<string, string>()
  constructor(public quota = Infinity) {}
  get length() { return this.map.size }
  key(i: number) { return [...this.map.keys()][i] ?? null }
  getItem(k: string) { return this.map.get(k) ?? null }
  removeItem(k: string) { this.map.delete(k) }
  setItem(k: string, v: string) {
    const others = [...this.map].reduce((n, [key, val]) => n + (key === k ? 0 : val.length), 0)
    if (others + v.length > this.quota) throw new Error('QuotaExceededError')
    this.map.set(k, v)
  }
}

// Enough of the Web Locks API: exclusive locks, a queue, ifAvailable, abort
// signals, query, and freeing everything a tab holds when it closes.
class FakeLocks {
  held = new Map<string, object>()
  queue: Array<{ name: string; grant: () => void }> = []

  forTab(tab: object): NonNullable<RecoveryEnv['locks']> {
    const request = (name: string, opts: LockOptions, cb: (lock: Lock | null) => unknown) =>
      new Promise((resolve, reject) => {
        const grant = () => {
          this.held.set(name, tab)
          Promise.resolve(cb({ name, mode: 'exclusive' } as Lock))
            .then(resolve, reject)
            .finally(() => { if (this.held.get(name) === tab) this.free(name) })
        }
        if (!this.held.has(name)) return grant()
        if (opts.ifAvailable) return void Promise.resolve(cb(null)).then(resolve, reject)
        const waiting = { name, grant }
        this.queue.push(waiting)
        opts.signal?.addEventListener('abort', () => {
          const i = this.queue.indexOf(waiting)
          if (i >= 0) { this.queue.splice(i, 1); reject(new Error('AbortError')) }
        })
      })
    const query = async () => ({ held: [...this.held.keys()].map(name => ({ name })), pending: [] })
    return { request, query } as unknown as NonNullable<RecoveryEnv['locks']>
  }
  free(name: string) {
    this.held.delete(name)
    const i = this.queue.findIndex(w => w.name === name)
    if (i >= 0) this.queue.splice(i, 1)[0].grant()
  }
  closeTab(tab: object) {
    for (const [name, owner] of [...this.held]) if (owner === tab) this.free(name)
  }
}

let local: FakeStore, locks: FakeLocks
beforeEach(() => { local = new FakeStore(); locks = new FakeLocks() })

// A page in a tab. `session` is the tab's sessionStorage: pass the same one
// for a refresh, or a copy of it for a duplicated tab.
async function open(session = new FakeStore()) {
  const page = {}
  const recovery = new Recovery({ local, session, locks: locks.forTab(page) } as unknown as RecoveryEnv)
  const claim = await recovery.claim()
  return { recovery, session, claim, close: () => locks.closeTab(page) }
}
const duplicate = (s: FakeStore) => { const d = new FakeStore(); d.map = new Map(s.map); return d }
const copy = (name: string, usedAt = 1, dirty: boolean | undefined = true) =>
  JSON.stringify({ config: { rows: [] }, name, usedAt, dirty })
const nameOf = (raw: string | null) => (raw === null ? null : JSON.parse(raw).name)

describe('each tab keeps its own copy', () => {
  it('gives two open tabs separate copies, each back after a refresh', async () => {
    const a = await open()
    a.recovery.write(copy('A'))
    const b = await open()
    expect(b.claim).toEqual({ raw: null, source: 'new' })
    b.recovery.write(copy('B'))   // last to write: used to win in both tabs

    a.close()
    const a2 = await open(a.session)
    expect([a2.claim.source, nameOf(a2.claim.raw)]).toEqual(['own', 'A'])
    b.close()
    const b2 = await open(b.session)
    expect([b2.claim.source, nameOf(b2.claim.raw)]).toEqual(['own', 'B'])
  })

  it('waits for the old page when a refresh starts before its lock is freed', async () => {
    const a = await open()
    a.recovery.write(copy('A'))
    setTimeout(a.close, 100)
    const a2 = await open(a.session)
    expect([a2.claim.source, nameOf(a2.claim.raw)]).toEqual(['own', 'A'])
    expect(await a2.recovery.orphans()).toEqual([])
  })

  it('starts a duplicated tab from the same chart, then keeps them apart', async () => {
    const a = await open()
    a.recovery.write(copy('A'))
    const d = await open(duplicate(a.session))
    expect([d.claim.source, nameOf(d.claim.raw)]).toEqual(['duplicate', 'A'])
    d.recovery.write(copy('D'))

    a.close(); d.close()
    expect(nameOf((await open(a.session)).claim.raw)).toBe('A')
    expect(nameOf((await open(d.session)).claim.raw)).toBe('D')
  })
})

describe('reopening', () => {
  it('resumes the most recently used tab, leaving the others as orphans', async () => {
    const a = await open(), b = await open(), c = await open()
    a.recovery.write(copy('A', 10))
    b.recovery.write(copy('B', 30))
    c.recovery.write(copy('C', 20))
    a.close(); b.close(); c.close()

    const next = await open()
    expect([next.claim.source, nameOf(next.claim.raw)]).toEqual(['resumed', 'B'])
    expect((await next.recovery.orphans()).map(o => nameOf(o.raw))).toEqual(['C', 'A'])
  })

  it('starts an extra tab afresh, even if there are orphans', async () => {
    const a = await open(), b = await open()
    a.recovery.write(copy('A'))
    b.close()
    b.recovery.write(copy('B'))
    const c = await open()
    expect(c.claim.source).toBe('new')
    expect((await c.recovery.orphans()).map(o => nameOf(o.raw))).toEqual(['B'])
  })

  it('never gives one copy to two tabs opened together', async () => {
    const a = await open()
    a.recovery.write(copy('A'))
    a.close()
    const [x, y] = await Promise.all([open(), open()])
    expect([x.claim.source, y.claim.source].sort()).toEqual(['new', 'resumed'])
  })

  it('treats a tab whose copy was resumed elsewhere as a duplicate', async () => {
    // e.g. the browser unloaded a background tab, and the app was then
    // reopened in a new one before going back to it.
    const a = await open()
    a.recovery.write(copy('A'))
    a.close()
    const b = await open()
    expect(b.claim.source).toBe('resumed')
    b.recovery.write(copy('A, edited'))

    const a2 = await open(a.session)
    expect([a2.claim.source, nameOf(a2.claim.raw)]).toEqual(['duplicate', 'A, edited'])
    a2.recovery.write(copy('A2'))
    b.close()
    expect(nameOf((await open(b.session)).claim.raw)).toBe('A, edited')
  })

  it('skips unreadable copies', async () => {
    local.setItem('stageplan_working_chart:bad', '{not json')
    local.setItem('stageplan_working_chart:empty', 'null')
    expect((await open()).claim).toEqual({ raw: null, source: 'new' })
  })
})

describe('taking and pruning orphans', () => {
  it('takes an orphan once, and never from an open tab', async () => {
    const a = await open(), b = await open()
    b.recovery.write(copy('B'))
    const id = b.session.getItem('stageplan_tab')!
    expect(await a.recovery.take(id, () => true)).toBe(false)   // still open
    b.close()
    expect(await a.recovery.take(id, () => false)).toBe(false)  // not accepted: kept
    expect(await a.recovery.take(id, raw => nameOf(raw) === 'B')).toBe(true)
    expect(await a.recovery.take(id, () => true)).toBe(false)   // already gone
    expect((await open(b.session)).claim).toEqual({ raw: null, source: 'own' })
  })

  it('only prunes old orphans with nothing unsaved', async () => {
    const tabs = [await open(), await open(), await open(), await open(), await open()]
    const copies = [
      copy('open', 0, false), copy('old unsaved', 0, true), copy('unknown', 0, undefined),
      copy('old saved', 0, false), copy('recent saved', 950, false),
    ]
    tabs.forEach((t, i) => t.recovery.write(copies[i]))
    tabs.slice(1).forEach(t => t.close())
    expect(await tabs[0].recovery.prune(100, 1000)).toBe(1)
    expect([...local.map.values()].map(nameOf).sort())
      .toEqual(['old unsaved', 'open', 'recent saved', 'unknown'])
  })
})

describe('older versions and browsers', () => {
  it("moves the old shared copy to the first tab, even when there's only room for one", async () => {
    const legacy = copy('Old', 0, undefined)
    local.quota = legacy.length + 5
    local.setItem('stageplan_working_chart', legacy)
    const a = await open()
    expect([a.claim.source, a.claim.raw]).toEqual(['resumed', legacy])
    expect(local.getItem('stageplan_working_chart')).toBeNull()
    expect([...local.map.values()]).toEqual([legacy])
    expect((await open()).claim.source).toBe('new')
  })

  it('shares one copy without Web Locks, as before', async () => {
    const env = { local, session: new FakeStore(), locks: null } as unknown as RecoveryEnv
    const a = new Recovery(env)
    await a.claim()
    a.write(copy('A'))
    const claim = await new Recovery({ ...env, session: new FakeStore() } as unknown as RecoveryEnv).claim()
    expect([claim.source, nameOf(claim.raw)]).toEqual(['shared', 'A'])
    expect(await a.orphans()).toEqual([])
  })

  it('copes with blocked storage', async () => {
    const r = new Recovery({ local: null, session: null, locks: locks.forTab({}) })
    expect((await r.claim()).raw).toBeNull()
    expect(() => r.write('x')).toThrow()
    expect(await r.orphans()).toEqual([])
  })
})
