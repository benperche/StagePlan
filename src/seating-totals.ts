// Equipment counts for the seating summary. Pure — no canvas/DOM — so the
// counting rules are unit-testable apart from how the summary is drawn.

import type { ChartConfig } from './types'

export interface SeatingTotals {
  chairs: number
  stools: number
  standing: number   // standing players (no seat, but still a place)
  stands: number     // music stands
  // True when fixed instruments contributed any of the above. Those aren't in
  // the per-row lines, so the summary needs its Total line to show them.
  hasExtras: boolean
}

export function countSeating(config: Pick<ChartConfig, 'rows' | 'instruments'>): SeatingTotals {
  const t: SeatingTotals = { chairs: 0, stools: 0, standing: 0, stands: 0, hasExtras: false }
  for (const row of config.rows) {
    row.chairs.forEach((chair, i) => {
      if (!chair.enabled) return
      if (chair.noSeat) t.standing++
      else if (chair.isStool) t.stools++
      else t.chairs++
      if (chair.hasStand) t.stands++
      // Only count a desk stand that's actually drawn (next seat filled).
      if (chair.standAfter && row.chairs[i + 1]?.enabled) t.stands++
    })
  }

  // Fixed instruments: the standalone chair / stool / stand items, plus the
  // gear that belongs to another instrument (a timpanist's stool, and any
  // attached music stand).
  const inRows = t.chairs + t.stools + t.stands
  for (const inst of config.instruments ?? []) {
    if (inst.type === 'chair') t.chairs++
    if (inst.type === 'stool' || (inst.type === 'timpani' && inst.stool)) t.stools++
    if (inst.type === 'stand') t.stands++
    if (inst.hasStand) t.stands++
  }
  t.hasExtras = t.chairs + t.stools + t.stands > inRows
  return t
}
