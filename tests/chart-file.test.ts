import { describe, expect, it } from 'vitest'
import { copyName, fingerprint, suggestSaveAsName, uniqueName } from '../src/chart-file'
import { cloneConfig, makeDefaultConfig, makeInstrument } from '../src/state'

describe('fingerprint', () => {
  it('matches for two fresh charts, whose ids differ', () => {
    const a = makeDefaultConfig(), b = makeDefaultConfig()
    expect(a.rows[0].id).not.toBe(b.rows[0].id)
    expect(fingerprint(a)).toBe(fingerprint(b))
  })

  it('ignores key order and undefined fields', () => {
    const a = makeDefaultConfig()
    const b = Object.fromEntries(Object.entries(cloneConfig(a)).reverse()) as unknown as typeof a
    b.titleOffsetX = undefined
    expect(fingerprint(b)).toBe(fingerprint(a))
  })

  it('changes with any visible edit, and changes back when it is reverted', () => {
    const c = makeDefaultConfig()
    const before = fingerprint(c)
    c.title = 'Something else'
    expect(fingerprint(c)).not.toBe(before)
    c.title = makeDefaultConfig().title
    expect(fingerprint(c)).toBe(before)

    c.rows[1].chairs[2].label = 'Fl 1'
    expect(fingerprint(c)).not.toBe(before)
    c.rows[1].chairs[2].label = makeDefaultConfig().rows[1].chairs[2].label
    expect(fingerprint(c)).toBe(before)

    c.instruments.push(makeInstrument('piano', 0, 270))
    const withPiano = fingerprint(c)
    expect(withPiano).not.toBe(before)
    c.instruments[0].distance += 1
    expect(fingerprint(c)).not.toBe(withPiano)
  })

  it('is unaffected by the sidebar filling in optional fields', () => {
    // readInputs() in main.ts writes these whenever any sidebar field changes.
    const filledIn = { ...makeDefaultConfig(), titleGap: 0, showSummary: true, riserStepHeight: 20 }
    expect(fingerprint(filledIn)).toBe(fingerprint(makeDefaultConfig()))
  })

  it('notices a changed background photo', () => {
    const a = { ...makeDefaultConfig(), backgroundImage: 'data:image/png;base64,AAAA' }
    const b = { ...makeDefaultConfig(), backgroundImage: 'data:image/png;base64,AAAB' }
    expect(fingerprint(a)).not.toBe(fingerprint(b))
  })
})

describe('chart names', () => {
  it('numbers a name that is already used, ignoring case', () => {
    expect(uniqueName('Gala', [])).toBe('Gala')
    expect(uniqueName('Gala', ['gala', 'Gala (2)'])).toBe('Gala (3)')
  })

  it('names copies without stacking suffixes', () => {
    expect(copyName('Gala', ['Gala'])).toBe('Gala (copy)')
    expect(copyName('Gala (copy)', ['Gala', 'Gala (copy)'])).toBe('Gala (copy 2)')
    expect(copyName('Gala (copy 2)', ['Gala (copy)', 'Gala (copy 2)'])).toBe('Gala (copy 3)')
  })

  it('suggests a newly edited title for Save as, else a copy name', () => {
    expect(suggestSaveAsName('Gala', 'Spring Tour', 'Gala', ['Gala'])).toBe('Spring Tour')
    expect(suggestSaveAsName('Gala', 'Gala', 'Gala', ['Gala'])).toBe('Gala (copy)')
    expect(suggestSaveAsName('Gala', '  ', 'Gala', ['Gala'])).toBe('Gala (copy)')
    expect(suggestSaveAsName('Gala', 'Tour', 'Gala', ['Gala', 'tour'])).toBe('Gala (copy)')
  })
})
