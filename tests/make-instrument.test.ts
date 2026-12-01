import { describe, expect, it } from 'vitest'
import { makeInstrument } from '../src/state'

// Stored angles are in the unflipped frame (y down): sin > 0 is in front of
// the conductor, sin < 0 is the chairs' side. The renderer mirrors them when
// the chart is flipped, so one stored position is right either way up.
describe('makeInstrument', () => {
  it.each(['microphone', 'stand', 'chair', 'stool'] as const)(
    'places a %s in front of the conductor, away from the chairs', type => {
      const inst = makeInstrument(type, 0, 270)
      expect(inst.angle).toBeCloseTo(Math.PI / 2)
      expect(inst.distance).toBe(110)
    })

  it.each(['timpani', 'bongos', 'congas'] as const)('places %s behind the back row', type => {
    const inst = makeInstrument(type, 0, 270)
    expect(Math.sin(inst.angle)).toBeLessThan(0)
    expect(inst.distance).toBeGreaterThan(270)
  })

  it('staggers repeats so they do not stack', () => {
    expect(makeInstrument('stand', 1, 270).distance).toBeGreaterThan(makeInstrument('stand', 0, 270).distance)
  })
})
