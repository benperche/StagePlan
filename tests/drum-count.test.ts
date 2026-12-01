import { describe, expect, it } from 'vitest'
import { drumCount, drumCountRange } from '../src/instrument-glyphs'
import { makeInstrument } from '../src/state'

describe('drumCount', () => {
  it('uses the default when none is stored', () => {
    // Congas added before they had a count are pairs.
    expect(drumCount({ type: 'congas' })).toBe(2)
    expect(drumCount({ type: 'timpani' })).toBe(4)
  })

  it('keeps counts whole and in range for each instrument', () => {
    expect([0, 1, 2.6, 4, 9].map(count => drumCount({ type: 'congas', count }))).toEqual([1, 1, 3, 4, 4])
    expect([1, 2, 6, 7].map(count => drumCount({ type: 'timpani', count }))).toEqual([2, 2, 6, 6])
  })

  it('only applies to instruments that come in sets', () => {
    expect(drumCountRange('bongos')).toBeNull()
    expect(drumCount({ type: 'snare', count: 3 })).toBe(0)
  })
})

describe('makeInstrument', () => {
  it('stores the default count only for instruments that have one', () => {
    expect(makeInstrument('congas', 0, 270).count).toBe(2)
    expect(makeInstrument('timpani', 0, 270).count).toBe(4)
    expect(makeInstrument('bongos', 0, 270)).not.toHaveProperty('count')
  })
})
