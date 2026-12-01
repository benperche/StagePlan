import { describe, expect, it } from 'vitest'
import { countSeating } from '../src/seating-totals'
import { makeChair, makeRow } from '../src/state'
import type { Chair, FixedInstrument, Row } from '../src/types'

const row = (...chairs: Partial<Chair>[]): Row => ({
  ...makeRow(0, '1'),
  chairs: chairs.map(c => ({ ...makeChair(), hasStand: false, standAfter: false, ...c })),
})
const inst = (type: FixedInstrument['type'], extra: Partial<FixedInstrument> = {}): FixedInstrument =>
  ({ id: type, type, angle: 0, distance: 100, rotation: 0, ...extra })

describe('countSeating', () => {
  it('counts each seat type and skips hidden chairs', () => {
    const t = countSeating({
      rows: [row({ hasStand: true }, { isStool: true }, { noSeat: true, hasStand: true }, { enabled: false, hasStand: true })],
      instruments: [],
    })
    expect(t).toEqual({ chairs: 1, stools: 1, standing: 1, stands: 2, hasExtras: false })
  })

  it('counts a shared desk stand once, and only when both seats are filled', () => {
    expect(countSeating({ rows: [row({ standAfter: true }, {})], instruments: [] }).stands).toBe(1)
    expect(countSeating({ rows: [row({ standAfter: true }, { enabled: false })], instruments: [] }).stands).toBe(0)
  })

  it('includes standalone chairs, stools and music stands', () => {
    const t = countSeating({
      rows: [row({}, {})],
      instruments: [inst('chair'), inst('stool'), inst('stand'), inst('stand')],
    })
    expect(t).toEqual({ chairs: 3, stools: 1, standing: 0, stands: 2, hasExtras: true })
  })

  it('includes a stand attached to an instrument, and a timpani stool', () => {
    const t = countSeating({
      rows: [row({})],
      instruments: [inst('mallet', { hasStand: true }), inst('timpani', { stool: true, hasStand: true })],
    })
    expect(t).toEqual({ chairs: 1, stools: 1, standing: 0, stands: 2, hasExtras: true })
  })

  it('ignores instruments that bring no seats or music stands', () => {
    const t = countSeating({ rows: [row({})], instruments: [inst('piano'), inst('microphone', { micStand: true })] })
    expect(t).toEqual({ chairs: 1, stools: 0, standing: 0, stands: 0, hasExtras: false })
  })
})
