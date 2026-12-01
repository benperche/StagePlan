import type {
  ChartConfig, Row, Chair, FixedInstrument,
  HitTarget, ConductorHit, InstrumentHit, RotateHandleHit, ConductorOrigin,
  LayoutHandleHit, RowGeometry, DropPointHit,
} from './types'
import type { SnapGuide } from './snap'
import { countSeating } from './seating-totals'
import {
  drawDrumkit, drawPiano, drawAmp, drawTimpani, drawMallet, drawHarp,
  drawMicrophone, drawGong, drawSuspendedCymbal, drawSnareDrum, drawBassDrum, drawTrapTable,
  drawBongos, drawCongas, drumCount, isSeat,
  drawSingleChair, drawSingleStand, drawStool, drawGenericRect,
  glyphHandlesOwnSize,
} from './instrument-glyphs'
import type { GlyphResult } from './instrument-glyphs'
import { BASE_RADIUS, ROW_SPACING_DEFAULT, RISER_STEP_HEIGHT_DEFAULT, RISER_PAD_MAX, rowBaseRadius, computeRowRadii as computeRowRadiiPure } from './section-layout'

const CHAIR_SIZE = 30
const CHAIR_HALF = CHAIR_SIZE / 2
const STAND_GAP = 6
const STAND_SIZE = 7   // half-arm of the ×
const STRAIGHT_CHAIR_SPACING = 40
// Centre-to-centre distance between the two chairs of a desk pair when the
// renderer compresses them into a single arc slot. Chair size is 30, so 56
// gives a ~26px visual gap — enough that the stand × sits comfortably
// between the chairs instead of looking glued to either one.
const DESK_PAIR_SPACING = 56
const CONDUCTOR_EXTENT = 56
const COND_W = 52
const COND_H = 36

// Physical (px, centre-to-centre) spacing between consecutive chairs in a
// grouped ("donut slice") arc row. Because these are pixels, not a shared
// angular grid, desks keep their spacing at any radius — front rows never
// crush. DESK: the two chairs of one desk; BETWEEN: adjacent desk-units within
// a section; SECTION_GAP: extra at a section boundary.
const DESK_ADV = 56
const BETWEEN_ADV = 74
const SECTION_GAP_ADV = 40

// Cumulative left-to-right pixel position of each chair in a row, using the
// desk/between/section spacings above. Shared by the section-anchor pre-pass
// (which measures each section's width) and the per-row placement.
function rowPosPx(chairs: Chair[]): number[] {
  const N = chairs.length
  const pos = new Array<number>(N)
  if (N === 0) return pos
  pos[0] = 0
  for (let i = 1; i < N; i++) {
    const prev = chairs[i - 1], cur = chairs[i]
    const deskPair =
      (prev.standAfter && prev.enabled && cur.enabled) ||
      (!prev.enabled && !cur.enabled)
    let adv: number
    if (deskPair) adv = DESK_ADV
    else if (cur.group === prev.group) adv = BETWEEN_ADV
    else adv = BETWEEN_ADV + SECTION_GAP_ADV
    pos[i] = pos[i - 1] + adv
  }
  return pos
}

// Justification of a section relative to its fixed radial anchor angle.
//  - 'left'  : outer (left) edge on the anchor line, growing inward   (leftmost section)
//  - 'right' : outer (right) edge on the anchor line, growing inward  (rightmost section)
//  - 'center': centred on the anchor line (its front-desk midpoint)   (middle sections)
type SectionJustify = 'left' | 'right' | 'center'
interface SectionAnchors {
  theta: Map<string, number>       // anchor angle per section
  justify: Map<string, SectionJustify>
}

// Per-instrument size multiplier (FixedInstrument.size). Clamped so a
// hand-edited or shared chart can't smuggle in a glyph big enough to crush the
// auto-fit scale, or a zero/negative one that draws nothing.
const INSTRUMENT_SIZE_MIN = 0.5
const INSTRUMENT_SIZE_MAX = 2.5
function instrumentScale(inst: FixedInstrument): number {
  const s = inst.size ?? 1
  if (!Number.isFinite(s)) return 1
  return Math.max(INSTRUMENT_SIZE_MIN, Math.min(INSTRUMENT_SIZE_MAX, s))
}

// What an armed Edit-tab tool would do to the hovered chair — drawn as a
// ghost on that chair so the click's effect is visible before committing.
// Only the tools with a single deterministic outcome preview (Hide dims,
// Colour washes, an armed Label ghosts in); stand/stool cycle on repeat
// clicks so a preview would often be wrong.
export type HoverPreview =
  | { kind: 'hide' }
  | { kind: 'color'; color: string }
  | { kind: 'label'; text: string }

export interface RenderOptions {
  scale?: number
  // When true (the Layout tab is active), arc guides are forced on and the
  // canvas shows the geometry-editing handles.
  layoutMode?: boolean
  // Device-pixel-ratio of the canvas backing store. The backing is sized
  // cssPx * dpr (see resizeCanvas) so the chart stays crisp on retina/phone
  // screens; the renderer draws everything dpr-bigger and exposes the css-space
  // scale separately for DOM positioning / hit-testing.
  dpr?: number
  // Whether to draw the dashed ghost outline for hidden (disabled) chairs.
  // True while editing (so hidden seats remain visible and clickable); false
  // for PNG/print output and the Export-tab preview, where a hidden seat
  // should leave no mark at all. Defaults to true.
  showGhosts?: boolean
  // Interactive (on-screen) renders only — PNG/print leave it unset. True while
  // a canvas drag is live: auto-fit is pinned to the pre-drag chart extents (see
  // fitExtents). Going false again glides to the fresh fit rather than jumping.
  freezeView?: boolean
  // On-screen only: boxes (canvas CSS px, before the auto-fit scale) covered by
  // the floating DOM controls — undo/zoom, tool pill. The seating summary is
  // nudged clear of them so it can't be dragged underneath. Exports omit it.
  avoidRects?: Rect[]
}

type Rect = { x: number; y: number; w: number; h: number }

type Extents = { halfW: number; back: number; front: number }

export class Renderer {
  private hitTargets: HitTarget[] = []
  private standHitTargets: HitTarget[] = []
  private instrumentHits: InstrumentHit[] = []
  conductorHit: ConductorHit | null = null
  titleHit: ConductorHit | null = null
  // Snap guides for the instrument drag in progress (chart coords), set by
  // main.ts on each drag move; empty otherwise. Screen-only by nature — no
  // drag runs during export/print.
  snapGuides: SnapGuide[] = []
  // Seating summary's box (raw canvas px, like titleHit) — Layout-tab drag target.
  summaryHit: ConductorHit | null = null
  // The summary offset actually drawn last render, after clamping on-canvas.
  // main.ts starts a drag from this, so an over-dragged stored offset doesn't
  // leave a dead zone before the box responds.
  summaryDrawnOffset = { x: 0, y: 0 }
  conductorOrigin: ConductorOrigin = { ox: 0, oy: 0, yDir: -1, flipped: false }
  // The uniform auto-fit scale applied to the whole canvas on the last render
  // (1 when the chart fits at natural size; < 1 on small canvases / phones).
  // main.ts maps pointer coords through this so hit-testing lines up.
  viewScale = 1
  // Auto-fit (scale + conductor position) is derived from the chart's extents,
  // which include every fixed instrument. Mid-drag that is a feedback loop:
  // dragging a piano past the back row grows the extents, the fit shrinks, the
  // unmoved pointer now maps further out, the piano follows it... and the chart
  // runs away from you. So while RenderOptions.freezeView is set, fitting uses
  // the extents of the last unfrozen render; on release it glides to the live
  // ones over GLIDE_MS. Only fitting is pinned — the stage template, title etc.
  // still track the live chart.
  private lastExtents: Extents | null = null
  private frozenExtents: Extents | null = null
  private glide: { from: Extents; start: number } | null = null
  private frameExtents: Extents | null = null
  private static readonly GLIDE_MS = 220
  // True while a post-drag glide is still in progress; main.ts keeps
  // requesting frames until it clears.
  gliding = false
  // Touch/pen devices get bigger Layout-handle hit areas (fat-finger slop).
  private coarsePointer = typeof window !== 'undefined'
    && !!window.matchMedia?.('(pointer: coarse)')?.matches
  // Throwaway context for measuring glyph sizes without drawing to the canvas.
  private measureCtx: CanvasRenderingContext2D | null = null
  // Selected fixed instruments (a group moves / nudges / deletes together).
  // Only a lone selection gets the rotate and ✕ handles.
  selectedInstrumentIds: ReadonlySet<string> = new Set()
  // Softly highlight chairs on hover, to make it obvious which sidebar row maps
  // to which chairs. hoverRowIndex highlights a whole row (set from the sidebar
  // row controls); hoverChair highlights a single chair (set from canvas hover).
  // Drawn as a translucent wash on each chair; never affects export/print.
  hoverRowIndex: number | null = null
  hoverChair: { rowIndex: number; chairIndex: number } | null = null
  // Armed-tool hover preview: when set, the single hovered chair (hoverChair)
  // is drawn showing what a click would do — colour washed on, the chair
  // dimmed for Hide, the armed label ghosted in. Set by main.ts before each
  // render (null when no previewable tool is armed / not in the Edit tab).
  hoverPreview: HoverPreview | null = null
  // Chairs currently marquee-selected in the Edit tab, as `${row}:${chair}`
  // keys. Drawn with an orange outline, and (via showDropPoints) turn every
  // gap between chairs into a clickable slot to drop the selection into.
  selectedChairs: Set<string> = new Set()
  showDropPoints = false
  rotateHandleHit: RotateHandleHit | null = null
  // Same-shape hit-test target for the red ✕ delete button drawn next to
  // the selected instrument.
  deleteHandleHit: RotateHandleHit | null = null

  // Background image cache + async-load callback so main.ts can trigger
  // a re-render once a newly-uploaded image is decoded.
  private backgroundImage: HTMLImageElement | null = null
  private backgroundImageSrc: string | null = null
  onBackgroundLoaded: (() => void) | null = null

  // Set per-render from RenderOptions.layoutMode. When true the chart shows
  // arc guides + geometry handles regardless of config.showArc.
  private layoutMode = false
  // Set per-render from RenderOptions.showGhosts. When false, hidden chairs
  // draw nothing at all (output / export). Defaults to true (editing views).
  private showGhosts = true
  // Set per-render from RenderOptions.avoidRects.
  private avoidRects: Rect[] = []
  // Populated each render in layout mode: the draggable handles + the per-row
  // geometry main.ts needs to drive the drags. Empty otherwise.
  private layoutHandles: LayoutHandleHit[] = []
  layoutRows: RowGeometry[] = []
  // One entry per two-chair desk (shared stand, both seats filled), populated
  // while rendering the rows. Drives the Layout-tab "drag the whole desk" dot,
  // drawn behind each desk's midpoint in renderLayoutHandles.
  private deskHandles: Array<{ rowIndex: number; chairIndex: number; cx: number; cy: number }> = []
  // Populated in drawRisers when in layout mode: baseline (pad=0) geometry
  // for each riser-size handle, keyed by its owning row (a run's last row).
  // main.ts reads this to convert a pointer position into a new riserPad.
  private riserHandleBaselines: Map<number, { center: { x: number; y: number }; baseDist: number }> = new Map()
  // Populated each render while showDropPoints is on (see drawDropPoints).
  private dropPoints: DropPointHit[] = []

  render(canvas: HTMLCanvasElement, config: ChartConfig, opts: RenderOptions = {}): void {
    // The backing store is dpr-bigger than the CSS box (see resizeCanvas), so
    // work out the chart's geometry in CSS pixels and let dpr only sharpen the
    // raster. Auto-fit then scales the whole chart down so it fits the canvas at
    // its natural row spacing, instead of cramming rows together (which made
    // music stands overlap the chairs behind them) or running off the edge on a
    // narrow canvas. fit is 1 on a roomy desktop canvas; < 1 on a phone.
    const dpr = opts.dpr ?? 1
    const cssW = canvas.width / dpr
    const cssH = canvas.height / dpr
    this.frameExtents = opts.freezeView === undefined ? null : this.resolveFitExtents(config, opts.freezeView)
    const fit = (opts.scale ?? 1) * this.computeFitScale(cssW, cssH, config)
    // viewScale is the CSS-space logical→screen factor (no dpr) that main.ts
    // uses to place the inline label editor and to map pointer coords.
    this.viewScale = fit
    const scale = fit * dpr   // logical → backing pixels
    this.layoutMode = opts.layoutMode ?? false
    this.showGhosts = opts.showGhosts ?? true
    this.avoidRects = opts.avoidRects ?? []
    const ctx = canvas.getContext('2d')!
    ctx.clearRect(0, 0, canvas.width, canvas.height)
    ctx.save()
    ctx.scale(scale, scale)

    this.hitTargets = []
    this.standHitTargets = []
    this.instrumentHits = []
    this.layoutHandles = []
    this.layoutRows = []
    this.deskHandles = []
    this.riserHandleBaselines = new Map()
    this.dropPoints = []
    this.conductorHit = null
    this.summaryHit = null
    this.rotateHandleHit = null
    this.deleteHandleHit = null

    const w = canvas.width / scale
    const h = canvas.height / scale

    // Background image (fit to canvas) drawn first, beneath everything.
    this.drawBackground(ctx, config, w, h)

    // Notes / stage-direction labels stay at canvas scale so they don't shrink
    // with chartScale and remain readable.
    this.drawNotes(ctx, config.notes, h, config.showCredit ?? true)
    if (config.showStageDirections) this.drawStageDirections(ctx, w, h)

    // The seating chart itself is wrapped in a uniform scale transform
    // centred on the conductor. Hit targets are stored in chart coords
    // (unscaled) so main.ts must inverse-transform pointer coordinates
    // before calling the hit-test methods.
    const numRows = config.rows.length
    const rowSpacing = this.effectiveRowSpacing(h, numRows, config.rowSpacing ?? ROW_SPACING_DEFAULT)
    const ox = w / 2 + (config.conductor.offsetX ?? 0)
    const oy = this.computeOy(h, config, rowSpacing) + (config.conductor.offsetY ?? 0)
    const chartScale = config.chartScale ?? 1

    // Title hugs the top of the chart (a fixed gap above the back row / the
    // tallest fixed instrument under it, or the conductor when flipped) rather
    // than floating at the canvas top, plus any manual drag offset. Drawn at
    // canvas scale so it stays crisp.
    this.drawTitle(ctx, config.title, w,
      this.contentTopY(config, oy, rowSpacing, chartScale),
      config.titleOffsetX ?? 0, config.titleOffsetY ?? 0, config.titleGap ?? 0)

    const scaling = chartScale !== 1
    if (scaling) {
      ctx.save()
      ctx.translate(ox, oy)
      ctx.scale(chartScale, chartScale)
      ctx.translate(-ox, -oy)
    }

    // Schematic stage shape sits behind the chart, inside the same transforms
    // so it frames the ensemble at whatever scale. A photo background, if set,
    // takes precedence over the template.
    if (config.stageTemplate && !config.backgroundImage) {
      this.drawStageTemplate(ctx, config, ox, oy)
    }

    // Riser platforms (structural) sit behind the rows, above any photo/template
    // so they read as raised. Drawn before the rows so chairs sit on top.
    this.drawRisers(ctx, config, ox, oy, rowSpacing)

    if (config.layout === 'semicircle') {
      this.renderSemicircle(ctx, config, w, h)
    } else {
      this.renderStraight(ctx, config, w, h)
    }

    // Instruments draw on top so they're always visible & selectable
    this.renderInstruments(ctx, config)

    // Drop slots sit above everything in the chart frame, so they stay
    // clickable even where they land on a chair's edge.
    this.drawDropPoints(ctx)

    this.drawSnapGuides(ctx, ox, oy, chartScale, config.flipped)

    if (scaling) ctx.restore()

    if (config.showSummary ?? true) this.drawRowSummary(ctx, config, w, h)
    if (config.showCredit ?? true) this.drawCredit(ctx, h)
    ctx.restore()
  }

  // Structural riser platforms. Consecutive rows sharing a tier (>=1) and shape
  // become one raised platform band drawn behind those rows — a concentric
  // annular band for arc rows, a rectangle for straight rows — nested and shaded
  // by tier, with a heavier front-lip edge. (The "Tier N +Ncm" text lives in
  // the bottom-corner row summary instead of on the diagram — see
  // drawRowSummary — since it tended to land under chairs on a busy chart.)
  // Rows are already stepped back by computeRowRadii; this just draws the platforms.
  private drawRisers(ctx: CanvasRenderingContext2D, config: ChartConfig, ox: number, oy: number, rowSpacing: number) {
    const rows = config.rows
    if (!rows.some(r => (r.riser ?? 0) > 0)) return
    const radii = this.computeRowRadii(rows, rowSpacing)
    const yDir = config.flipped ? 1 : -1
    const xDir = -yDir
    const numRows = rows.length
    // A fully 'straight' chart draws every row straight; a 'semicircle' chart
    // draws arc rows except the last `straightRows` (or per-row isStraight).
    const isStraightRow = (i: number) =>
      config.layout === 'straight' || (rows[i].isStraight ?? (i >= numRows - config.straightRows))

    // Group consecutive rows sharing the same tier AND shape into one platform.
    const runs: { s: number; e: number; level: number; straight: boolean }[] = []
    for (let i = 0; i < numRows; i++) {
      const level = rows[i].riser ?? 0
      if (level < 1) continue
      const straight = isStraightRow(i)
      const last = runs[runs.length - 1]
      if (last && last.e === i - 1 && last.level === level && last.straight === straight) last.e = i
      else runs.push({ s: i, e: i, level, straight })
    }
    if (runs.length === 0) return

    const STROKE = '#aab2bd'
    const LIP = '#8a94a3'
    // Platforms read clearly bigger than the rows sitting on them: generous
    // margins beyond the chairs on every side, on top of which the per-run
    // `riserPad` (Layout-tab resize handle) grows the band further.
    const SIDE_PAD = CHAIR_HALF + 28
    const BACK_PAD = CHAIR_HALF + 26
    const FRONT_MARGIN = rowSpacing * 0.62
    ctx.save()
    ctx.lineJoin = 'round'
    ctx.lineCap = 'round'

    // Trace an arc (chair angle convention) into the current path.
    const arcTo = (r: number, from: number, to: number, steps = 48) => {
      for (let k = 0; k <= steps; k++) {
        const a = from + (to - from) * (k / steps)
        ctx.lineTo(ox + xDir * r * Math.cos(a), oy + yDir * r * Math.sin(a))
      }
    }

    // Back-to-front so nearer / lower platforms overlap correctly.
    for (const run of [...runs].sort((a, b) => radii[b.e] - radii[a.e])) {
      const L = run.level
      const prevFloor = run.s === 0 ? 20 : radii[run.s - 1] + 6
      const rFront0 = run.s === 0
        ? Math.max(40, radii[0] - FRONT_MARGIN)
        : Math.max(prevFloor, radii[run.s] - FRONT_MARGIN)
      const rBack0 = radii[run.e] + BACK_PAD
      // riserPad lives on the run's owning row (its last row); other rows in
      // the run leave it unset, so max() picks it up regardless of which row
      // is "last" after an edit.
      const pad = Math.min(RISER_PAD_MAX, Math.max(0, ...rows.slice(run.s, run.e + 1).map(r => r.riserPad ?? 0)))
      const rFront = Math.max(prevFloor, rFront0 - pad)
      const rBack = rBack0 + pad
      ctx.fillStyle = `rgba(30, 41, 59, ${Math.min(0.05 + 0.045 * L, 0.28)})`
      let handleCenter: { x: number; y: number }
      let handleBaseDist: number
      let handleCorner: { x: number; y: number }   // baseline (pad=0) corner — the drag-math reference
      let handleCurrent: { x: number; y: number }  // current (padded) corner — where the marker is drawn

      if (run.straight) {
        // Span the run's actual chair extent (respecting per-row offset + flip),
        // so the band sits under the players rather than centred on the conductor.
        let left0 = Infinity, right0 = -Infinity
        for (let i = run.s; i <= run.e; i++) {
          const N = rows[i].chairs.length
          const sp = rows[i].straightSpacing ?? STRAIGHT_CHAIR_SPACING
          const off = rows[i].straightOffset ?? 0
          const half = (Math.max(0, N - 1) * sp) / 2
          const c0 = ox + xDir * (-half + off), c1 = ox + xDir * (half + off)
          left0 = Math.min(left0, c0, c1); right0 = Math.max(right0, c0, c1)
        }
        left0 -= SIDE_PAD; right0 += SIDE_PAD
        const left = left0 - pad, right = right0 + pad
        const yF = oy + yDir * rFront, yB = oy + yDir * rBack
        const top = Math.min(yF, yB), bot = Math.max(yF, yB)
        ctx.strokeStyle = STROKE; ctx.lineWidth = 2
        this.roundRect(ctx, left, top, right - left, bot - top, 10)
        ctx.fill(); ctx.stroke()
        ctx.strokeStyle = LIP; ctx.lineWidth = 4
        ctx.beginPath(); ctx.moveTo(left + 8, yF); ctx.lineTo(right - 8, yF); ctx.stroke()

        const yB0 = oy + yDir * rBack0
        handleCenter = { x: (left0 + right0) / 2, y: oy + yDir * ((rFront0 + rBack0) / 2) }
        handleCorner = { x: right0, y: yB0 }
        handleBaseDist = Math.hypot(handleCorner.x - handleCenter.x, handleCorner.y - handleCenter.y)
        handleCurrent = { x: right, y: yB }
      } else {
        let aStart0 = -Infinity, aEnd0 = Infinity
        for (let i = run.s; i <= run.e; i++) {
          const [s, e] = this.rowArcAngles(rows[i], config)
          aStart0 = Math.max(aStart0, s)
          aEnd0 = Math.min(aEnd0, e)
        }
        const da0 = 22 / rBack0
        aStart0 += da0; aEnd0 -= da0
        const da = pad / rBack0
        const aStart = aStart0 + da, aEnd = aEnd0 - da
        ctx.strokeStyle = STROKE; ctx.lineWidth = 2
        ctx.beginPath()
        ctx.moveTo(ox + xDir * rBack * Math.cos(aStart), oy + yDir * rBack * Math.sin(aStart))
        arcTo(rBack, aStart, aEnd)
        ctx.lineTo(ox + xDir * rFront * Math.cos(aEnd), oy + yDir * rFront * Math.sin(aEnd))
        arcTo(rFront, aEnd, aStart)
        ctx.closePath()
        ctx.fill(); ctx.stroke()
        ctx.strokeStyle = LIP; ctx.lineWidth = 4
        ctx.beginPath()
        ctx.moveTo(ox + xDir * rFront * Math.cos(aStart), oy + yDir * rFront * Math.sin(aStart))
        arcTo(rFront, aStart, aEnd)
        ctx.stroke()

        handleCenter = { x: ox, y: oy }
        handleCorner = { x: ox + xDir * rBack0 * Math.cos(aEnd0), y: oy + yDir * rBack0 * Math.sin(aEnd0) }
        handleBaseDist = rBack0
        handleCurrent = { x: ox + xDir * rBack * Math.cos(aEnd), y: oy + yDir * rBack * Math.sin(aEnd) }
      }

      if (this.layoutMode) {
        this.riserHandleBaselines.set(run.e, { center: handleCenter, baseDist: handleBaseDist })
        this.drawRiserSizeHandle(ctx, handleCurrent.x, handleCurrent.y)
        this.layoutHandles.push({ rowIndex: run.e, kind: 'riser-size', cx: handleCurrent.x, cy: handleCurrent.y, radius: 11 })
      }
    }
    ctx.restore()
  }

  // Light schematic stage shapes drawn behind the chart. Purely decorative —
  // vector art (no photo), so they scale/print cleanly and carry no copyright.
  // Sized from the chart's own extents so the stage always frames the ensemble.
  private drawStageTemplate(ctx: CanvasRenderingContext2D, config: ChartConfig, ox: number, oy: number) {
    const { halfW, back, front } = this.contentExtents(config)
    const yDir = config.flipped ? 1 : -1
    const PAD = 48
    const STROKE = '#aab2bd'
    const FILL = 'rgba(30, 41, 59, 0.035)'
    const left = ox - halfW - PAD
    const right = ox + halfW + PAD
    const backY = oy + yDir * (back + PAD)      // behind the back row
    const frontY = oy - yDir * (front + PAD)     // in front of the conductor

    ctx.save()
    ctx.lineJoin = 'round'
    ctx.lineCap = 'round'
    ctx.strokeStyle = STROKE
    ctx.fillStyle = FILL

    if (config.stageTemplate === 'flat-hall') {
      // A plain rectangular room: stage floor + a heavier back wall line.
      const top = Math.min(backY, frontY)
      const bot = Math.max(backY, frontY)
      ctx.lineWidth = 2
      this.roundRect(ctx, left, top, right - left, bot - top, 16)
      ctx.fill()
      ctx.stroke()
      ctx.lineWidth = 4
      ctx.beginPath()
      ctx.moveTo(left + 10, backY)
      ctx.lineTo(right - 10, backY)
      ctx.stroke()
    } else if (config.stageTemplate === 'concert-shell') {
      // A room whose back wall curves forward like an acoustic shell (straight
      // sides + front), with a couple of inner ribs to suggest the shell depth.
      const bulge = backY + yDir * 46   // shell apex, further back than the sides
      ctx.lineWidth = 2
      ctx.beginPath()
      ctx.moveTo(left, frontY)
      ctx.lineTo(left, backY)
      ctx.quadraticCurveTo(ox, bulge, right, backY)
      ctx.lineTo(right, frontY)
      ctx.closePath()
      ctx.fill()
      ctx.stroke()
      // Inner shell ribs, parallel to the back wall, stepped toward the front.
      ctx.lineWidth = 1.5
      for (let k = 1; k <= 2; k++) {
        const d = -yDir * (k * 15)     // toward the front
        ctx.beginPath()
        ctx.moveTo(left + k * 14, backY + d)
        ctx.quadraticCurveTo(ox, bulge + d, right - k * 14, backY + d)
        ctx.stroke()
      }
    } else if (config.stageTemplate === 'apron') {
      // Thrust/apron stage: straight sides and back, with a curved front lip
      // bulging toward the audience.
      const bulge = frontY + yDir * 34   // a touch further forward than frontY
      ctx.lineWidth = 2
      ctx.beginPath()
      ctx.moveTo(left, backY)
      ctx.lineTo(left, oy)
      ctx.quadraticCurveTo(left, bulge, ox, bulge)
      ctx.quadraticCurveTo(right, bulge, right, oy)
      ctx.lineTo(right, backY)
      ctx.closePath()
      ctx.fill()
      ctx.stroke()
      ctx.lineWidth = 4
      ctx.beginPath()
      ctx.moveTo(left + 10, backY)
      ctx.lineTo(right - 10, backY)
      ctx.stroke()
    }
    ctx.restore()
  }

  // Add a rounded-rectangle sub-path (manual, for older browsers without
  // CanvasRenderingContext2D.roundRect).
  private roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
    const rr = Math.min(r, w / 2, h / 2)
    ctx.beginPath()
    ctx.moveTo(x + rr, y)
    ctx.arcTo(x + w, y, x + w, y + h, rr)
    ctx.arcTo(x + w, y + h, x, y + h, rr)
    ctx.arcTo(x, y + h, x, y, rr)
    ctx.arcTo(x, y, x + w, y, rr)
    ctx.closePath()
  }

  private drawBackground(ctx: CanvasRenderingContext2D, config: ChartConfig, w: number, h: number) {
    const src = config.backgroundImage ?? null
    if (src !== this.backgroundImageSrc) {
      // New (or removed) source — invalidate cache and start loading.
      this.backgroundImageSrc = src
      this.backgroundImage = null
      // Only ever load an inline data: URL. In normal use the background is a
      // FileReader data URL; refusing anything else stops a malicious loaded/
      // shared chart from turning an external URL into a tracking pixel.
      if (src && src.startsWith('data:')) {
        const img = new Image()
        img.onload = () => {
          if (this.backgroundImageSrc === src) {
            this.backgroundImage = img
            if (this.onBackgroundLoaded) this.onBackgroundLoaded()
          }
        }
        img.src = src
      }
    }
    const img = this.backgroundImage
    if (!img) return

    const fit = config.backgroundFit ?? 'contain'
    const imgRatio = img.width / img.height
    const canvasRatio = w / h
    let drawW: number, drawH: number, drawX: number, drawY: number

    if (fit === 'stretch') {
      drawW = w; drawH = h; drawX = 0; drawY = 0
    } else if (fit === 'cover') {
      // Fill the canvas, preserving aspect — overflow is cropped.
      if (imgRatio > canvasRatio) {
        drawH = h
        drawW = h * imgRatio
        drawX = (w - drawW) / 2
        drawY = 0
      } else {
        drawW = w
        drawH = w / imgRatio
        drawX = 0
        drawY = (h - drawH) / 2
      }
    } else {
      // Contain: preserve aspect, letterbox the remainder.
      if (imgRatio > canvasRatio) {
        drawW = w
        drawH = w / imgRatio
        drawX = 0
        drawY = (h - drawH) / 2
      } else {
        drawH = h
        drawW = h * imgRatio
        drawX = (w - drawW) / 2
        drawY = 0
      }
    }
    ctx.drawImage(img, drawX, drawY, drawW, drawH)
  }

  instrumentHitTest(x: number, y: number): InstrumentHit | null {
    // Iterate in reverse so top-drawn instruments win when overlapping
    for (let i = this.instrumentHits.length - 1; i >= 0; i--) {
      const h = this.instrumentHits[i]
      const dx = x - h.cx
      const dy = y - h.cy
      // Rotate point into the instrument's local frame
      const cos = Math.cos(-h.rotation)
      const sin = Math.sin(-h.rotation)
      const lx = dx * cos - dy * sin
      const ly = dx * sin + dy * cos
      if (Math.abs(lx) <= h.hw && Math.abs(ly) <= h.hh) return h
    }
    return null
  }

  rotateHandleHitTest(x: number, y: number): RotateHandleHit | null {
    const h = this.rotateHandleHit
    if (!h) return null
    if (Math.hypot(x - h.cx, y - h.cy) <= h.radius) return h
    return null
  }

  deleteHandleHitTest(x: number, y: number): RotateHandleHit | null {
    const h = this.deleteHandleHit
    if (!h) return null
    if (Math.hypot(x - h.cx, y - h.cy) <= h.radius) return h
    return null
  }

  hitTest(x: number, y: number): HitTarget | null {
    for (const target of this.hitTargets) {
      const dx = x - target.x
      const dy = y - target.y
      if (dx * dx + dy * dy <= target.radius * target.radius) return target
    }
    return null
  }

  conductorHitTest(x: number, y: number): boolean {
    if (!this.conductorHit) return false
    const { x: cx, y: cy, w, h } = this.conductorHit
    return x >= cx && x <= cx + w && y >= cy && y <= cy + h
  }

  // ---------------------------------------------------------------------------
  // Vertical centering
  // ---------------------------------------------------------------------------

  // Use the user's preferred row spacing as the upper bound. If the chart
  // would overflow at that spacing, shrink to whatever fits. Floored at 40
  // so extremely tall charts still render legibly. The user is in charge
  // when their value is feasible; we only step in when it isn't.
  // Worst-case extent of the drawn chart from the conductor, in chart px at
  // chartScale = 1: how far it reaches sideways (halfW), behind the conductor
  // toward the title (back), and in front of it (front). Fixed instruments can
  // sit anywhere (e.g. amps far out), so they widen these too.
  private contentExtents(config: ChartConfig): Extents {
    const rowSpacing = config.rowSpacing ?? ROW_SPACING_DEFAULT
    const radii = this.computeRowRadii(config.rows, rowSpacing)
    const outer = radii.length ? radii[radii.length - 1] : BASE_RADIUS
    const LABEL_PAD = 24

    let halfW: number
    if (config.layout === 'straight') {
      let widest = 0
      for (const r of config.rows) {
        const spacing = r.straightSpacing ?? STRAIGHT_CHAIR_SPACING
        const w = (Math.max(0, r.chairs.length - 1) * spacing) / 2 + Math.abs(r.straightOffset ?? 0)
        if (w > widest) widest = w
      }
      halfW = widest + CHAIR_HALF + LABEL_PAD
    } else {
      // Arc rows reach their widest (≈ the outer radius) near the horizontal.
      halfW = outer + CHAIR_HALF + LABEL_PAD
    }

    let back = outer + CHAIR_HALF   // chairs sit behind the conductor
    let front = CONDUCTOR_EXTENT    // conductor sits in front

    for (const inst of config.instruments ?? []) {
      // The old flat 46px pad assumed every glyph was roughly chair-sized. A
      // resized one (an XL marimba is ~100px across) would poke outside the
      // fitted area, so take the glyph's own drawn extent when it's bigger —
      // the larger of hw/hh, which covers it at any rotation.
      const dims = this.glyphDims(inst)
      const pad = Math.max(46, dims.hw, dims.hh)
      const dx = Math.abs(inst.distance * Math.cos(inst.angle)) + pad
      const dy = inst.distance * Math.sin(inst.angle)
      halfW = Math.max(halfW, dx)
      // Extend only the side the instrument actually sits on (in the unflipped
      // reference): negative y is behind the conductor with the chairs, positive
      // is in front. Counting both sides used to roughly double the natural
      // height for a back instrument (e.g. orchestral timpani) — shrinking the
      // whole chart and reserving dead space in front of the conductor.
      if (dy < 0) back = Math.max(back, -dy + pad)
      else        front = Math.max(front, dy + pad)
    }
    // Reserve extra behind the back row and sideways so auto-fit doesn't clip
    // a riser platform's bigger-than-the-chairs margins — including however
    // far the user has dragged a platform's resize handle.
    if (config.rows.some(r => (r.riser ?? 0) > 0)) {
      const maxPad = Math.max(0, ...config.rows.map(r => r.riserPad ?? 0))
      back += 40 + maxPad
      halfW += 40 + maxPad
    }
    return { halfW, back, front }
  }

  // The extents auto-fit should use this frame (see the freeze notes on
  // lastExtents). Only called for interactive renders; export/print renders
  // skip it and fit to the live extents without touching the freeze state.
  private resolveFitExtents(config: ChartConfig, freeze: boolean): Extents {
    const live = this.contentExtents(config)
    if (freeze) {
      this.frozenExtents ??= this.lastExtents ?? live
      this.glide = null
      this.gliding = false
      return this.frozenExtents
    }
    if (this.frozenExtents) {
      const from = this.frozenExtents
      this.frozenExtents = null
      if (from.halfW !== live.halfW || from.back !== live.back || from.front !== live.front) {
        this.glide = { from, start: performance.now() }
      }
    }
    this.lastExtents = live
    if (!this.glide) { this.gliding = false; return live }
    const t = Math.min(1, (performance.now() - this.glide.start) / Renderer.GLIDE_MS)
    const e = 1 - (1 - t) ** 3   // ease-out cubic
    const from = this.glide.from
    const mix = (a: number, b: number) => a + (b - a) * e
    if (t >= 1) this.glide = null
    this.gliding = t < 1
    return { halfW: mix(from.halfW, live.halfW), back: mix(from.back, live.back), front: mix(from.front, live.front) }
  }

  // Extents for fitting: this frame's resolved (possibly frozen/gliding) ones
  // during an interactive render, else the live chart's.
  private fitExtents(config: ChartConfig): Extents {
    return this.frameExtents ?? this.contentExtents(config)
  }

  // Fraction of the canvas the chart fills when auto-sizing. 0.85 keeps the
  // conductor from hugging the bottom edge on narrow/short canvases — 0.93
  // pushed it past 80% down on typical laptop viewports.
  private static readonly FILL = 0.85

  // Uniform outer scale applied to the whole chart. `chartScale` is applied
  // separately (the inner transform in render), so it is NOT folded in here.
  private computeFitScale(canvasW: number, canvasH: number, config: ChartConfig): number {
    if (config.rows.length === 0 && (config.instruments?.length ?? 0) === 0) return 1
    const { halfW, back, front } = this.fitExtents(config)
    // Title sits above the back row (drawn at canvas scale), plus any extra
    // user-requested title gap so widening it never pushes the title off-canvas.
    const TITLE_PAD = 44 + (config.titleGap ?? 0)
    const FAR_PAD = 22
    const SIDE_PAD = 14
    const naturalWidth = 2 * halfW + 2 * SIDE_PAD
    const naturalHeight = (back + front) + TITLE_PAD + FAR_PAD

    // Auto-fill a target fraction of the canvas/page regardless of the layout's
    // size (scale small charts up, big charts down so it still fits one page).
    // chartScale then multiplies this as a manual override (100% = a clean
    // auto-fill). This is layout-first: the seating chart keeps a consistent
    // size whether or not there's a background photo — adding a background no
    // longer resizes the chart, it just sits behind it. To match the chart onto
    // a particular stage in a photo, shrink it with Chart scale (Advanced) and
    // drag the conductor. The background itself is fitted separately (see
    // drawBackground's contain/cover/stretch), so odd photo aspect ratios never
    // change the chart's size.
    const fill = Math.min(
      (canvasW * Renderer.FILL) / naturalWidth,
      (canvasH * Renderer.FILL) / naturalHeight)
    return Math.max(0.05, fill)
  }

  private effectiveRowSpacing(_h: number, _numRows: number, userRowSpacing: number): number {
    // The row spacing is always the user's preferred value. Fitting the chart
    // to the canvas is handled uniformly by computeFitScale (which scales the
    // whole chart down), rather than by squeezing the rows together — squeezing
    // pulled music stands up onto the chairs of the row behind. The signature
    // keeps `h`/`numRows` so callers don't all have to change.
    return userRowSpacing
  }

  // Outermost row radius (px from the conductor) — used by main.ts to place
  // newly added fixed instruments just beyond the back row.
  backRowRadius(config: ChartConfig): number {
    const radii = this.computeRowRadii(config.rows, config.rowSpacing ?? ROW_SPACING_DEFAULT)
    return radii.length ? radii[radii.length - 1] : BASE_RADIUS
  }

  // Cumulative per-row radius from the conductor. Thin delegate to the pure
  // implementation in section-layout.ts (shared with renderLayoutHandles and
  // the orchestra generator) so the formula lives in exactly one place.
  private computeRowRadii(rows: Row[], rowSpacing: number): number[] {
    return computeRowRadiiPure(rows, rowSpacing)
  }

  // A row's arc span as [startAngle, endAngle] in canvas radians. Per-row
  // arcStart/arcEnd win; otherwise derived symmetrically from the global
  // arcRange around config.arcCenter (default the apex, π/2).
  private rowArcAngles(row: Row, config: ChartConfig): [number, number] {
    const range = config.arcRange ?? Math.PI
    const center = config.arcCenter ?? Math.PI / 2
    const start = row.arcStart ?? (center + range / 2)
    const end = row.arcEnd ?? (center - range / 2)
    return [start, end]
  }

  private computeOy(h: number, config: ChartConfig, _rowSpacing: number): number {
    // Default conductor position sits in the lower (or upper, when flipped)
    // third of the canvas — the conductor is at the FRONT of the stage, with
    // chairs working backwards from there. Falls back to clamping when the
    // chart is too tall to fit at the preferred position.
    const flipped = config.flipped
    // Distance from the conductor to the far (chairs) edge — including any fixed
    // instruments parked behind the chairs, so a chart with e.g. timpani at the
    // back packs down toward the conductor instead of floating with the
    // instruments clipped or crammed against the title.
    const chartHeight = this.fitExtents(config).back
    // The chart-title side needs extra padding so the title (drawn at y≈14,
    // text ~18px tall) doesn't get tangled with the back-row seat numbers
    // (drawn ~12px above the back chair top). 50px covers both with a
    // small gap. The opposite side just needs a normal margin.
    const titleSidePadding = 50
    const farSidePadding = 30
    if (flipped) {
      // Conductor near the top — title is above the conductor, chairs and
      // their seat numbers extend down toward the bottom of the canvas.
      const target = h / 3
      const minOy = titleSidePadding + CONDUCTOR_EXTENT
      const maxOy = h - farSidePadding - chartHeight
      return Math.max(minOy, Math.min(target, maxOy))
    } else {
      // Conductor near the bottom — chairs and their seat numbers extend
      // up toward the title at the top of the canvas.
      const target = (h * 2) / 3
      const minOy = chartHeight + titleSidePadding
      const maxOy = h - farSidePadding - CONDUCTOR_EXTENT
      return Math.min(maxOy, Math.max(target, minOy))
    }
  }

  // ---------------------------------------------------------------------------
  // Semicircle layout
  // ---------------------------------------------------------------------------

  private renderSemicircle(ctx: CanvasRenderingContext2D, config: ChartConfig, w: number, h: number) {
    const numRows = config.rows.length
    const rowSpacing = this.effectiveRowSpacing(h, numRows, config.rowSpacing ?? ROW_SPACING_DEFAULT)
    const offX = config.conductor.offsetX ?? 0
    const offY = config.conductor.offsetY ?? 0
    const ox = w / 2 + offX
    const oy = this.computeOy(h, config, rowSpacing) + offY
    const yDir = config.flipped ? 1 : -1
    this.conductorOrigin = { ox, oy, yDir, flipped: config.flipped }
    const radii = this.computeRowRadii(config.rows, rowSpacing)

    // Draw arcs first (behind chairs). Each guide spans the row's own arc
    // range so the guide tracks any per-row span override. Always shown in
    // the Layout tab so you can see what you're adjusting against.
    if (config.showArc || this.layoutMode) {
      config.rows.forEach((row, rowIndex) => {
        const isStraight = config.rows[rowIndex].isStraight ?? (rowIndex >= numRows - config.straightRows)
        if (isStraight) return
        const [arcStart, arcEnd] = this.rowArcAngles(row, config)
        const r = radii[rowIndex]
        ctx.save()
        ctx.beginPath()
        ctx.arc(ox, oy, r, arcStart, arcEnd, yDir > 0)
        ctx.strokeStyle = '#ccc'
        ctx.lineWidth = 1
        ctx.setLineDash([4, 4])
        ctx.stroke()
        ctx.setLineDash([])
        ctx.restore()
      })
    }

    this.drawConductor(ctx, ox, oy, yDir, config)

    // Consistent label x for every row that's rendered as straight (whether
    // via the per-row override or the "last N from back" global default).
    const isStraightRow = (rowIndex: number) =>
      config.rows[rowIndex].isStraight ?? (rowIndex >= numRows - config.straightRows)
    const maxStraightWidth = config.rows.reduce((mx, r, i) =>
      isStraightRow(i) ? Math.max(mx, (r.chairs.length - 1) * (r.straightSpacing ?? STRAIGHT_CHAIR_SPACING)) : mx, 0)
    // Mirror the label x with the rest of the chart when flipped (row label
    // sits past the conductor's centre on the chair side).
    const straightLabelX = ox + (config.flipped ? 1 : -1) * (maxStraightWidth / 2 + CHAIR_HALF + 18)

    // Section layout: chairs carrying a `group` tag (set by the orchestra
    // generator / "Tidy sections") are clustered together per section. Each
    // section gets a fixed radial anchor angle so its desks stay in an aligned
    // column front-to-back (see computeSectionAnchors + renderArcRow). Rows
    // with no grouped chairs are unaffected (existing even-spread behaviour).
    const anchors = this.computeSectionAnchors(config, radii, isStraightRow)
    let seatNumber = 1
    config.rows.forEach((row, rowIndex) => {
      const r = radii[rowIndex]
      if (isStraightRow(rowIndex)) {
        seatNumber = this.renderStraightRow(ctx, row, rowIndex, oy + yDir * r, ox, oy, config, seatNumber, straightLabelX)
      } else {
        seatNumber = this.renderArcRow(ctx, row, rowIndex, r, ox, oy, yDir, config, seatNumber, anchors)
      }
    })

    if (this.layoutMode) {
      this.renderLayoutHandles(ctx, config, ox, oy, yDir, radii, rowSpacing, isStraightRow)
    }
  }

  // Give each section a fixed radial anchor angle so its desks line up in a
  // column across depths. The leftmost / rightmost sections are "outer" — their
  // outer edge sits on the anchor line and the section grows inward; every
  // section in between is centred on its line. Anchors are spaced by each
  // section's WIDEST angular footprint (physical width ÷ that row's radius), so
  // sections never collide yet pack together compactly. Returns null when no
  // arc row is fully grouped (nothing to anchor).
  private computeSectionAnchors(
    config: ChartConfig,
    radii: number[],
    isStraightRow: (rowIndex: number) => boolean,
  ): SectionAnchors | null {
    const order: string[] = []
    const maxAngWidth = new Map<string, number>()
    let frontRadius = 0
    config.rows.forEach((row, i) => {
      if (isStraightRow(i)) return
      const chairs = row.chairs
      if (chairs.length === 0 || !chairs.every(c => !!c.group)) return
      const r = radii[i]
      if (frontRadius === 0) frontRadius = r
      const pos = rowPosPx(chairs)
      // Walk the contiguous section runs, measuring each run's angular width.
      let s = 0
      while (s < chairs.length) {
        const g = chairs[s].group!
        let e = s
        while (e + 1 < chairs.length && chairs[e + 1].group === g) e++
        if (!maxAngWidth.has(g)) order.push(g)
        const ang = (pos[e] - pos[s]) / r
        maxAngWidth.set(g, Math.max(maxAngWidth.get(g) ?? 0, ang))
        s = e + 1
      }
    })
    if (order.length === 0) return null

    const justify = new Map<string, SectionJustify>()
    order.forEach((g, i) => {
      justify.set(g, order.length === 1 ? 'center'
        : i === 0 ? 'left'
        : i === order.length - 1 ? 'right'
        : 'center')
    })

    const gapAng = frontRadius > 0 ? SECTION_GAP_ADV / frontRadius : 0.15
    let totalSpan = 0
    order.forEach((g, i) => {
      totalSpan += maxAngWidth.get(g) ?? 0
      if (i < order.length - 1) totalSpan += gapAng
    })
    // Compress only if the whole thing would overflow the available arc.
    const avail = config.arcRange ?? Math.PI
    const scale = totalSpan > avail && totalSpan > 0 ? avail / totalSpan : 1

    const apex = Math.PI / 2
    const theta = new Map<string, number>()
    let cursor = apex + (totalSpan * scale) / 2   // left edge (largest angle)
    order.forEach((g, i) => {
      const w = (maxAngWidth.get(g) ?? 0) * scale
      const j = justify.get(g)!
      if (j === 'left') {
        theta.set(g, cursor)              // outer (left) edge on the line
      } else if (j === 'right') {
        theta.set(g, cursor - w)          // outer (right) edge on the line
      } else {
        theta.set(g, cursor - w / 2)      // centred on the line
      }
      cursor -= w
      if (i < order.length - 1) cursor -= gapAng * scale
    })
    return { theta, justify }
  }

  private renderArcRow(
    ctx: CanvasRenderingContext2D,
    row: Row,
    rowIndex: number,
    r: number,
    ox: number, oy: number, yDir: number,
    config: ChartConfig,
    seatNumber: number,
    anchors: SectionAnchors | null,
  ): number {
    const chairs = row.chairs
    const N = chairs.length
    if (N === 0) return seatNumber

    // Arc span — global default (full semicircle) unless this row carries its
    // own start/end override from the Layout tab.
    const [startAngle, endAngle] = this.rowArcAngles(row, config)
    const totalSpan = startAngle - endAngle

    // Each chair's natural (un-nudged) slot angle. Two modes:
    //  - Grouped ("donut slice"): every chair carries a `group` (set by the
    //    generator / Tidy sections). Each section is placed at fixed PHYSICAL
    //    desk spacing, relative to its section's fixed radial anchor angle
    //    (computeSectionAnchors) — outer sections keep their outer edge on the
    //    line, middle sections stay centred — so desks line up in a column
    //    front-to-back and never crush, however tight the radius.
    //  - Default: every chair gets its own evenly-spread slot across the
    //    row's full arc span (today's behaviour) — used whenever any chair
    //    in the row lacks a `group`.
    const allGrouped = anchors !== null && N > 0 && chairs.every(c => !!c.group)
    const naturalAngles: number[] = new Array(N)
    if (allGrouped && anchors) {
      const posPx = rowPosPx(chairs)
      // Place each contiguous section run relative to its anchor angle.
      let s = 0
      while (s < N) {
        const g = chairs[s].group!
        let e = s
        while (e + 1 < N && chairs[e + 1].group === g) e++
        const theta = anchors.theta.get(g) ?? (startAngle + endAngle) / 2
        const just = anchors.justify.get(g) ?? 'center'
        // The section's reference px position that maps onto `theta`.
        const refPx =
          just === 'left' ? posPx[s]
          : just === 'right' ? posPx[e]
          : (posPx[s] + posPx[e]) / 2
        for (let i = s; i <= e; i++) {
          naturalAngles[i] = theta + (refPx - posPx[i]) / r
        }
        s = e + 1
      }
    } else {
      const naturalStep = N > 1 ? totalSpan / (N - 1) : 0
      for (let i = 0; i < N; i++) naturalAngles[i] = startAngle - i * naturalStep
    }

    // Per-chair sideways nudge (px tangential → angle). Positive moves the
    // chair toward the end of the row (decreasing angle). Default 0.
    const place = (angle: number, chair: Chair) => {
      const a = angle - (chair.offset ?? 0) / r
      return { cx: ox + xDir * r * Math.cos(a), cy: oy + yDir * r * Math.sin(a) }
    }
    // When two chairs share a desk (standAfter, or two adjacent disabled
    // placeholders), the pair pulls toward the midpoint of their natural
    // slots until the chairs sit DESK_PAIR_SPACING centre-to-centre apart.
    // If their natural separation is already tighter than that, they stay
    // put — we never push chairs apart.
    const desiredHalfOffset = DESK_PAIR_SPACING / 2 / r
    // When the chart is flipped, mirror chairs left↔right as well as the
    // existing top↔bottom flip — flipping is a 180° rotation around the
    // conductor, not just a vertical reflection. Chair 0 (leftmost in the
    // unflipped view) ends up rightmost so the layout looks identical from
    // the conductor's perspective regardless of which side you're viewing.
    const xDir = -yDir

    const positions: Array<{ cx: number; cy: number }> = new Array(N)
    let i = 0
    while (i < N) {
      const c = chairs[i]
      const next = i + 1 < N ? chairs[i + 1] : null
      // A real desk needs two present players; pairing into a hidden seat is
      // meaningless (and used to draw a stand floating toward a ghost chair).
      const isPair = !!next && (
        (c.standAfter && c.enabled && next.enabled) ||
        (!c.enabled && !next.enabled)
      )
      if (isPair) {
        const a0 = naturalAngles[i]
        const a1 = naturalAngles[i + 1]
        const midpoint = (a0 + a1) / 2
        const localStep = a0 - a1
        const halfSep = Math.min(localStep / 2, desiredHalfOffset)
        const angleA = midpoint + halfSep
        const angleB = midpoint - halfSep
        positions[i]     = place(angleA, c)
        positions[i + 1] = place(angleB, chairs[i + 1]!)
        i += 2
      } else {
        positions[i] = place(naturalAngles[i], c)
        i += 1
      }
    }

    chairs.forEach((chair, chairIndex) => {
      const { cx, cy } = positions[chairIndex]
      if (chair.enabled) {
        this.drawChair(ctx, chair, cx, cy, ox, oy, row.fontSize, this.isNudged(chair), this.isChairHovered(rowIndex, chairIndex), this.previewFor(rowIndex, chairIndex), this.selectedChairs.has(`${rowIndex}:${chairIndex}`))
        if (chair.hasStand) this.drawStandX(ctx, cx, cy, ox, oy, undefined, { rowIndex, chairIndex })
        // Standing players aren't numbered seats — no number drawn, and they
        // don't consume one (so the seated chairs stay sequential).
        if (!chair.noSeat) {
          if (config.showNumbers) {
            const num = config.numberRestartPerRow
              ? chairs.slice(0, chairIndex).filter(c => c.enabled && !c.noSeat).length + 1
              : seatNumber
            this.drawSeatNumber(ctx, cx, cy, ox, oy, String(num), row.fontSize)
          }
          seatNumber++
        }
      } else if (this.showGhosts) {
        this.drawGhostChair(ctx, cx, cy, ox, oy)
      }
      this.hitTargets.push({ rowIndex, chairIndex, x: cx, y: cy, radius: CHAIR_HALF * 1.1 })
    })

    // Shared stand between desk-paired chairs — only when BOTH players are
    // present. Hiding either seat dissolves the desk (no stand to a ghost).
    chairs.forEach((chair, chairIndex) => {
      if (!chair.standAfter || chairIndex + 1 >= positions.length) return
      const next = chairs[chairIndex + 1]
      if (!chair.enabled || !next.enabled) return
      const a = positions[chairIndex]
      const b = positions[chairIndex + 1]
      const mx = (a.cx + b.cx) / 2, my = (a.cy + b.cy) / 2
      this.drawStandX(ctx, mx, my, ox, oy, undefined, { rowIndex, chairIndex })
      // Group-drag handle sits on the arc, in the gap between the desk's two
      // chairs, so it's unambiguously tied to them (and clear of the shared
      // stand ×, which is offset toward the conductor in front of this point).
      this.deskHandles.push({ rowIndex, chairIndex, cx: mx, cy: my })
    })

    if (config.showRowLabels) {
      // Label to the left of the leftmost chair (or right of the rightmost
      // when flipped, since "leftmost" mirrors across), pushed past the
      // conductor line so it sits "behind" the row rather than beside it.
      const lx = ox + xDir * (-r - CHAIR_HALF - 6)
      const ly = oy - yDir * (CHAIR_HALF + 8)
      this.drawRowLabel(ctx, row.label, lx, ly)
    }

    return seatNumber
  }

  /**
   * Draw one row's worth of chairs in a horizontal line at y = rowY,
   * centred on `ox`. Used both by the "straight rows from back" feature in
   * semicircle layouts and by the pure straight layout. Mutates seatNumber
   * via the return value; pushes hit targets as a side effect.
   */
  private renderStraightRow(
    ctx: CanvasRenderingContext2D,
    row: Row,
    rowIndex: number,
    rowY: number,
    ox: number, oy: number,
    config: ChartConfig,
    seatNumber: number,
    labelX: number,
  ): number {
    const total = row.chairs.length
    if (total === 0) return seatNumber

    const spacing = row.straightSpacing ?? STRAIGHT_CHAIR_SPACING
    const centerOffset = row.straightOffset ?? 0
    const rowWidth = (total - 1) * spacing
    // Flip mirrors left↔right around the conductor (the renderer's whole
    // notion of "flipped" is a 180° rotation around the conductor, not just
    // a vertical flip). xDir is the x-axis equivalent of the existing yDir.
    const xDir = config.flipped ? -1 : 1
    const positions: Array<{ cx: number; cy: number }> = []

    row.chairs.forEach((chair, chairIndex) => {
      // Chair distance from ox, with mirror baked in. straightOffset shifts
      // the whole row sideways; chair.offset nudges this one chair along it.
      const cx = ox + xDir * (chairIndex * spacing - rowWidth / 2 + centerOffset + (chair.offset ?? 0))
      positions.push({ cx, cy: rowY })

      if (chair.enabled) {
        this.drawChair(ctx, chair, cx, rowY, cx, oy, row.fontSize, this.isNudged(chair), this.isChairHovered(rowIndex, chairIndex), this.previewFor(rowIndex, chairIndex), this.selectedChairs.has(`${rowIndex}:${chairIndex}`))
        if (chair.hasStand) this.drawStandX(ctx, cx, rowY, cx, oy, undefined, { rowIndex, chairIndex })
        // Standing players aren't numbered seats (see semicircle path).
        if (!chair.noSeat) {
          if (config.showNumbers) {
            const num = config.numberRestartPerRow
              ? row.chairs.slice(0, chairIndex).filter(c => c.enabled && !c.noSeat).length + 1
              : seatNumber
            this.drawSeatNumber(ctx, cx, rowY, cx, oy, String(num), row.fontSize)
          }
          seatNumber++
        }
      } else if (this.showGhosts) {
        this.drawGhostChair(ctx, cx, rowY, cx, oy)
      }

      this.hitTargets.push({ rowIndex, chairIndex, x: cx, y: rowY, radius: CHAIR_HALF * 1.1 })
    })

    // Shared stands between desk-paired chairs — only when both seats are
    // filled, so a hidden neighbour doesn't leave a stand drawn to a ghost.
    row.chairs.forEach((chair, chairIndex) => {
      const next = row.chairs[chairIndex + 1]
      if (chair.standAfter && chair.enabled && next?.enabled && chairIndex + 1 < positions.length) {
        const a = positions[chairIndex]
        const b = positions[chairIndex + 1]
        const mx = (a.cx + b.cx) / 2, my = (a.cy + b.cy) / 2
        this.drawStandX(ctx, mx, my, a.cx, oy, undefined, { rowIndex, chairIndex })
        // Group-drag handle on the row line, between the desk's two chairs.
        this.deskHandles.push({ rowIndex, chairIndex, cx: mx, cy: my })
      }
    })

    if (config.showRowLabels) this.drawRowLabel(ctx, row.label, labelX, rowY)
    return seatNumber
  }

  // ---------------------------------------------------------------------------
  // Pure straight layout
  // ---------------------------------------------------------------------------

  private renderStraight(ctx: CanvasRenderingContext2D, config: ChartConfig, w: number, h: number) {
    const numRows = config.rows.length
    const rowSpacing = this.effectiveRowSpacing(h, numRows, config.rowSpacing ?? ROW_SPACING_DEFAULT)
    const offX = config.conductor.offsetX ?? 0
    const offY = config.conductor.offsetY ?? 0
    const ox = w / 2 + offX
    const oy = this.computeOy(h, config, rowSpacing) + offY
    const yDir = config.flipped ? 1 : -1
    this.conductorOrigin = { ox, oy, yDir, flipped: config.flipped }

    this.drawConductor(ctx, ox, oy, yDir, config)

    // Consistent label x: align all labels to the left edge of the widest
    // row (or right edge when flipped, mirrored around the conductor).
    const maxRowWidth = config.rows.reduce((mx, r) =>
      Math.max(mx, (r.chairs.length - 1) * (r.straightSpacing ?? STRAIGHT_CHAIR_SPACING)), 0)
    const labelX = ox + (config.flipped ? 1 : -1) * (maxRowWidth / 2 + CHAIR_HALF + 18)

    const radii = this.computeRowRadii(config.rows, rowSpacing)
    let seatNumber = 1
    config.rows.forEach((row, rowIndex) => {
      const rowY = oy + yDir * radii[rowIndex]
      seatNumber = this.renderStraightRow(ctx, row, rowIndex, rowY, ox, oy, config, seatNumber, labelX)
    })

    if (this.layoutMode) {
      this.renderLayoutHandles(ctx, config, ox, oy, yDir, radii, rowSpacing, () => true)
    }
  }

  // ---------------------------------------------------------------------------
  // Layout-tab handles
  // ---------------------------------------------------------------------------

  // Draws each row's distance handle (radial diamond at the apex) and span
  // handles (tangential circles at the ends), and records both the hit
  // targets and the per-row geometry main.ts uses to drive the drags.
  private renderLayoutHandles(
    ctx: CanvasRenderingContext2D,
    config: ChartConfig,
    ox: number, oy: number, yDir: number,
    radii: number[],
    rowSpacing: number,
    isStraightRow: (i: number) => boolean,
  ) {
    const xDir = -yDir
    const HANDLE_GAP = 24
    const endPad = CHAIR_HALF + 12

    config.rows.forEach((row, i) => {
      const r = radii[i]
      // Base formula lives in one place, section-layout.ts's rowBaseRadius,
      // shared with computeRowRadii so this can never drift (drift would
      // corrupt the Layout "Dist" edit, which does gapBefore = newR - g.base).
      const base = rowBaseRadius(config.rows, i, radii, rowSpacing)
      const prevR = i === 0 ? 0 : radii[i - 1]
      const N = row.chairs.length
      const straight = isStraightRow(i)
      const geom: RowGeometry = {
        rowIndex: i, isStraight: straight, r, base, prevR,
        arcStart: 0, arcEnd: 0, rowY: 0, spacing: 0, centerOffset: 0,
      }

      let distPt: { x: number; y: number }
      let startPt: { x: number; y: number } | null = null
      let endPt: { x: number; y: number } | null = null

      if (straight) {
        const spacing = row.straightSpacing ?? STRAIGHT_CHAIR_SPACING
        const centerOffset = row.straightOffset ?? 0
        const rowY = oy + yDir * r
        const rowWidth = (N - 1) * spacing
        geom.rowY = rowY; geom.spacing = spacing; geom.centerOffset = centerOffset
        distPt = { x: ox + xDir * centerOffset, y: oy + yDir * (r + HANDLE_GAP) }
        if (N > 1) {
          startPt = { x: ox + xDir * (centerOffset - rowWidth / 2 - endPad), y: rowY }
          endPt   = { x: ox + xDir * (centerOffset + rowWidth / 2 + endPad), y: rowY }
        }
      } else {
        const [arcStart, arcEnd] = this.rowArcAngles(row, config)
        geom.arcStart = arcStart; geom.arcEnd = arcEnd
        distPt = { x: ox, y: oy + yDir * (r + HANDLE_GAP) }   // apex (angle π/2) is vertical
        if (N > 1) {
          const da = endPad / r
          const aS = arcStart + da, aE = arcEnd - da
          startPt = { x: ox + xDir * r * Math.cos(aS), y: oy + yDir * r * Math.sin(aS) }
          endPt   = { x: ox + xDir * r * Math.cos(aE), y: oy + yDir * r * Math.sin(aE) }
        }
      }

      this.layoutRows[i] = geom
      this.drawLayoutDiamond(ctx, distPt.x, distPt.y)
      this.layoutHandles.push({ rowIndex: i, kind: 'distance', cx: distPt.x, cy: distPt.y, radius: 13 })
      if (startPt) {
        this.drawLayoutDot(ctx, startPt.x, startPt.y)
        this.layoutHandles.push({ rowIndex: i, kind: 'span-start', cx: startPt.x, cy: startPt.y, radius: 11 })
      }
      if (endPt) {
        this.drawLayoutDot(ctx, endPt.x, endPt.y)
        this.layoutHandles.push({ rowIndex: i, kind: 'span-end', cx: endPt.x, cy: endPt.y, radius: 11 })
      }
    })

    // Chart-wide DEFAULT arc-range handles: two radial lines from the conductor
    // at the default arc's ends. Dragging them sets config.arcRange (width) or,
    // with Shift/Cmd, config.arcCenter (rotation) — either way moving every row
    // that hasn't had its own arc edited. (Semicircle only.)
    if (config.layout === 'semicircle') {
      const range = config.arcRange ?? Math.PI
      const center = config.arcCenter ?? Math.PI / 2
      const maxR = config.rows.reduce((m, _r, i) => Math.max(m, radii[i] ?? 0), BASE_RADIUS)
      const R = maxR + 46
      const ends: Array<[number, 'arc-range-start' | 'arc-range-end']> = [
        [center + range / 2, 'arc-range-start'],
        [center - range / 2, 'arc-range-end'],
      ]
      for (const [a, kind] of ends) {
        const ex = ox + xDir * R * Math.cos(a)
        const ey = oy + yDir * R * Math.sin(a)
        const sx = ox + xDir * 30 * Math.cos(a)   // start just outside the podium
        const sy = oy + yDir * 30 * Math.sin(a)
        ctx.save()
        ctx.strokeStyle = '#7c3aed'
        ctx.lineWidth = 1.5
        ctx.setLineDash([5, 4])
        ctx.beginPath(); ctx.moveTo(sx, sy); ctx.lineTo(ex, ey); ctx.stroke()
        ctx.setLineDash([])
        ctx.beginPath(); ctx.arc(ex, ey, 6, 0, Math.PI * 2)
        ctx.fillStyle = '#7c3aed'; ctx.fill()
        ctx.strokeStyle = '#fff'; ctx.lineWidth = 1.5; ctx.stroke()
        ctx.restore()
        this.layoutHandles.push({ rowIndex: -1, kind, cx: ex, cy: ey, radius: 12 })
      }
    }

    // Per-desk group handles: a teal dot behind each two-chair desk. Dragging
    // it slides the pair (and their shared stand) along the row together.
    for (const d of this.deskHandles) {
      this.drawDeskDot(ctx, d.cx, d.cy)
      this.layoutHandles.push({
        rowIndex: d.rowIndex, kind: 'desk', chairIndex: d.chairIndex,
        cx: d.cx, cy: d.cy, radius: 12,
      })
    }
  }

  // Every gap in every row becomes an orange slot while chairs are selected, so
  // a block of desks can be dropped at an exact position instead of only being
  // appended. Positions come from this frame's chair hit targets, so this works
  // for arc and straight rows alike without duplicating either row's geometry.
  private drawDropPoints(ctx: CanvasRenderingContext2D) {
    if (!this.showDropPoints) return
    const byRow = new Map<number, HitTarget[]>()
    for (const t of this.hitTargets) {
      const list = byRow.get(t.rowIndex) ?? []
      list.push(t)
      byRow.set(t.rowIndex, list)
    }
    const { ox, oy } = this.conductorOrigin

    for (const [rowIndex, targets] of byRow) {
      targets.sort((a, b) => a.chairIndex - b.chairIndex)
      const n = targets.length
      if (n === 0) continue
      const sel = (i: number) => this.selectedChairs.has(`${rowIndex}:${i}`)

      for (let g = 0; g <= n; g++) {
        // A gap buried inside a contiguous run of selected chairs is a no-op —
        // don't clutter the chart with slots that can't change anything.
        if (g > 0 && g < n && sel(targets[g - 1].chairIndex) && sel(targets[g].chairIndex)) continue

        let px: number, py: number
        if (g > 0 && g < n) {
          px = (targets[g - 1].x + targets[g].x) / 2
          py = (targets[g - 1].y + targets[g].y) / 2
        } else if (n >= 2) {
          // Extrapolate half a seat past the end, along the row's own direction.
          const [a, b] = g === 0 ? [targets[0], targets[1]] : [targets[n - 1], targets[n - 2]]
          px = a.x + (a.x - b.x) * 0.5
          py = a.y + (a.y - b.y) * 0.5
        } else {
          // Single chair: the row direction is the tangent at that seat, i.e.
          // perpendicular to its radius from the conductor.
          const a = targets[0]
          const vx = a.x - ox, vy = a.y - oy
          const len = Math.hypot(vx, vy) || 1
          const s = g === 0 ? -24 : 24
          px = a.x + (-vy / len) * s
          py = a.y + (vx / len) * s
        }
        this.drawDropDot(ctx, px, py)
        this.dropPoints.push({ rowIndex, insertIndex: g, x: px, y: py, radius: 11 })
      }
    }
  }

  private drawDropDot(ctx: CanvasRenderingContext2D, cx: number, cy: number) {
    ctx.save()
    ctx.beginPath(); ctx.arc(cx, cy, 5.5, 0, Math.PI * 2)
    ctx.fillStyle = '#f97316'; ctx.fill()
    ctx.strokeStyle = '#fff'; ctx.lineWidth = 1.5; ctx.stroke()
    ctx.restore()
  }

  dropPointHitTest(x: number, y: number): DropPointHit | null {
    // Same coarse-pointer allowance as the layout handles.
    const minScreen = this.coarsePointer ? 22 : 0
    for (let i = this.dropPoints.length - 1; i >= 0; i--) {
      const p = this.dropPoints[i]
      const r = Math.max(p.radius, minScreen / (this.viewScale || 1))
      if (Math.hypot(x - p.x, y - p.y) <= r) return p
    }
    return null
  }

  // Group-move handle for a desk pair: a teal disc with a white ring and centre
  // pip, distinct from the blue per-row dots and the purple arc-range handles.
  private drawDeskDot(ctx: CanvasRenderingContext2D, cx: number, cy: number) {
    ctx.save()
    ctx.beginPath(); ctx.arc(cx, cy, 7, 0, Math.PI * 2)
    ctx.fillStyle = '#0d9488'; ctx.fill()
    ctx.strokeStyle = '#fff'; ctx.lineWidth = 2; ctx.stroke()
    ctx.beginPath(); ctx.arc(cx, cy, 2, 0, Math.PI * 2)
    ctx.fillStyle = '#fff'; ctx.fill()
    ctx.restore()
  }

  private drawLayoutDiamond(ctx: CanvasRenderingContext2D, cx: number, cy: number) {
    const s = 7
    ctx.save()
    ctx.beginPath()
    ctx.moveTo(cx, cy - s); ctx.lineTo(cx + s, cy); ctx.lineTo(cx, cy + s); ctx.lineTo(cx - s, cy)
    ctx.closePath()
    ctx.fillStyle = '#2563eb'; ctx.fill()
    ctx.strokeStyle = '#fff'; ctx.lineWidth = 1.5; ctx.stroke()
    ctx.restore()
  }

  // Riser-platform resize handle: a small slate square (distinct from the blue
  // row dots and the teal desk dots) at the platform's outer corner. Dragging
  // it away from the platform's centre grows Row.riserPad; toward it shrinks.
  private drawRiserSizeHandle(ctx: CanvasRenderingContext2D, cx: number, cy: number) {
    const s = 6
    ctx.save()
    ctx.fillStyle = '#475569'
    ctx.strokeStyle = '#fff'
    ctx.lineWidth = 1.5
    ctx.beginPath()
    ctx.rect(cx - s, cy - s, s * 2, s * 2)
    ctx.fill(); ctx.stroke()
    ctx.restore()
  }

  private drawLayoutDot(ctx: CanvasRenderingContext2D, cx: number, cy: number) {
    ctx.save()
    ctx.beginPath(); ctx.arc(cx, cy, 5.5, 0, Math.PI * 2)
    ctx.fillStyle = '#2563eb'; ctx.fill()
    ctx.strokeStyle = '#fff'; ctx.lineWidth = 1.5; ctx.stroke()
    ctx.restore()
  }

  layoutHandleHitTest(x: number, y: number): LayoutHandleHit | null {
    // On touch/pen, guarantee a finger-sized hit area: handles are stored in
    // logical px, so a constant on-screen radius needs ÷ viewScale (the chart
    // is drawn smaller on a phone, which would otherwise shrink the targets).
    const minScreen = this.coarsePointer ? 22 : 0
    for (let i = this.layoutHandles.length - 1; i >= 0; i--) {
      const h = this.layoutHandles[i]
      const r = Math.max(h.radius, minScreen / (this.viewScale || 1))
      if (Math.hypot(x - h.cx, y - h.cy) <= r) return h
    }
    return null
  }

  // Baseline (pad=0) geometry for a 'riser-size' handle, keyed by its owning
  // row. main.ts uses this to turn the current pointer position into a new
  // Row.riserPad without the renderer needing to know about pointer events.
  riserHandleBaseline(rowIndex: number): { center: { x: number; y: number }; baseDist: number } | undefined {
    return this.riserHandleBaselines.get(rowIndex)
  }

  // The drawn centre of a specific chair (for clamping a per-chair nudge
  // against its neighbours). Reads this frame's hit targets.
  // Whether a chair should show the hover wash: either its whole row is hovered
  // (sidebar) or it is the single hovered chair (canvas).
  private isChairHovered(rowIndex: number, chairIndex: number): boolean {
    if (this.hoverRowIndex === rowIndex) return true
    const c = this.hoverChair
    return c !== null && c.rowIndex === rowIndex && c.chairIndex === chairIndex
  }

  // The armed-tool preview for this chair, or null. Only the single chair
  // under the pointer previews (hoverChair, not the sidebar's row hover).
  private previewFor(rowIndex: number, chairIndex: number): HoverPreview | null {
    const c = this.hoverChair
    if (!this.hoverPreview || !c || c.rowIndex !== rowIndex || c.chairIndex !== chairIndex) return null
    return this.hoverPreview
  }

  chairCenter(rowIndex: number, chairIndex: number): { x: number; y: number } | null {
    for (const t of this.hitTargets) {
      if (t.rowIndex === rowIndex && t.chairIndex === chairIndex) return { x: t.x, y: t.y }
    }
    return null
  }

  // Every chair whose drawn centre falls inside the given rect (chart/logical
  // coords). Used by the Edit-tab marquee bulk-apply. The rect corners are
  // normalised so the drag direction doesn't matter.
  chairsInRect(ax: number, ay: number, bx: number, by: number): Array<{ rowIndex: number; chairIndex: number }> {
    const x0 = Math.min(ax, bx), x1 = Math.max(ax, bx)
    const y0 = Math.min(ay, by), y1 = Math.max(ay, by)
    const out: Array<{ rowIndex: number; chairIndex: number }> = []
    for (const t of this.hitTargets) {
      if (t.x >= x0 && t.x <= x1 && t.y >= y0 && t.y <= y1) {
        out.push({ rowIndex: t.rowIndex, chairIndex: t.chairIndex })
      }
    }
    return out
  }

  // Fixed instruments whose centre lies in the box (chart coords) — the Edit
  // tab marquee selects these alongside chairs.
  instrumentsInRect(ax: number, ay: number, bx: number, by: number): string[] {
    const x0 = Math.min(ax, bx), x1 = Math.max(ax, bx)
    const y0 = Math.min(ay, by), y1 = Math.max(ay, by)
    return this.instrumentHits
      .filter(h => h.cx >= x0 && h.cx <= x1 && h.cy >= y0 && h.cy <= y1)
      .map(h => h.id)
  }

  // ---------------------------------------------------------------------------
  // Fixed instruments (rhythm section, timpani, mallets, etc.)
  // ---------------------------------------------------------------------------

  // Symmetric / orientation-neutral glyphs stay upright in canvas coords when
  // the chart is flipped — rotating them just looks upside-down for no benefit.
  private keepUpright(inst: FixedInstrument): boolean {
    return inst.type === 'drumkit' || inst.type === 'guitar-amp'
      || inst.type === 'bass-amp' || inst.type === 'stand'
      || inst.type === 'stool' || inst.type === 'microphone'
      || inst.type === 'gong' || inst.type === 'cymbal' || inst.type === 'snare'
      || inst.type === 'bass-drum'
  }

  // Draws one instrument glyph in the current (already translated/rotated)
  // frame and returns its intrinsic half-size. Shared by the real render and
  // the measure-only pass used for title clearance, so dimensions never drift.
  private drawGlyph(ctx: CanvasRenderingContext2D, inst: FixedInstrument): GlyphResult {
    switch (inst.type) {
      case 'drumkit':    return drawDrumkit(ctx)
      case 'piano':      return drawPiano(ctx)
      case 'guitar-amp': return drawAmp(ctx, 32, 34)
      case 'bass-amp':   return drawAmp(ctx, 40, 42)
      case 'timpani':    return drawTimpani(ctx, inst)
      case 'mallet':     return drawMallet(ctx, instrumentScale(inst))
      case 'harp':       return drawHarp(ctx)
      case 'microphone': return drawMicrophone(ctx, inst)
      case 'gong':       return drawGong(ctx)
      case 'cymbal':     return drawSuspendedCymbal(ctx)
      case 'snare':      return drawSnareDrum(ctx)
      case 'bass-drum':  return drawBassDrum(ctx)
      case 'trap-table': return drawTrapTable(ctx, instrumentScale(inst))
      case 'bongos':     return drawBongos(ctx)
      case 'congas':     return drawCongas(ctx, inst)
      case 'chair':      return drawSingleChair(ctx, inst.color)
      case 'stand':      return drawSingleStand(ctx)
      case 'stool':      return drawStool(ctx, inst.color)
      case 'square':     return drawGenericRect(ctx, 28, 28)
      case 'rectangle':  return drawGenericRect(ctx, 42, 26)
      default:           return { hw: 0, hh: 0, labelInside: false }
    }
  }

  // Drawn half-width/height of an instrument glyph, measured by drawing it to a
  // throwaway off-screen context (so the exact glyph code defines the size — no
  // duplicated dimension tables to keep in sync), then scaled by the
  // instrument's own size multiplier. Scaling HERE means every consumer
  // (title clearance, auto-fit extents) accounts for a resized glyph for free.
  private glyphDims(inst: FixedInstrument): { hw: number; hh: number } {
    if (!this.measureCtx) this.measureCtx = document.createElement('canvas').getContext('2d')
    const { hw, hh } = this.drawGlyph(this.measureCtx!, inst)
    // A self-sizing glyph already returns final dimensions — scaling again
    // would double-count the size.
    const s = glyphHandlesOwnSize(inst.type) ? 1 : instrumentScale(inst)
    return { hw: hw * s, hh: hh * s }
  }

  private renderInstruments(ctx: CanvasRenderingContext2D, config: ChartConfig) {
    const instruments = config.instruments ?? []
    if (instruments.length === 0) return
    const { ox, oy, flipped } = this.conductorOrigin
    // Flipped chart is a 180° rotation around the conductor. For fixed
    // instruments, both the position (dx, dy from conductor) and the
    // glyph's local rotation rotate by π — except for visually-symmetric
    // hardware (drum kit, amps) where flipping the rotation just makes
    // them look upside-down without communicating anything useful.
    const mirror = flipped ? -1 : 1

    instruments.forEach(inst => {
      const cx = ox + mirror * inst.distance * Math.cos(inst.angle)
      const cy = oy + mirror * inst.distance * Math.sin(inst.angle)
      // Symmetric / orientation-neutral glyphs stay upright in canvas
      // coords when the chart is flipped — rotating them just looks
      // upside-down for no benefit.
      const worldRotation = inst.rotation + (flipped && !this.keepUpright(inst) ? Math.PI : 0)
      const isSelected = this.selectedInstrumentIds.has(inst.id)

      // 1) Draw the glyph in the rotated frame (no label!)
      ctx.save()
      ctx.translate(cx, cy)
      ctx.rotate(worldRotation)

      // The size multiplier scales the glyph itself, then is unwound so the
      // selection box keeps a constant stroke/dash weight at any size. Every
      // dimension the glyph reports back is scaled by hand below.
      // A self-sizing glyph (mallet, traps table) reads the size itself and
      // returns final dimensions; everything else is scaled uniformly here.
      const scale = glyphHandlesOwnSize(inst.type) ? 1 : instrumentScale(inst)
      ctx.save()
      if (scale !== 1) ctx.scale(scale, scale)
      const glyph = this.drawGlyph(ctx, inst)
      ctx.restore()

      const hw = glyph.hw * scale
      const hh = glyph.hh * scale
      const labelInside = glyph.labelInside
      const radius = glyph.radius == null ? null : glyph.radius * scale
      const labelOffset = glyph.labelOffset
        ? { x: glyph.labelOffset.x * scale, y: glyph.labelOffset.y * scale }
        : undefined

      // Selection highlight (still in rotated frame so it tracks the glyph)
      if (isSelected) {
        const pad = 6
        ctx.strokeStyle = '#2563eb'
        ctx.lineWidth = 1.5
        ctx.setLineDash([4, 3])
        ctx.strokeRect(-hw - pad, -hh - pad, (hw + pad) * 2, (hh + pad) * 2)
        ctx.setLineDash([])
      }

      ctx.restore()

      // How far from the centre an attached music stand sits. Sized so it's
      // just outside the glyph in the direction it's drawn (toward the
      // conductor, regardless of the glyph's own rotation) — for a box that's
      // the extent of the rotated bounding box that way (so a square's corner
      // on the diagonal doesn't poke through), and for a circular glyph it's
      // the disc radius. null = no stand.
      let standDist: number | null = null
      if (inst.hasStand) {
        let reach: number
        if (radius != null) {
          reach = radius
        } else {
          const a = Math.atan2(oy - cy, ox - cx) - worldRotation
          reach = hw * Math.abs(Math.cos(a)) + hh * Math.abs(Math.sin(a))
        }
        standDist = reach + STAND_GAP + STAND_SIZE
      }

      // 2) Draw the label OUTSIDE the rotation so it stays horizontal
      const text = this.instrumentLabel(inst)
      if (isSeat(inst.type)) {
        // On the seat, matching the chairs in rows
        this.drawSeatLabel(ctx, text, cx, cy, config.rows[0]?.fontSize ?? 13, scale)
      } else if (labelInside) {
        // Centred over the instrument's centre, white on dark fill
        ctx.save()
        ctx.fillStyle = '#fff'
        ctx.font = 'bold 11px sans-serif'
        ctx.textAlign = 'center'
        ctx.textBaseline = 'middle'
        ctx.fillText(text, cx + (labelOffset?.x ?? 0), cy + (labelOffset?.y ?? 0))
        ctx.restore()
      } else {
        // Below the rotated bounding box's lowest point — or above its highest
        // if an attached stand would be drawn over the text down there (the
        // usual case for anything behind the band). Stands off to the side,
        // or above on a flipped chart, leave the label where it is.
        const drop = Math.abs(hw * Math.sin(worldRotation)) + Math.abs(hh * Math.cos(worldRotation))
        ctx.save()
        ctx.fillStyle = '#222'
        ctx.font = 'bold 11px sans-serif'
        ctx.textAlign = 'center'
        const above = standDist !== null && this.standHitsLabel(
          cx, cy, ox, oy, standDist, ctx.measureText(text).width / 2, cy + drop + 4)
        ctx.textBaseline = above ? 'bottom' : 'top'
        ctx.fillText(text, cx, above ? cy - drop - 4 : cy + drop + 4)
        ctx.restore()
      }

      // 3) Optional music stand attached to this instrument, between its body
      // and the conductor.
      if (standDist !== null) this.drawStandX(ctx, cx, cy, ox, oy, standDist)

      // 4) Selection adornments (only on a lone selected instrument)
      if (isSelected && this.selectedInstrumentIds.size === 1) {
        this.drawRotateHandle(ctx, cx, cy, hh, worldRotation, inst.id)
        this.drawDeleteHandle(ctx, cx, cy, hw, hh, worldRotation, inst.id)
      }

      // 4) Hit target for the body — uses the rendered (post-flip) position
      // and rotation, so click hit-tests match what the user actually sees.
      this.instrumentHits.push({
        id: inst.id,
        cx, cy, hw, hh,
        rotation: worldRotation,
      })
    })
  }

  private instrumentLabel(inst: FixedInstrument): string {
    if (inst.label) return inst.label
    switch (inst.type) {
      case 'drumkit':    return 'Drum Kit'
      case 'piano':      return 'Piano'
      case 'guitar-amp': return 'Gtr'
      case 'bass-amp':   return 'Bass'
      case 'timpani':    return `Timpani (${drumCount(inst)})`
      case 'mallet':     return 'Mallets'
      case 'harp':       return 'Harp'
      case 'microphone': return 'Mic'
      case 'gong':       return 'Gong'
      case 'cymbal':     return 'Susp. Cym.'
      case 'snare':      return 'Snare'
      case 'bass-drum':  return 'Bass Drum'
      case 'trap-table': return 'Traps'
      case 'bongos':     return 'Bongos'
      case 'congas':     return drumCount(inst) === 1 ? 'Conga' : 'Congas'
      // Single chair / single stand default to no label — they're often
      // used as decorations rather than annotated items. Users can still
      // type a label in the inspector if they want one.
      case 'chair':      return ''
      case 'stand':      return ''
      case 'stool':      return ''
      case 'square':     return 'Square'
      case 'rectangle':  return 'Rectangle'
    }
  }

  // MS-Office style rotate handle: a small green disc above the instrument,
  // connected by a thin line to the top of its (rotated) bounding box.
  private drawRotateHandle(
    ctx: CanvasRenderingContext2D,
    cx: number, cy: number,
    hh: number, rotation: number,
    instId: string,
  ) {
    const stem = 22
    const handleR = 6

    // Local "above" point (0, -hh) rotates to:
    const topX = cx + hh * Math.sin(rotation)
    const topY = cy - hh * Math.cos(rotation)
    // Local handle anchor (0, -hh - stem) rotates to:
    const hx = cx + (hh + stem) * Math.sin(rotation)
    const hy = cy - (hh + stem) * Math.cos(rotation)

    ctx.save()
    // Connecting stem
    ctx.strokeStyle = '#34a853'
    ctx.lineWidth = 1.5
    ctx.beginPath()
    ctx.moveTo(topX, topY)
    ctx.lineTo(hx, hy)
    ctx.stroke()
    // Handle disc with white outline so it pops against any background
    ctx.fillStyle = '#34a853'
    ctx.strokeStyle = '#fff'
    ctx.lineWidth = 2
    ctx.beginPath()
    ctx.arc(hx, hy, handleR, 0, Math.PI * 2)
    ctx.fill()
    ctx.stroke()
    ctx.restore()

    this.rotateHandleHit = { id: instId, cx: hx, cy: hy, radius: handleR + 4 }
  }

  // Red ✕ disc sitting at the top-right corner of the selected instrument's
  // rotated bounding box. Click to delete — same as the inspector's Delete
  // button or pressing Backspace, but discoverable straight from the canvas.
  private drawDeleteHandle(
    ctx: CanvasRenderingContext2D,
    cx: number, cy: number,
    hw: number, hh: number, rotation: number,
    instId: string,
  ) {
    const handleR = 9
    const margin = 6
    // Local top-right corner (hw, -hh) rotated into world coords
    const dx = cx + hw * Math.cos(rotation) - (-hh) * Math.sin(rotation)
    const dy = cy + hw * Math.sin(rotation) + (-hh) * Math.cos(rotation)
    // Nudge a little further out along the (hw, -hh) diagonal so the button
    // sits just outside the bounding box rather than overlapping the glyph
    const len = Math.hypot(hw, hh)
    const nx = (hw / len) * Math.cos(rotation) - (-hh / len) * Math.sin(rotation)
    const ny = (hw / len) * Math.sin(rotation) + (-hh / len) * Math.cos(rotation)
    const px = dx + nx * margin
    const py = dy + ny * margin

    ctx.save()
    ctx.fillStyle = '#dc2626'         // red-600
    ctx.strokeStyle = '#fff'
    ctx.lineWidth = 2
    ctx.beginPath()
    ctx.arc(px, py, handleR, 0, Math.PI * 2)
    ctx.fill()
    ctx.stroke()
    // White × inside the disc
    ctx.strokeStyle = '#fff'
    ctx.lineWidth = 2
    ctx.lineCap = 'round'
    const s = handleR * 0.45
    ctx.beginPath()
    ctx.moveTo(px - s, py - s); ctx.lineTo(px + s, py + s)
    ctx.moveTo(px + s, py - s); ctx.lineTo(px - s, py + s)
    ctx.stroke()
    ctx.restore()

    this.deleteHandleHit = { id: instId, cx: px, cy: py, radius: handleR + 3 }
  }

  // Each glyph returns its half-width / half-height for the hit box.
  // Glyphs draw centred at (0,0) in the current (already rotated) frame.

  // All instrument glyphs are drawn in monochrome (black silhouettes with
  // optional white inner detail) so the chart stays a clean black & white
  // diagram.  Chair colours remain user-controlled.

  // ---------------------------------------------------------------------------
  // Title + Notes — always rendered, WYSIWYG
  // ---------------------------------------------------------------------------

  // Topmost y of the drawn chart (post-chartScale), in canvas pixels: the back
  // row's seat numbers when unflipped, the conductor podium when flipped — and
  // any fixed instrument that sits higher (e.g. percussion behind the band), so
  // the title clears them instead of overlapping. Every instrument counts, even
  // ones off to the side the title wouldn't touch — a stable title beats one
  // that jumps up and down while an instrument is dragged across its span.
  private contentTopY(
    config: ChartConfig, oy: number, rowSpacing: number, scale: number,
  ): number {
    const radii = this.computeRowRadii(config.rows, rowSpacing)
    const maxR = radii.length ? Math.max(...radii) : BASE_RADIUS
    const chairTopUnscaled = config.flipped
      ? oy - (COND_H / 2 + 18)              // conductor podium + a little for its stand
      : oy - maxR - CHAIR_HALF - 16         // back row chair top + the seat number above it
    let top = oy + (chairTopUnscaled - oy) * scale  // chartScale grows the chart around (ox, oy)

    const mirror = config.flipped ? -1 : 1
    for (const inst of config.instruments ?? []) {
      const dims = this.glyphDims(inst)
      const rot = inst.rotation + (config.flipped && !this.keepUpright(inst) ? Math.PI : 0)
      // Rotated bounding-box vertical half extent.
      const vExt = Math.abs(dims.hw * Math.sin(rot)) + Math.abs(dims.hh * Math.cos(rot))
      const cyTop = oy + (mirror * inst.distance * Math.sin(inst.angle) - vExt) * scale
      top = Math.min(top, cyTop)
    }
    return top
  }

  private drawTitle(
    ctx: CanvasRenderingContext2D, title: string, w: number, chartTop: number,
    offsetX: number, offsetY: number, extraGap: number,
  ) {
    if (!title) { this.titleHit = null; return }
    const TITLE_HEIGHT = 20   // approx height of the 18px bold line
    const GAP = 26 + extraGap // breathing room between the title and the chart
    const MIN_TOP = 12        // never crowd the canvas top edge
    const baseY = Math.max(MIN_TOP, chartTop - GAP - TITLE_HEIGHT)
    const cx = w / 2 + offsetX
    const y = baseY + offsetY

    ctx.save()
    ctx.font = 'bold 18px sans-serif'
    const tw = ctx.measureText(title).width
    // Hit rect (canvas px — the title is drawn at canvas scale, not chartScale),
    // padded a little so it's easy to grab in layout mode.
    this.titleHit = { x: cx - tw / 2 - 6, y: y - 4, w: tw + 12, h: TITLE_HEIGHT + 8 }
    if (this.layoutMode) {
      ctx.strokeStyle = '#2563eb'
      ctx.lineWidth = 1
      ctx.setLineDash([4, 3])
      ctx.strokeRect(this.titleHit.x, this.titleHit.y, this.titleHit.w, this.titleHit.h)
      ctx.setLineDash([])
    }
    ctx.fillStyle = '#111'
    ctx.textAlign = 'center'
    ctx.textBaseline = 'top'
    ctx.fillText(title, cx, y)
    ctx.restore()
  }

  titleHitTest(x: number, y: number): boolean {
    const t = this.titleHit
    return !!t && x >= t.x && x <= t.x + t.w && y >= t.y && y <= t.y + t.h
  }

  private drawNotes(ctx: CanvasRenderingContext2D, notes: string, h: number, creditShown: boolean) {
    if (!notes) return
    const lines = notes.split('\n').filter(l => l.trim())
    if (lines.length === 0) return

    const lineHeight = 14
    const x = 12
    // Sit above the "Created with StagePlan" credit when it's drawn, so
    // the two never overlap. Credit line is ~14px tall (10px font + 4px
    // breathing room) and itself anchored at the bottom-text baseline.
    const creditReserve = creditShown ? 16 : 0
    const bottomY = h - 24 - creditReserve

    ctx.save()
    ctx.fillStyle = '#222'
    ctx.font = '11px sans-serif'
    ctx.textAlign = 'left'
    ctx.textBaseline = 'bottom'
    lines.forEach((line, i) => {
      ctx.fillText(line, x, bottomY - (lines.length - 1 - i) * lineHeight)
    })
    ctx.restore()
  }

  // Light-grey vertical "STAGE RIGHT" / "STAGE LEFT" labels on the canvas
  // edges, from the performer's perspective. Stage right = audience left
  // = canvas left; stage left = canvas right. Both rotated so they read
  // bottom-to-top (the spine-text convention).
  private drawStageDirections(ctx: CanvasRenderingContext2D, w: number, h: number) {
    ctx.save()
    ctx.fillStyle = '#ddd'
    ctx.font = 'bold 26px sans-serif'
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'

    // Left edge — Stage Right
    ctx.save()
    ctx.translate(26, h / 2)
    ctx.rotate(-Math.PI / 2)
    ctx.fillText('STAGE RIGHT', 0, 0)
    ctx.restore()

    // Right edge — Stage Left
    ctx.save()
    ctx.translate(w - 26, h / 2)
    ctx.rotate(-Math.PI / 2)
    ctx.fillText('STAGE LEFT', 0, 0)
    ctx.restore()

    ctx.restore()
  }

  // ---------------------------------------------------------------------------
  // Row summary — bottom-right corner, plus any Layout-tab drag offset
  // ---------------------------------------------------------------------------

  private drawRowSummary(ctx: CanvasRenderingContext2D, config: ChartConfig, w: number, h: number) {
    const lines = config.rows.map((row, i) => {
      const count = row.chairs.filter(c => c.enabled).length
      const label = config.showRowLabels ? `Row ${row.label}` : `Row ${i + 1}`
      return `${label}: ${count} chair${count !== 1 ? 's' : ''}`
    })

    const totals = countSeating(config)
    // With a single row the total would just repeat its line — unless fixed
    // instruments add to it, since they aren't part of any row's count.
    if (config.rows.length > 1 || totals.hasExtras) {
      const plural = (n: number, word: string) => `${n} ${word}${n !== 1 ? 's' : ''}`
      const parts: string[] = []
      // Always show a chair count unless the chart is purely stools/standing.
      if (totals.chairs > 0 || (totals.stools === 0 && totals.standing === 0)) parts.push(plural(totals.chairs, 'chair'))
      if (totals.stools > 0) parts.push(plural(totals.stools, 'stool'))
      if (totals.standing > 0) parts.push(`${totals.standing} standing`)
      if (totals.stands > 0) parts.push(plural(totals.stands, 'stand'))
      lines.push(`Total: ${parts.join(' · ')}`)
    }
    if (totals.stands > 0) lines.push('× = music stand')
    // Riser tier heights used to be drawn on the diagram itself, next to each
    // platform — but on a busy chart that text often landed under a chair.
    // One summary line down here reads cleanly regardless of layout.
    const tiers = Array.from(new Set(config.rows.map(r => r.riser ?? 0).filter(l => l > 0))).sort((a, b) => a - b)
    if (tiers.length > 0) {
      const stepCm = config.riserStepHeight ?? RISER_STEP_HEIGHT_DEFAULT
      const desc = tiers.map(l => stepCm > 0 ? `Tier ${l} +${l * stepCm}cm` : `Tier ${l}`).join(', ')
      lines.push(`Risers: ${desc}`)
    }

    // Pure black at 12px, not the old #222/11px: on a printed chart the
    // summary was quiet enough that people didn't notice it was there.
    const lineHeight = 16
    const PAD = 4

    ctx.save()
    ctx.fillStyle = '#000'
    ctx.font = '12px sans-serif'
    ctx.textAlign = 'right'
    ctx.textBaseline = 'bottom'

    // Right-aligned block anchored at its bottom-right corner. The drag offset
    // is clamped so the block stays fully on the canvas — offsets are canvas px
    // from the corner, so a smaller canvas (phone, PNG export) could otherwise
    // push a dragged summary off the edge.
    const blockW = Math.max(0, ...lines.map(l => ctx.measureText(l).width))
    const blockH = lines.length * lineHeight
    let x = Math.min(w - PAD, Math.max(blockW + PAD, w - 12 + (config.summaryOffsetX ?? 0)))
    let bottomY = Math.min(h - PAD, Math.max(blockH + PAD, h - 24 + (config.summaryOffsetY ?? 0)))
    // Step out from under any floating control it overlaps: below it if that
    // still fits on the canvas, else to its right. Two passes so stepping off
    // one control onto a neighbour (undo → zoom) resolves too.
    const fit = this.viewScale || 1
    for (let pass = 0; pass < 2; pass++) {
      for (const r of this.avoidRects) {
        const rx = r.x / fit, ry = r.y / fit, rw = r.w / fit, rh = r.h / fit
        const overlaps = x - blockW < rx + rw && x > rx && bottomY - blockH < ry + rh && bottomY > ry
        if (!overlaps) continue
        if (ry + rh + blockH + PAD <= h - PAD) bottomY = ry + rh + PAD + blockH
        else x = Math.min(w - PAD, rx + rw + PAD + blockW)
      }
    }
    this.summaryDrawnOffset = { x: x - (w - 12), y: bottomY - (h - 24) }

    lines.forEach((line, i) => {
      ctx.fillText(line, x, bottomY - (lines.length - 1 - i) * lineHeight)
    })
    if (lines.length) {
      this.summaryHit = { x: x - blockW - 6, y: bottomY - blockH - 2, w: blockW + 12, h: blockH + 6 }
      if (this.layoutMode) {
        const b = this.summaryHit
        ctx.strokeStyle = '#2563eb'
        ctx.lineWidth = 1
        ctx.setLineDash([4, 3])
        ctx.strokeRect(b.x, b.y, b.w, b.h)
      }
    }
    ctx.restore()
  }

  // Pink dashed alignment guides (see snap.ts). Lines run well past the canvas
  // and get clipped; arcs cover the chairs' side of the conductor plus a
  // little, since that's where anything snaps to them.
  private drawSnapGuides(ctx: CanvasRenderingContext2D, ox: number, oy: number, chartScale: number, flipped: boolean) {
    if (this.snapGuides.length === 0) return
    const px = 1 / ((this.viewScale || 1) * chartScale)   // one CSS px in chart units
    const FAR = 1e4
    ctx.save()
    ctx.strokeStyle = '#db2777'
    ctx.lineWidth = px
    ctx.setLineDash([5 * px, 4 * px])
    for (const g of this.snapGuides) {
      ctx.beginPath()
      if (g.kind === 'v') { ctx.moveTo(g.x, -FAR); ctx.lineTo(g.x, FAR) }
      else if (g.kind === 'h') { ctx.moveTo(-FAR, g.y); ctx.lineTo(FAR, g.y) }
      else if (g.kind === 'arc') {
        const [a0, a1] = flipped ? [-0.3, Math.PI + 0.3] : [Math.PI - 0.3, 2 * Math.PI + 0.3]
        ctx.arc(ox, oy, g.r, a0, a1)
      } else {
        ctx.moveTo(g.x1, g.y1); ctx.lineTo(g.x2, g.y2)
      }
      ctx.stroke()
    }
    ctx.restore()
  }

  summaryHitTest(x: number, y: number): boolean {
    const s = this.summaryHit
    return !!s && x >= s.x && x <= s.x + s.w && y >= s.y && y <= s.y + s.h
  }

  private drawCredit(ctx: CanvasRenderingContext2D, h: number) {
    ctx.save()
    ctx.fillStyle = '#222'
    ctx.font = '10px sans-serif'
    ctx.textAlign = 'left'
    ctx.textBaseline = 'bottom'
    ctx.fillText('Created with StagePlan  https://benperche.github.io/StagePlan/', 12, h - 12)
    ctx.restore()
  }

  // ---------------------------------------------------------------------------
  // Drawing primitives
  // ---------------------------------------------------------------------------

  // A chair counts as "nudged" (worth the Layout-tab blue outline) only in
  // layout mode and only when it actually carries a non-trivial offset.
  private isNudged(chair: Chair): boolean {
    return this.layoutMode && chair.offset !== undefined && Math.abs(chair.offset) > 0.5
  }

  private drawChair(
    ctx: CanvasRenderingContext2D,
    chair: Chair,
    cx: number, cy: number,
    condX: number, condY: number,
    fontSize: number,
    highlight = false,
    rowHover = false,
    preview: HoverPreview | null = null,
    selected = false,
  ) {
    const faceAngle = Math.atan2(condY - cy, condX - cx)

    ctx.save()
    ctx.translate(cx, cy)
    ctx.rotate(faceAngle + Math.PI / 2)

    // Standing player: no chair/stool glyph at all, just the label (drawn
    // below) and whatever stand the caller adds.
    if (chair.noSeat) {
      // nothing to draw here
    } else if (chair.isStool) {
      // Round seat with four small legs poking out at the diagonals —
      // a double-bass stool. Keeps the chair's colour so colour-coding
      // (e.g. principals) still applies.
      const r = CHAIR_HALF - 2
      const legLen = 5
      const legW = 3
      ctx.fillStyle = '#333'
      for (let i = 0; i < 4; i++) {
        const a = Math.PI / 4 + i * Math.PI / 2
        const lx = Math.cos(a) * (r - 1)
        const ly = Math.sin(a) * (r - 1)
        ctx.save()
        ctx.translate(lx, ly)
        ctx.rotate(a)
        ctx.fillRect(0, -legW / 2, legLen, legW)
        ctx.restore()
      }
      ctx.beginPath()
      ctx.arc(0, 0, r, 0, Math.PI * 2)
      ctx.fillStyle = chair.color
      ctx.fill()
      ctx.strokeStyle = '#555'
      ctx.lineWidth = 1.5
      ctx.stroke()
    } else {
      ctx.beginPath()
      ctx.rect(-CHAIR_HALF, -CHAIR_HALF, CHAIR_SIZE, CHAIR_SIZE)
      ctx.fillStyle = chair.color
      ctx.fill()
      ctx.strokeStyle = '#555'
      ctx.lineWidth = 1.5
      ctx.stroke()

      // Back rail on the outer edge (away from conductor)
      ctx.beginPath()
      ctx.moveTo(-CHAIR_HALF, CHAIR_HALF)
      ctx.lineTo(CHAIR_HALF, CHAIR_HALF)
      ctx.strokeStyle = '#333'
      ctx.lineWidth = 4
      ctx.stroke()
    }

    // Row-hover highlight: a translucent amber wash matching the seat's shape
    // (square chair / round stool) and orientation, so it never looks out of
    // place against the square chairs. Drawn in the rotated frame.
    if (rowHover) {
      ctx.fillStyle = 'rgba(245, 158, 11, 0.28)'
      ctx.strokeStyle = 'rgba(217, 119, 6, 0.9)'
      ctx.lineWidth = 2
      if (chair.isStool) {
        ctx.beginPath()
        ctx.arc(0, 0, CHAIR_HALF + 2, 0, Math.PI * 2)
        ctx.fill()
        ctx.stroke()
      } else {
        // Normal seats and standing slots both get a square so the row's
        // position reads clearly even where a player is standing (no glyph).
        ctx.fillRect(-CHAIR_HALF - 2, -CHAIR_HALF - 2, CHAIR_SIZE + 4, CHAIR_SIZE + 4)
        ctx.strokeRect(-CHAIR_HALF - 2, -CHAIR_HALF - 2, CHAIR_SIZE + 4, CHAIR_SIZE + 4)
      }
    }

    // Armed-tool hover preview, in the rotated frame so it hugs the seat:
    // Colour = the armed colour washed on at half strength; Hide = the chair
    // dimmed toward white with a dashed outline (it's about to disappear).
    // The Label preview is text, drawn upright with the label further down.
    if (preview?.kind === 'color') {
      ctx.fillStyle = preview.color
      ctx.globalAlpha = 0.55
      if (chair.isStool) {
        ctx.beginPath()
        ctx.arc(0, 0, CHAIR_HALF - 2, 0, Math.PI * 2)
        ctx.fill()
      } else {
        ctx.fillRect(-CHAIR_HALF, -CHAIR_HALF, CHAIR_SIZE, CHAIR_SIZE)
      }
      ctx.globalAlpha = 1
    } else if (preview?.kind === 'hide' && chair.enabled) {
      ctx.fillStyle = 'rgba(255, 255, 255, 0.62)'
      ctx.strokeStyle = '#999'
      ctx.lineWidth = 1.5
      ctx.setLineDash([3, 3])
      if (chair.isStool) {
        ctx.beginPath()
        ctx.arc(0, 0, CHAIR_HALF - 2, 0, Math.PI * 2)
        ctx.fill()
        ctx.stroke()
      } else {
        ctx.fillRect(-CHAIR_HALF, -CHAIR_HALF, CHAIR_SIZE, CHAIR_SIZE)
        ctx.strokeRect(-CHAIR_HALF, -CHAIR_HALF, CHAIR_SIZE, CHAIR_SIZE)
      }
      ctx.setLineDash([])
    }

    // Marquee selection: an orange ring matching the drop slots, so it's
    // obvious which chairs a slot click is about to move.
    if (selected) {
      ctx.strokeStyle = '#f97316'
      ctx.lineWidth = 2.5
      if (chair.isStool) {
        ctx.beginPath()
        ctx.arc(0, 0, CHAIR_HALF + 2, 0, Math.PI * 2)
        ctx.stroke()
      } else {
        ctx.strokeRect(-CHAIR_HALF - 2.5, -CHAIR_HALF - 2.5, CHAIR_SIZE + 5, CHAIR_SIZE + 5)
      }
    }

    // Layout tab: a nudged chair gets a blue outline so it's obvious which
    // ones have been moved off their default slot.
    if (highlight && !chair.noSeat) {
      ctx.strokeStyle = '#2563eb'
      ctx.lineWidth = 2.5
      if (chair.isStool) {
        ctx.beginPath()
        ctx.arc(0, 0, CHAIR_HALF, 0, Math.PI * 2)
        ctx.stroke()
      } else {
        ctx.strokeRect(-CHAIR_HALF - 1.5, -CHAIR_HALF - 1.5, CHAIR_SIZE + 3, CHAIR_SIZE + 3)
      }
    }

    ctx.restore()

    // A hovered chair with an armed Label previews that label as a ghost in
    // place of its current text (stamping overwrites, so this IS the outcome).
    const previewLabel = preview?.kind === 'label' ? preview.text : null
    this.drawSeatLabel(ctx, previewLabel ?? chair.label, cx, cy, fontSize, 1, previewLabel !== null)
  }

  // A label on a seat: chairs in rows, and the single chair / stool (`scale` is
  // their size setting). Drawn upright, supports % as a line-break within the
  // label. Long labels (e.g. "Tenor S 1") shrink-to-fit: measure the widest
  // line and step the font size down (floored at 7px) instead of letting
  // fillText's maxWidth horizontally squish the glyphs into a smear.
  // maxWidth stays on the draw as a last resort for extreme labels.
  private drawSeatLabel(
    ctx: CanvasRenderingContext2D,
    text: string,
    cx: number, cy: number,
    fontSize: number,
    scale = 1,
    ghost = false,
  ) {
    if (!text) return
    const lines = text.split('%')
    const maxW = (CHAIR_SIZE + 4) * scale
    let fs = Math.max(7, Math.max(8, fontSize - 2) * scale)
    ctx.save()
    ctx.font = `bold ${fs}px sans-serif`
    const widest = Math.max(...lines.map(l => ctx.measureText(l).width))
    if (widest > maxW) {
      fs = Math.max(7, Math.floor(fs * maxW / widest))
      ctx.font = `bold ${fs}px sans-serif`
    }
    const lh = fs + 3
    const totalH = lines.length * lh
    ctx.fillStyle = '#222'
    if (ghost) ctx.globalAlpha = 0.5
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    lines.forEach((line, i) => {
      const ly = cy - totalH / 2 + i * lh + lh / 2
      ctx.fillText(line, cx, ly, maxW)
    })
    ctx.restore()
  }

  private drawGhostChair(
    ctx: CanvasRenderingContext2D,
    cx: number, cy: number,
    condX: number, condY: number,
  ) {
    const faceAngle = Math.atan2(condY - cy, condX - cx)
    ctx.save()
    ctx.translate(cx, cy)
    ctx.rotate(faceAngle + Math.PI / 2)
    ctx.beginPath()
    ctx.rect(-CHAIR_HALF, -CHAIR_HALF, CHAIR_SIZE, CHAIR_SIZE)
    ctx.setLineDash([3, 3])
    ctx.strokeStyle = '#ccc'
    ctx.lineWidth = 1
    ctx.stroke()
    ctx.setLineDash([])
    ctx.restore()
  }

  /**
   * Draw a music stand as an × symbol, positioned between the chair origin
   * and the conductor.  For shared stands, pass the midpoint of the two chairs
   * as (cx, cy).
   */
  standHitTest(x: number, y: number): HitTarget | null {
    for (const t of this.standHitTargets) {
      const dx = x - t.x, dy = y - t.y
      if (dx * dx + dy * dy <= t.radius * t.radius) return t
    }
    return null
  }

  // Whether an instrument's stand × (drawn `dist` from its centre, toward the
  // conductor) would touch its label: one 11px line centred on cx, with its
  // top at labelTop. The × is treated as a circle, since it turns to face the
  // conductor.
  private standHitsLabel(
    cx: number, cy: number,
    condX: number, condY: number,
    dist: number, labelHalfW: number, labelTop: number,
  ): boolean {
    const len = Math.hypot(condX - cx, condY - cy)
    if (len === 0) return false   // drawStandX draws nothing here either
    const sx = cx + (condX - cx) / len * dist
    const sy = cy + (condY - cy) / len * dist
    const dx = Math.max(0, Math.abs(sx - cx) - labelHalfW)
    const dy = Math.max(0, labelTop - sy, sy - (labelTop + 11))
    return Math.hypot(dx, dy) < STAND_SIZE * Math.SQRT2 + 2
  }

  private drawStandX(
    ctx: CanvasRenderingContext2D,
    cx: number, cy: number,
    condX: number, condY: number,
    distOverride?: number,
    hitOwner?: { rowIndex: number; chairIndex: number },
  ) {
    const dx = condX - cx
    const dy = condY - cy
    const len = Math.sqrt(dx * dx + dy * dy)
    if (len === 0) return
    const nx = dx / len
    const ny = dy / len

    const dist = distOverride ?? (CHAIR_HALF + STAND_GAP + STAND_SIZE)
    const sx = cx + nx * dist
    const sy = cy + ny * dist

    if (hitOwner) {
      this.standHitTargets.push({ ...hitOwner, x: sx, y: sy, radius: STAND_SIZE * 2.5 })
    }

    const angle = Math.atan2(ny, nx)

    ctx.save()
    ctx.translate(sx, sy)
    // Rotate so the diagonals stay as diagonals relative to the chair —
    // the stand reads as × not +. (Adding π/4 here would align an arm
    // with the chair→conductor radial line and make the symbol look
    // like + when the chair sits at the front of an arc.)
    ctx.rotate(angle)
    ctx.strokeStyle = '#555'
    ctx.lineWidth = 2
    ctx.lineCap = 'round'
    ctx.beginPath()
    ctx.moveTo(-STAND_SIZE, -STAND_SIZE)
    ctx.lineTo(STAND_SIZE, STAND_SIZE)
    ctx.moveTo(STAND_SIZE, -STAND_SIZE)
    ctx.lineTo(-STAND_SIZE, STAND_SIZE)
    ctx.stroke()
    ctx.restore()
  }

  private drawSeatNumber(
    ctx: CanvasRenderingContext2D,
    cx: number, cy: number,
    condX: number, condY: number,
    num: string,
    fontSize: number,
  ) {
    const dx = condX - cx
    const dy = condY - cy
    const len = Math.sqrt(dx * dx + dy * dy)
    if (len === 0) return
    const nx = -dx / len
    const ny = -dy / len
    const offset = CHAIR_HALF + 9

    ctx.save()
    ctx.fillStyle = '#444'
    ctx.font = `${Math.max(9, fontSize - 3)}px sans-serif`
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.fillText(num, cx + nx * offset, cy + ny * offset)
    ctx.restore()
  }

  private drawRowLabel(ctx: CanvasRenderingContext2D, label: string, x: number, y: number) {
    ctx.save()
    ctx.fillStyle = '#333'
    ctx.font = 'bold 13px sans-serif'
    ctx.textAlign = 'right'
    ctx.textBaseline = 'middle'
    ctx.fillText(label, x, y)
    ctx.restore()
  }

  private drawConductor(
    ctx: CanvasRenderingContext2D,
    ox: number, oy: number,
    yDir: number,
    config: ChartConfig,
  ) {
    const rx = ox - COND_W / 2
    const ry = oy - COND_H / 2
    const label = config.conductor.label ?? 'COND'

    // Always store hit rect so clicking works whether shown or not
    this.conductorHit = { x: rx, y: ry, w: COND_W, h: COND_H }

    if (!config.conductor.show) {
      ctx.save()
      ctx.strokeStyle = '#bbb'
      ctx.lineWidth = 1.5
      ctx.setLineDash([3, 3])
      ctx.strokeRect(rx, ry, COND_W, COND_H)
      ctx.fillStyle = '#bbb'
      ctx.font = '9px sans-serif'
      ctx.textAlign = 'center'
      ctx.textBaseline = 'middle'
      ctx.fillText(label, ox, oy, COND_W - 6)
      ctx.setLineDash([])
      ctx.restore()
      return
    }

    ctx.save()
    ctx.fillStyle = '#555'
    ctx.fillRect(rx, ry, COND_W, COND_H)
    ctx.strokeStyle = '#333'
    ctx.lineWidth = 2
    ctx.strokeRect(rx, ry, COND_W, COND_H)
    ctx.fillStyle = '#fff'
    ctx.font = 'bold 11px sans-serif'
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.fillText(label, ox, oy, COND_W - 6)
    ctx.restore()

    if (config.conductor.hasStand) {
      const sw = 32, sh = 16
      const sy = oy + yDir * (COND_H / 2 + 4)
      ctx.save()
      ctx.fillStyle = '#aaa'
      ctx.fillRect(ox - sw / 2, sy, sw, yDir * sh)
      ctx.strokeStyle = '#777'
      ctx.lineWidth = 1
      ctx.strokeRect(ox - sw / 2, sy, sw, yDir * sh)
      ctx.restore()
    }
  }
}
