# StagePlan — Developer Reference

Internal notes for working on the codebase. Not user-facing.

## Stack & layout

- **Vite + TypeScript**, no framework — vanilla DOM + a single canvas.
- **HTML5 Canvas** for all chart rendering. No SVG, no drawing library.
- Hosted on **GitHub Pages**. Build: `npm run build`; preview: `npm run dev`.
- **Vitest** unit-test suite (`npm test`) covers the pure modules —
  `tests/section-layout.test.ts`, `tests/presets.test.ts`,
  `tests/serializer.test.ts`. No DOM/renderer tests (the renderer needs a real
  `<canvas>`); `main.ts` is untested glue.
- Single-page: `index.html` + `src/*.ts` + `src/style.css`.
- **Layout**: desktop is a flex row — fixed-width `#sidebar` + flexible
  `#canvas-area`. Below **640px** (`@media` in `style.css`) it stacks into a
  column: the chart preview pins to the top (`order: -1`, ~42vh), the tabbed
  controls scroll underneath, and `.tab-bar` becomes `position: sticky` so the
  tabs stay reachable. The canvas backing always matches its display box 1:1
  (`resizeCanvas`) — never a fixed floor — so the chart is never squished; the
  auto-fit scale shrinks it to fit instead.

## File map (what lives where)

| File | Role |
|---|---|
| `src/types.ts` | Pure data shapes — `Chair`, `Row`, `ChartConfig`, `FixedInstrument`, hit-test types. The schema. No logic. |
| `src/state.ts` | Factory functions (`makeChair`, `makeRow`, `makeDefaultConfig`, `makeInstrument`), `cloneConfig`, and the `History` class for undo/redo. Anything that *creates* a domain object. |
| `src/renderer.ts` | The `Renderer` class. Takes a `ChartConfig`, draws it to a `<canvas>`, exposes hit-test methods. Holds the cached background `Image`. **Zero awareness of DOM/sidebar.** |
| `src/section-layout.ts` | Pure row-radius/group-layout math shared by the renderer and the orchestra generator: `computeRowRadii`/`rowBaseRadius`/`riserExtraDepth` (cumulative per-row radius from the conductor, incl. `gapBefore` and riser step-back — the single source of truth so the renderer's draw pass and its Layout-tab drag handles can never drift), plus `computeGroupLayout`/`applyGroupedRowRadii` (grouped-wedge spacing for string sections). No DOM/canvas awareness. |
| `src/snap.ts` | Pure snapping geometry for instrument drags: `snapPoint(p, targets, threshold)` → snapped point + `SnapGuide[]`. Targets are vertical/horizontal lines (optionally mirror lines across the centre) and arcs around the conductor. No DOM/canvas awareness; unit-tested. |
| `src/seating-totals.ts` | Pure `countSeating(config)` → chairs / stools / standing / music stands for the seating summary, including fixed instruments. Unit-tested; the renderer only formats the result. |
| `src/instrument-glyphs.ts` | Pure draw functions for each fixed-instrument glyph (drum kit, piano, amp, timpani, mallet, generic rectangle). Each draws at (0, 0) in the current canvas frame and returns its `{ hw, hh, labelInside }` bounding box. No class — just stateless functions. |
| `src/presets.ts` | The preset library, the Boosey & Hawkes notation parser (`parseOrchestraNotation`, `describeComposition`), and the orchestra-row builder (`buildOrchestraRows`). Self-contained: input shorthand → `Row[]`. |
| `src/serializer.ts` | Persistence — JSON save/load, URL-hash encode/decode, PNG export. The hash encoder strips `backgroundImage` (too big for a URL) and reports back. |
| `src/chart-file.ts` | Pure helpers for the Save / Save as / New flow: `fingerprint(config)` (has this chart changed?) and name suggestions. Unit-tested. |
| `src/recovery.ts` | Which recovery copy (autosave) belongs to which tab, using sessionStorage ids and Web Locks, plus finding, taking and pruning copies whose tabs have closed. No UI; the browser features are passed in, so the unit tests can run several tabs at once. |
| `src/library.ts` | Browser-only chart library backed by IndexedDB (DB `stageplan`, stores `charts` and `folders`). Exposes CRUD: `listCharts/loadChart/createChart/updateChart/restorePrevious/deleteChart/duplicateChart/renameChart/moveChart` and `listFolders/createFolder/deleteFolder`. Pure storage — no UI. |
| `src/main.ts` | The UI/glue. App state (`config`, history, drag tracking), event handlers, init, render loop trigger. The orchestration that ties everything together. |
| `src/dom.ts` | All `document.getElementById` lookups. One file, organised by sidebar panel, so adding a new control means editing one obvious place. |
| `index.html` | Sidebar markup (organised into three tabs — Setup / Edit / Export), modal markup, canvas element + undo/redo overlay. |
| `src/style.css` | All styles. |

## Sidebar tabs

The sidebar is organised into four tabs (single-button switch, no
nested state):

| Tab | Contains |
|---|---|
| **Setup** | Chart (title, layout, rows, flip/show-conductor/conductor-stand, **stage directions**, **show credit**), Preset Arrangements, Stage Background (incl. **Chart scale %**), Notes |
| **Edit** | Rows, Edit chairs (Hide / Stand / Stool / Colour / Label / Instruments, each with its own contextual sub-panel), Numbers & labels (display toggles), Large / Fixed Instruments |
| **Layout** | Per-row distance/span/nudge fine-tuning on the chart, default arc-range handles, Defaults (row spacing, arc range), reset buttons |
| **Export** | Print/PDF, Export PNG, Download backup file (JSON), Copy share link |

The chart-scale / stage-directions / credit controls used to live in a
separate "Advanced Layout" modal — that's gone; they're plain Setup controls
now. (There is no Advanced modal anymore.)

Each panel is wrapped in a `<div class="tab-content" data-tab-content="…">`
container. Clicking a tab toggles `active` on its button and on the
matching content wrapper; `.tab-content` defaults to `display: none`
and `.tab-content.active` flips to flex.

Undo and Redo live as **floating overlay buttons** in the top-left of
the canvas area, not in any tab — they're always accessible.

### File bar

`.sidebar-pinned` (sticky, above the panels) holds the **file bar** and the
tabs, so both stay in view while a panel scrolls. The file bar shows the
chart's name (click to rename, or to save a chart that never has been), its
status (*Not saved yet* / *Unsaved changes* / *Saved*, from `updateFileBar()`),
and **Save**, **Save as…**, **New…** and **My charts**. See *Chart files* under
Persistence for how it all works.

### Library drawer

My charts is **not** a tab — it's a left slide-in drawer (`#library-drawer`)
opened from the file bar. It only opens and organises charts (saving and New
are in the file bar): folders, search, **Open backup file**, and per-chart
open / rename / duplicate / restore previous version (⏪, only if there is one)
/ move / delete. Names get their own line, since versions of one concert often
differ only at the end. Opening a chart closes the drawer, as do ✕, the
backdrop and Escape. `openLibrary/closeLibrary` in `main.ts` toggle the `.open`
class + backdrop.

## View zoom/pan (screen-only)

Floating `−  NNN%  +` controls in the bottom-right of the canvas zoom the
chart for on-screen inspection. This is a pure **CSS transform** on the
`<canvas>` element (`translate(panX,panY) scale(zoom)`, `transform-origin:
0 0`) — it never touches `config`, undo history, PNG export or print, which
always render the full chart at full resolution (print CSS forces
`transform: none`). State lives in `viewZoom/viewPanX/viewPanY` in `main.ts`.

- Buttons step by 1.25×; ctrl/cmd + wheel (= trackpad pinch) zooms toward the
  cursor; clamp `[1, 6]`. The wheel factor is `exp(-delta * ZOOM_WHEEL_SENSITIVITY)`
  over a delta first **normalised out of `deltaMode`** — Firefox reports LINES
  (≈3/notch) and some setups PAGES, either of which makes a pixel-tuned factor
  imperceptible — then clamped to ±240px so one outsized event can't leap the
  whole range.
- **Touch pinch**: the canvas has `touch-action: none`, so two simultaneous
  touch pointers are tracked in `touchPoints`/`pinchState` (main.ts, after the
  pointerup handler) — the view scales about the finger midpoint via the same
  `setZoom` maths and follows the midpoint as a two-finger pan while zoomed.
  The second finger landing aborts any in-progress single-finger gesture.
- Pan by dragging empty space while zoomed (`panState`); a non-moving press
  still falls through to the chair `click` handler, and a moved pan sets
  `suppressClickAfterPan` so it doesn't toggle a chair. **Holding Space** pans
  from anywhere on the canvas, not just empty background (`spaceHeld`, gated on
  `viewZoom > 1` since there's nothing to pan at fit) — dense charts leave very
  little background to grab. Space is held-not-toggled, ignored while typing,
  and released on window blur so alt-tabbing can't strand it.
- Because the zoom is a CSS transform, `getBoundingClientRect()` already
  reflects it, so `pointerCanvasCoords` divides by `rect.width/height` to get
  backing pixels and **all hit-testing keeps working at any zoom** with no
  per-feature changes.

## Auto-fit scale (`renderer.viewScale`)

The chart is drawn at fixed pixel sizes (a chair is 30px, `BASE_RADIUS` 130,
etc.). To make it fit any canvas — a wide desktop, a short window, a phone —
`render()` computes a single uniform `computeFitScale()` and applies it as the
outermost `ctx.scale()`. It **auto-fills** a target fraction of the canvas
(`Renderer.FILL`, 0.93): small layouts scale *up*, big ones scale *down* so the
chart always fills the page-ish area without ever overflowing. This is **not**
the same as `config.chartScale` (see below); auto-fit wraps everything (title,
notes, chart) so the whole drawing fits.

- `config.chartScale` is the user's manual **override**, applied as the inner
  transform around the conductor. 100% = a clean auto-fill; >100% grows the
  seating past the fill (may clip), <100% shrinks it. So it multiplies the
  auto-fill rather than being an absolute size.
- **Exception — a background photo** (`config.backgroundImage`) switches off
  auto-fill: the chart sits at its natural size (× chartScale) so you can match
  it to the stage in the image, only shrinking to avoid overflow.
- It replaced the old `effectiveRowSpacing` height-squeeze, which pulled rows
  together to fit — that made music stands overlap the chairs of the row
  behind. Scaling the whole chart down keeps spacing proportional. (The
  function still exists but is now a pass-through returning the user's spacing.)
- `computeFitScale` estimates the chart's natural extent (`contentExtents`:
  arc/straight chair span + far-out fixed instruments) vs the canvas.
  `contentExtents` returns `back`/`front` (the up/down extents from the
  conductor); an instrument extends **only the side it actually sits on**
  (negative `dy` = behind, with the chairs). Counting both sides used to roughly
  double the natural height for a back instrument (e.g. orchestral timpani),
  shrinking the chart and reserving dead space in front of the conductor.
- `computeOy` (the conductor's vertical placement) uses `contentExtents.back` —
  i.e. the chairs **plus any instruments parked behind them** — as the
  chart's far-edge depth, so an instrument-heavy back (timpani, percussion)
  packs the chart down toward the conductor instead of floating with empty space
  below it. Both the auto-fit scale and the conductor position then agree.
- **Frozen mid-drag.** Both read extents via `fitExtents()`, not
  `contentExtents()` directly. On-screen renders pass
  `RenderOptions.freezeView = anyDragActive()` (main.ts `drawCanvas`, the one
  on-screen render call); while it's true, fitting uses the extents of the last
  unfrozen render. Without this, dragging an instrument outward was a feedback
  loop: bigger extents → smaller fit → the unmoved pointer maps further out →
  the instrument follows → the chart ran away from the pointer. On release
  (pointerup re-renders) `resolveFitExtents` eases from the frozen to the live
  extents over `GLIDE_MS`; `renderer.gliding` tells `drawCanvas` to keep
  requesting frames. Export/print renders leave `freezeView` unset, so they
  always fit live and never touch the freeze state. Only fitting is frozen —
  the stage template and title still track the live chart.
- Hit targets are stored in **logical (CSS-space)** coords, so
  `pointerCanvasCoords` divides the incoming pointer by `viewScale * renderDpr`,
  and `chairScreenPos` multiplies by `viewScale` (CSS, no dpr) when placing the
  inline label editor. Everything else (angle/distance math, `canvasToChart`)
  stays in logical space.

### HiDPI / dpr

The canvas **backing store is `cssPx * devicePixelRatio`** (capped at 3×; see
`resizeCanvas`, which measures the canvas's *own* box so the mobile top-padding
strip is respected). So chairs/labels stay crisp on retina + phones, and PNG
export is dpr-sharp too. The renderer separates the two scales: `fit` (CSS) for
layout/`viewScale`, and `fit * dpr` for the actual `ctx.scale()`. `renderDpr`
(module global in `main.ts`) is the single source of truth — set in
`resizeCanvas`, passed to `render({ dpr })`, and re-used by `pointerCanvasCoords`.

### Touch hit areas

`layoutHandleHitTest` enlarges its target to a constant ~22px **on-screen**
radius when `(pointer: coarse)` matches (÷ viewScale so it doesn't shrink with
the auto-fit). The drawn handles stay the same size; only the catch area grows.

### `#canvas-area` offset

The inline label editor is positioned relative to `#canvas-area`, so
`chairScreenPos` adds `canvas.offsetLeft/offsetTop` — 0 on desktop, but ~44px
top on mobile where `#canvas-area` has a `padding-top` strip that drops the
chart below the floating undo/zoom buttons.

## Architectural rules of thumb

- **Renderer is a pure function of `ChartConfig`.** It mutates no state, holds no app state. The only exception: it caches the decoded background image so we don't re-decode every render.
- **`ChartConfig` is the single source of truth.** Saved in JSON, in URL hash, in undo history. Always a single `let config: ChartConfig` in `main.ts`.
- **`main.ts` owns mutation.** Event handlers mutate `config`, then call `renderChart()`.
- **Undo snapshots happen at the start of any user action** that changes state. `history.push(config)` before mutation. The push deep-clones via `cloneConfig`.
- **The conductor is the origin.** All chair positions are computed in polar coords relative to the conductor (semicircle layout) or in row-relative coords (straight layout). Fixed instruments are always polar from the conductor. This is what makes "drag the conductor" translate the whole chart.
- **Conductor interaction is tab-split** (`activeTab` + `conductorMovable()`). It's draggable to move the whole chart (`conductorDragState`, offset in `conductor.offsetX/Y`) in the *positioning* tabs — **Setup** (place against a background) and **Layout** ("Reset conductor position" lives there). In **Edit** it isn't draggable; clicking it renames the podium **in place** (`openConductorLabelEditor`) by reusing the same floating `#chair-label-input` as chair labels — not a `window.prompt`. `editingConductor` flags which target the shared input is bound to (mutually exclusive with `editingChair`); commit/close/advance/key-handling all branch on it. Blank reverts to the default ("COND" via `conductor.label ?? 'COND'`, stored as `undefined`). Show/hide is the "Show conductor" checkbox in Setup (`conductor.show`).

## Render pipeline (one render call)

`renderer.render(canvas, config)`:

1. Clear canvas, apply `config.chartScale`
2. Draw background image (if any), per `config.backgroundFit`
3. Draw chart title — sits a fixed gap above the chart top (`contentTopY`, post-chartScale) plus the user's optional `config.titleGap` ("Title gap (px)" in Setup, also folded into `computeFitScale`'s TITLE_PAD so a big gap never pushes the title off-canvas), not pinned to the canvas top, plus an optional manual `titleOffsetX/Y`. Drawn at canvas scale; `titleHit` (raw canvas px) lets the Layout tab drag it (double-click to reset). `contentTopY` clears the back chair row, the conductor (when flipped), **and any fixed instrument that sits higher** (e.g. percussion behind a concert band) — *every* instrument counts, even ones off to the side the centred title wouldn't touch, so the title stays put instead of jumping while an instrument is dragged across its span. Instrument sizes come from `glyphDims`, which measures the real glyph code on a throwaway off-screen context so there's no duplicated size table.
4. Draw notes (bottom-left)
5. Draw stage directions if enabled (left/right edges, light grey)
6. Dispatch to `renderSemicircle` or `renderStraight` based on `config.layout`
7. Draw fixed instruments on top (always visible over chairs)
8. Draw row summary (bottom-right) — skipped when `config.showSummary === false` (Setup → Display checkbox; undefined = shown). Optional `summaryOffsetX/Y` (raw canvas px from the corner) set by dragging it in the Layout tab — same `textDrag` state as the title, double-click to reset, cleared by Reset all layout tweaks. The drawn position is clamped fully on-canvas (a smaller export/phone canvas can't push it off), and drags start from that clamped `summaryDrawnOffset` so an over-dragged offset has no dead zone. `summaryHit` is its hit box. On screen it also steps out from under the floating DOM controls (undo/zoom, tool pill, Overwrite toggle): `drawCanvas` passes their boxes as `RenderOptions.avoidRects` (canvas CSS px via `overlayRects()` / `clientToCanvasCss`), and the summary moves below — or else right of — any it overlaps. Exports pass none. Hovering the title or summary in Layout shows a drag tip (`updateHandleTip`).
9. Draw credit (bottom-centre, optional)

Hit tests are populated as a side effect of (6) and (7). `main.ts` calls `renderer.hitTest(x, y)` afterward.

## Chair positioning

### Semicircle (renderArcRow)

- Every chair gets one slot. `naturalStep = arcRange / (N - 1)` between adjacent chairs.
- Each chair's natural angle = `startAngle - i * naturalStep`.
- When two adjacent chairs form a desk pair (`standAfter` on the first, or both disabled placeholders), they shift toward the midpoint of their two natural slots until they sit `DESK_PAIR_SPACING` (56 px) apart — or stay put if their natural separation is already tighter.
- **Other chairs in the row are never affected by a pair toggle.** This was a deliberate fix in commit `e11bb43`: the old code consolidated paired chairs into a single slot, which reshuffled the whole row when you toggled a stand and pushed edge desks behind the conductor.

### Straight (renderStraight / renderStraightRowInArc)

- Chairs evenly spaced by `STRAIGHT_CHAIR_SPACING` (40 px), row centred on the conductor's x.
- Used both for pure straight layouts and for the "straight rows from back" feature in semicircle mode.

### Row spacing

- `config.rowSpacing` (default 70 px). User-configurable in the **Layout** tab ("Defaults → Row spacing").
- Fitting the chart to the canvas is handled by the auto-fit scale (see above), **not** by squeezing row spacing — `effectiveRowSpacing` is now a pass-through that always returns the user's value.
- Sized so the seat number behind one row doesn't collide with the shared stand drawn in front of the row behind (stand reaches ~35 px forward, number ~28 px behind — 65 px floor; 70 gives a small gap).

### Layout-tab drag handles (`renderLayoutHandles`)

Drawn only in layout mode; recorded in `layoutHandles` (hit-tested by
`layoutHandleHitTest`) with this-frame geometry in `layoutRows`:

- **distance** (blue diamond, per row) → `row.gapBefore`; **span-start/end**
  (blue dots) → `row.arcStart/arcEnd` (arc) or `straightSpacing/straightOffset`
  (straight); **arc-range-start/end** (purple, chart-wide) → `config.arcRange`
  (width) or, with **Shift/Cmd**, `config.arcCenter` (rotate the whole default
  fan). The purple pair is symmetric so there's no "one end" case — Shift and
  Cmd are interchangeable there. `arcCenter` defaults to π/2 (the apex) and is
  the fallback centre in `rowArcAngles`, so rotating it moves every row that
  hasn't had its own `arcStart/arcEnd` set. Double-clicking either purple
  handle resets **both** width and rotation. (The Layout tab's "Reset all
  layout tweaks" button deliberately leaves it alone — like `arcRange`, it's a
  chart-wide default, not a per-row tweak.)
- **Span-drag modifiers** (`SpanMode` / `spanModeFor`): plain = symmetric
  widen/narrow about the centre; **Shift** = slide the *whole row* sideways
  (straight: `straightOffset` follows the pointer, spacing untouched — arc:
  both ends rotate by the same `dA`, so the span is preserved and no clamping
  is needed); **Cmd/Ctrl** = move only the grabbed end. Shift used to be the
  one-end gesture, but testers reached for Shift wanting to shift a whole
  big-band row and there was no way to do it — so the obvious modifier now
  does the obvious thing and the niche gesture moved to Cmd.
- Dragging a **chair** body sets that one chair's `chair.offset` (tangential
  nudge), clamped to `LAYOUT_MIN_SPACING` from its neighbours (`applyChairDrag`).
- **desk** (teal dot, one per two-chair desk) → drags the whole desk: both
  chairs of the pair get the *same* tangential `offset` delta, so the pair and
  its shared stand slide along the row as a unit (`applyDeskDrag`), clamped so
  neither outer chair overlaps the chair beyond it. The dot sits **on the row
  line, in the gap between the desk's two chairs** (the exact pair midpoint), so
  it's unambiguously tied to them — it's clear of the shared stand ×, which
  `drawStandX` offsets toward the conductor in front of that point. (An earlier
  version pushed the dot radially out behind the desk, which put it near the row
  behind and made it easy to grab the wrong desk.) Desk midpoints are captured
  into `deskHandles` while the rows render, then drawn/registered in
  `renderLayoutHandles`. Double-clicking the dot clears both chairs' offsets.
- **Handle tooltip** (`#handle-tip`, `updateHandleTip`/`handleTipHtml`): hovering
  any handle in layout mode floats a dark pill by the cursor naming that
  handle's gestures, with the modifier keys called out in `<b>`. Modifiers are
  otherwise invisible, and the fix couldn't be more sidebar text (the Layout tab
  is already a legend) — a tooltip costs nothing until you reach for the handle
  you're curious about. Mouse-only (`hasFinePointer`), hidden during any drag
  and on tab change. Positioned below-right of the cursor, flipped/clamped to
  stay inside `#canvas-area`; `pointer-events: none` so it never eats the drag
  it's describing.

## Keyboard shortcuts

All registered in the single `document` keydown listener in `bindEvents`, which
early-returns while the inline chair-label editor has focus, and guards the
plain-key shortcuts against INPUT/TEXTAREA/contentEditable targets.

- **Cmd/Ctrl+Z**, **Cmd/Ctrl+Shift+Z / +Y** — undo / redo.
- **Cmd/Ctrl+S**, **Cmd/Ctrl+Shift+S** — Save / Save as. A separate *capture-phase*
  listener, so it also works while typing a chair label. It blurs and refocuses
  the field being typed in first, because most only commit on blur.
- **Cmd/Ctrl+1…4** — switch sidebar tab (calls the same `switchTab` the tab
  buttons use).
- **Escape** — `cancelActiveDrag()` first (see below), then close
  modal/drawer, then disarm the chair tool.
- **?** — opens the About panel scrolled to `#about-shortcuts`, the one place
  every shortcut is written down for users. `localiseShortcutKeys()` rewrites
  its `<kbd>Cmd</kbd>` labels to Ctrl off-Mac at init.
- **Space (held)** — arms pan-drag; see the view-zoom section.
- **Delete/Backspace**, **arrow keys** — act on the selected fixed instrument.

**`cancelActiveDrag()`** aborts a gesture mid-flight: every drag state extends
`DragBase` (`preDragConfig` + `moved`), so it restores that snapshot and, when
the drag had already pushed history, drops that entry too
(`history.discardLast()` — not `undo`, which would leave the cancelled drag
redoable) — so Escape leaves no stray undo or redo step. It clears every drag state plus the marquee
and pan, and sets `suppressClickAfterPan` so the eventual pointerup can't fire
a chair tool.

## Chair tools & labelling

The **Edit chairs** panel is the one workspace for "what a chair click does".
`setChairTool(tool)` is the single source of truth: it sets `activeTool`,
toggles the tool-button highlights, shows exactly one contextual sub-panel,
clears any armed instrument selection, closes the inline label editor, and
refreshes the canvas tool pill (below).

**`activeTool` is nullable — null (the default) is "select mode"**: no tool
armed, and clicking a chair/stand opens the same context menu as a right-click
(`openCanvasContextMenu`), so single-chair edits are noun-first and need no mode
at all. A tool arms via its button and **disarms** via a second click on the
same button, Escape, or the pill's ✕ — every way into a mode is a way out.
Marquee drags don't start in select mode (nothing to bulk-apply).

**The tool pill** (`#tool-pill`, `updateToolPill()`): while a tool is armed, a
pill floats at the top of the canvas (right of the undo + zoom clusters;
second row ≤640px) naming the tool and its payload — armed instrument label,
stand/seat mode, colour swatch — plus a ✕ to put it down. Re-rendered on tool
change, payload change (sub-panel mode buttons, colour input, instrument
picker) and tab switch; shown on Edit *and* Setup (armed tools apply to chair
clicks there too), hidden on Layout/Export and in print. This is the answer to
"what will my next click do" without glancing at the sidebar.

**Hover preview** (`HoverPreview` in renderer.ts, `currentHoverPreview()` in
main.ts): with a tool armed in the Edit tab, the single chair under the
pointer (`renderer.hoverChair`) draws the click's outcome as a ghost — Hide
dims it toward white with a dashed outline, Colour washes the armed swatch on
at half strength, an armed Label ghosts its text in at 50% alpha in place of
the current label. Only tools with one deterministic outcome preview
(stand/stool cycle on repeat clicks; free-type Label opens an editor).
`main.ts` sets `renderer.hoverPreview` before every render; tool/payload
changes call `rerenderCanvasOnly()` so a chair already under the pointer
previews the *new* tool (the `setHoverChair` same-chair short-circuit would
otherwise leave a stale ghost).

The five tools (`ChairTool`) and their sub-panels:

- **Hide** (`toggle`) — toggles `chair.enabled`, then `repackLabelsAfterToggle`
  re-flows the row's labels so none strand on the hidden seat: the toggled chair
  and every still-enabled chair after it rotate labels by one (hide = rotate
  right, so the hidden seat parks the trailing label and the later chairs pack
  up; show = rotate left, the exact inverse, so un-hiding the same chair
  restores the original order). Pre-existing hidden chairs (preset spacers) are
  skipped so their blanks never flow into a visible seat.
- **Stand** — `#stand-bulk` is an **armed-mode selector** (Solo / In desks /
  Remove → `standMode`); the armed mode is what both a single click
  (`applyStandToChair`) and a marquee drag apply.
- **Stool** — `#stool-bulk` is an armed-mode selector (Chair / Stool / Standing
  → `stoolMode`, via `applyStoolToChair`), same click + marquee model.
- **Colour** — paints `chair.color`; reveals the `#color-picker` swatch.
- **Label** — reveals `#label-panel`. Clicking a chair floats
  `#chair-label-input` on it (`openChairLabelEditor`, positioned through the
  chartScale + view-zoom transforms via `chairScreenPos`); type, **Enter**
  commits + hops to the next chair (`advanceChairLabel`), Esc/blur closes. The
  panel also has the "paste a list" `<details open>` (`#label-list`, one
  textarea per row, rebuilt by `renderLabelList()` alongside `renderRowList()`
  and again whenever the Label tool is (re)entered). The list shows **only
  enabled chairs** — hidden seats and preset spacers are skipped, so a row with
  a hidden middle chair reads as two consecutive labels (no blank line to keep
  aligned). The `input` handler walks an independent line cursor over the
  enabled chairs, and Tab/Shift-Tab step through the rendered textareas directly
  so they skip any all-hidden rows that were omitted.
- **Instruments** — reveals `#instrument-panel` with the canonical picker
  (`#instrument-picker-list`, built once at init) + tally button. Clicking a
  picker button arms `selectedLabel`; subsequent chair clicks stamp it. Buttons
  show the full instrument name but stamp the **abbreviated** form
  (`INSTRUMENT_ABBREV`, e.g. Flute → `Fl`, numbered → `Fl 1`) so it fits the
  chair box and matches the preset charts. Where a preset uses a short form
  the abbreviation matches it verbatim; the rest use standard score
  abbreviations (every instrument has one except names already short enough —
  Tuba, Bass, Alto, Solo…). **The stamped form must match what the orchestra
  generator writes** (`STR_NAMES`/`WW_NAMES`/`BR_NAMES` in presets.ts) or a
  chart ends up with two spellings of one part: Violin stamped `Vn` while the
  generator wrote `Vln 1` meant the generated violins fell through to "Other"
  in the tally. The tally's matcher list includes the full name, the current
  abbreviation, and any entry in `LEGACY_ABBREV` (spellings older versions
  stamped), so charts saved before such a fix still classify correctly.

A one-line `#edit-chairs-hint` (`TOOL_HINTS[tool]`, or `NEUTRAL_HINT` in
select mode) explains the active tool.
The seat-number / restart-per-row / row-label *display* toggles live in a
separate slim **Numbers & labels** panel (they're chart-display options, not
chair-click actions).

### Instrument tally overlay

A 📊 button at the top of the Allocate Instruments panel opens a
floating overlay (`#tally-overlay`, top-right of the window) that
lists every distinct enabled chair label in the chart, grouped into
the same INSTRUMENT_GROUPS sections, with a live count per label.
Sections with no matching labels are hidden; labels that don't match
any canonical instrument (e.g. preset abbreviations like "Tpt 1")
fall through to an "Other" bucket at the bottom.

* Lives in the DOM, not the canvas — never appears on PNG exports.
* `renderTally()` is called from every `renderChart()` but bails out
  early when the overlay is hidden, so there's zero cost while closed.
* Header bar has minimise (collapse to header) and close (hide
  entirely). Clicking the picker's 📊 button again toggles the
  overlay back on.
* Labels are classified by longest-prefix match — "Bass Clarinet 1"
  matches Bass Clarinet, not Bass.

## Music stands

- `Chair.hasStand` = solo stand in front of this chair (× drawn between chair and conductor).
- `Chair.standAfter` = shared stand in the gap between this chair and the next.
- The Stand tool applies the armed `standMode` (Solo / In desks / Remove) — `applyStandToChair` mutates one chair (In desks shares a stand with the next enabled neighbour and dissolves any desk that paired *into* this chair). The sub-panel buttons just set the mode; "apply to all" is now "marquee the whole chart".
- **Clicking the right-hand chair of a desk splits it.** If the chair to the left has `standAfter` (i.e. you clicked the second player of a desk), the desk is dissolved and *both* players get their own solo stand back — instead of stacking a second stand in front of the right chair on top of the shared one.
- **A desk needs two present players.** A `standAfter` desk is only active when *both* the chair and its next neighbour are `enabled` — the tool refuses to form one into a hidden/absent seat (`canPairNext`), and the renderer (arc + straight positioning, stand drawing) and the summary count all skip a desk whose neighbour is hidden, so you never get a stand drawn toward a ghost chair. Hiding one half of an existing desk dissolves it cleanly; re-showing the seat brings it back.
- Stand × is drawn by `drawStandX`. Rotated by the chair→conductor angle so the diagonals stay diagonal (not aligned with the radial — that would look like `+`).
- Default `makeChair()` returns `hasStand: true`.
- **Seat type is three-way.** The Stool tool applies the armed `stoolMode` (Chair / Stool / Standing) via `applyStoolToChair`. `isStool` = round double-bass stool; `noSeat` = a **standing player** (no chair/stool glyph at all, just the stand + label, and it's not given a seat number / doesn't consume one). Big-band trumpets standing in a row are the motivating case. The row summary breaks the totals into chairs · stools · standing · stands; fixed instruments count too (`countSeating` in seating-totals.ts): the standalone chair / stool / music stand items, a timpanist's stool (`stool`) and any attached music stand (`hasStand`). They're in no row's line, so `hasExtras` forces the Total line even on a single-row chart.

### Marquee bulk-apply (Edit tab)

**Moving chairs between rows** (`moveChairsToRow`): the Edit tab's "Chairs" number box can only append blanks or truncate from the end, so relocating a *labelled* chair needed its own primitive — without it a section's wedge shape is frozen by however the chairs were first distributed, which is exactly what made "Tidy string sections" look broken (it only groups chairs *within* the row they already sit in; it never moves them). Chairs keep label/colour/stand/seat type and are appended to the destination, where the wedge layout re-clusters them by `group`. A desk survives when both its chairs move together (they stay adjacent, so `standAfter` still points at its partner); when only one half moves the pair dissolves and both players keep a stand. Offered as a `segment` in the chair context menu — plus **Move desk to row** when the chair is half of a desk — and in the bulk menu below.

**Right-clicking a fixed instrument** opens its own menu (edit label, size presets, music stand toggle, delete) and selects it so the inspector follows. Instruments are checked *first* in `openCanvasContextMenu` since they draw on top of everything. The size presets live here as well as in the inspector because at the bottom of the inspector they're easy to miss entirely.

**Deleting chairs** (`deleteChairs`): "Delete chair" / "Delete N chairs" in the two context menus, and **Delete/Backspace** while chairs are selected. Distinct from Hide — Hide keeps the seat's place so the row doesn't shift, delete removes it and the row closes up. Shares `detachLeavingDesks` with the move path, so a survivor whose desk partner is deleted inherits its own stand instead of being left on a shared stand pointing at nothing.

Every "Move to row" list ends with **+ New** (`appendEmptyRow`), which adds an empty row at the back and moves the selection into it — splitting a crowded row, or starting the next row back from chairs already labelled. It bumps `config.straightRows` when non-zero, because that count is measured from the BACK: appending without it would silently flip the front-most straight row into an arc row. New rows are named by `nextRowLabel()`, which continues A, B, C… while the chart is lettered (as every preset is) and otherwise falls back to the numeric position; "Add row" and the row-count input use it too.

Where a moved block lands: with no explicit slot, `sectionInsertIndex` drops it **after the last chair of the same section** in the destination (matched on `group` or the exact label — deliberately *not* `normalizeSectionLabel`, which strips the part number and would conflate "Vln 1" with "Vln 2"), falling back to appending. Passing an explicit `insertIndex` overrides that, and also makes a **same-row** move meaningful (a reorder); the index is shifted left by however many removed chairs sat before it.

**Bulk chair menu** (`openBulkChairMenu`): marquee-dragging with **no tool armed** opens the single-chair menu's actions for the whole box in one undo step (visibility / seat / stand / colour / labels / move to row). Segment options highlight as `active` only when every selected chair agrees, so a mixed selection honestly shows none. This is the noun-first counterpart to arming a tool and dragging — previously a select-mode drag did nothing at all.

Selecting a chair (a plain click in select mode, a right-click, or a long-press) sets the selection to that one chair as well as opening its menu, so the drop slots appear for a single chair exactly as they do for a marquee — the distinction was arbitrary from the user's side.

**Drop slots** (`selectedChairs` in main.ts; `showDropPoints` / `drawDropPoints` / `dropPointHitTest` in the renderer): the marquee selection *persists* after the bulk menu closes, and while it does, every gap in every row is drawn as an orange dot; clicking one drops the selection at that exact index. Slot positions are derived from the frame's chair `hitTargets` — midpoints between neighbours, extrapolated half a seat past each end (or, for a one-chair row, along the tangent perpendicular to its radius) — so arc and straight rows work without duplicating either row renderer's geometry. Gaps buried inside a contiguous selected run are skipped, since dropping there is a no-op. Selected chairs get a matching orange ring. Cleared by Escape, a click on empty canvas, a completed drop, or a tab change.

**Escape ordering gotcha:** `context-menu.ts` closes itself from a **capture-phase** `keydown` listener, so by the time main.ts's bubble-phase handler runs the menu is already gone and `contextMenuOpen()` reads false. `escapeClosedMenu` — set by a capture listener registered in `bindEvents` *before* any menu can exist, so it runs first — is how the handler still knows that keypress was spent closing the menu. Without it, one Escape would both close the menu and silently drop the selection behind it.

A **mouse/pen** drag over the canvas in the **Edit tab at 100% view-zoom** is a rubber-band selection (`marqueeState`; a screen-space `#marquee-box` overlay; gated to 100% so the untransformed canvas maps 1:1 — when zoomed in, a drag still pans). **Touch never marquees** (`e.pointerType !== 'touch'` in `pointerdown`) — a finger needs to pan, and a box-select needs precision. On release `renderer.chairsInRect()` returns the boxed chairs and `applyBulkTool()` applies the active tool to the **enabled** ones in **one undo step** (Hide hides them; the trailing click is swallowed via `suppressClickAfterPan`). Set-semantics, not the per-click cycle: Colour→`activeColor`; Stand/Stool→the armed mode (`applyStandModeToTargets` pairs *consecutive adjacent* selected chairs for In-desks); Label/Instruments→the armed `selectedLabel` (or a one-shot bulk `#chair-label-input` via `bulkLabelTargets` + `openBulkLabelEditor`, mirroring the `editingConductor` branch in `commitChairLabel`). Labelling **fills only blank chairs** unless the floating **`#drag-overwrite`** toggle button is on (boolean `overwriteLabels`; an accent-filled pill under the zoom row, shown only for Label/Instruments — `syncDragControls`). That only applies to the Label tool: the bulk menu's **Edit labels…** always replaces labels, since the toggle isn't visible there (`openBulkLabelEditor`'s `overwrite`). Either way, leaving the box blank changes nothing. All marquee UI — the toggle and the "drag a box" hint (`.marquee-hint`) — is hidden where there's no fine pointer: `hasFinePointer` (`matchMedia('(any-pointer: fine)')`) drives `syncDragControls` and the `body.marquee-capable` class. So phones/bare tablets see none of it; a tablet with a mouse gets the lot.
- The Colour tool reveals the swatch (`#color-picker-label`) plus a **Reset all colours** bulk button (`#color-bulk` → `DEFAULT_CHAIR_COLOR`); it doesn't auto-open the native picker — the user clicks the swatch when they want to change the colour.

## Orchestra preset (notation → rows)

`parseOrchestraNotation(string)` accepts Boosey & Hawkes shorthand:

```
Ww − Br [− Perc] − Str
2.2.2.2 - 4.2.3.1 - 1.2 - 12.10.8.8.6
3(III=Bass Clarinet).2.2.2 - 4.3.3.1 - 1.2 - 14.12.10.8.6
```

Each block is dot-separated counts. Doublings in parens (`N(Roman=Label)`) get appended to the chair label. Canonical section labels are the readable abbreviations `Fl Ob Cl Bsn` / `Hn Tpt Tbn Tuba` / `Vln 1 Vln 2 Va Vc Cb` (`WW_NAMES` etc.; `describeComposition`'s `longNames` map is keyed on these, so keep the two in step).

`buildOrchestraRows(composition)` returns `{ rows, straightRows }`:

- **Strings** sit in semicircle rows (V1 | V2 | Va | Vc→Cb columns, separated by placeholder gaps).
  - Rows 0–3: one desk per active section (a tight principal-led front).
  - Rows 4+: two desks per section (sections spread back faster).
  - The rightmost column is shared between Vc and Cb — cellos fill the front of that column, basses take over behind them, putting them naturally behind the cellos. Bass desks are flagged `isStool` (double basses are played standing/perched) via `oneDesk(slot, idx, asStool)`; this applies to every orchestra-notation chart, including the custom-orchestra modal.
  - Exhausted sections get disabled placeholder desks so the column structure stays consistent.
- **Winds, brass, percussion** are straight rows at the back. The wind row splits into Fl/Ob front + Cl/Bn back when totals > 6.
- **Wind/brass numbering** (`numberSections`, applied via the `numbered` flag on `pushSectionRow`): each section of ≥2 players is numbered so the **1st sits innermost** (toward the row centre / conductor) and higher numbers fan to the edges — e.g. `Fl 3 Fl 2 Fl 1 | Ob 1 Ob 2 Ob 3`, `Hn 4 Hn 3 Hn 2 Hn 1 | Tp 3 Tp 2 Tp 1 | …`. Soloists (a lone Tuba) and doubled chairs (different labels) are left unnumbered. Strings are never numbered (they're desks).
- Returned `straightRows` count tells `applyPreset` how many trailing rows to render as straight lines instead of arcs.

The **Symphony Orchestra** preset drops the percussion block from its notation (so it isn't a row of chairs) and instead places a real **timpani glyph** at the right-hand end of the back (brass) row as a fixed `instrument` — `buildPreset` reads `preset.instruments` regardless of how the rows were specified, so a notation preset can still carry fixed instruments.

## Presets architecture

Three ways a `Preset` can specify its rows, in priority order:

1. **`notation`** — Boosey & Hawkes shorthand. Used by Chamber Orchestra, Full Symphony.
2. **`customRows`** — explicit per-chair specification (label, colour, stand flags, optional `enabled: false` for placeholders). Used by Big Band, Concert Band.
3. **`sections`** — `[{ name, count, color, standMode }]`, auto-packed into rows of 12 chairs. Used by String Quartet, Jazz Combo.

`buildPreset(preset)` in `presets.ts` does the dispatch and turns a `Preset`
into concrete `{ ok: true, rows, straightRows, instruments }` (or
`{ ok: false, error }` if orchestra notation is malformed). It's a pure
function — no `config` mutation, no DOM. `applyPreset(preset)` in `main.ts`
is then a thin wrapper that calls `buildPreset`, pushes the result into
`config`, re-renders, and shows a transient toast ("X applied — press Cmd+Z
to undo") via `showToast()` — a lazily-created `#canvas-toast` div near the
bottom of the canvas, non-blocking, auto-hides after ~3s. Reuse `showToast`
for any other silent-but-big action that deserves an undo reminder.

## Fixed instruments

- Stored as polar coords `{ angle, distance }` from the conductor + `rotation` in radians.
- Types: drumkit, piano, guitar-amp, bass-amp, timpani (2–6 drums via `count`), mallet, harp, microphone, gong, cymbal, snare, bass-drum, trap-table, bongos, congas (1–4 drums via `count`), chair, stand, stool, square, rectangle (generic placeholders).
- **Adding an instrument type touches six places** (TS catches four of them — `INSTRUMENT_LABEL` is an exhaustive `Record` and `instrumentLabel` is a returning switch): the `InstrumentType` union (types.ts), a `draw*` glyph (instrument-glyphs.ts), the `drawGlyph` switch + `instrumentLabel` default + `keepUpright` if the glyph is orientation-neutral (renderer.ts), `INSERT_DEFAULTS` (state.ts), `INSTRUMENT_LABEL` (main.ts), and a `data-add-instrument` button (index.html). Nothing in the serializer: the type is just a string in the JSON, so save/load/share/undo all ride along.
- **Microphone** is a slim vocal-mic silhouette (handle + slight grille bulge, not a ball mic). Carries two extra booleans: `micStand` (default true — drawn on a pole + base; false = handheld) and `wireless` (default false = wired, drawn with a trailing cable; true = radio-wave arcs above the head, no cable). Both are toggled from the instrument inspector and only shown for the microphone type, mirroring how the timpani drum-count field is gated.
- **Bongos** (solid, joined by a block; open white heads looked like glasses) and **congas** (separate, open white heads with tuning lugs) both put the smallest drum on the player's left. Bongos are always a pair; congas are a set of 1–4 (`CONGA_SETS`), curving around the player from three up, with a single one labelled "Conga". So they're not in `keepUpright`: they turn round on a flipped chart.
- **Single chairs and stools** (`isSeat`) are fixed instruments that are labelled and coloured like chairs in rows. Both draw labels with `drawSeatLabel` (same font, shrink-to-fit and `%` line breaks; it also scales with the instrument's size), so change it there to keep them matching. They have no default label. `color` is unset for the default, so always go through `seatColor` / `setSeatColor`; `singleSeats()` finds them. The Label and Colour tools (click or box), the single and box-select menus, Reset all colours, Clear all labels and the tally all include them. Anything that depends on a place in a row doesn't: numbers, Hide, desks, Move to row, the pasted label list, and the Chair Type tool.
- **Drum counts** (timpani 2–6, congas 1–4): `drumCountRange(type)` in instrument-glyphs.ts is the only place the limits and defaults live, and everything reads an instrument's count through `drumCount(inst)`, which rounds and clamps it. To give another instrument a count, add it to `drumCountRange` and use `drumCount` in its glyph; the inspector and `makeInstrument` follow.
- **Gong** is a square stand frame holding a flattened disc (white rim ring + central boss). Drawn wide-and-short on purpose so it stays compact vertically in the top-down chart.
- **Grand piano** is a long top-down silhouette traced from a reference outline (straight left spine, rounded lid, a straight upper-right edge that eases through a 40px fillet into the bentside bulge, a short outer edge, and a white+black keyboard along the bottom). It's drawn in a 314×405 design space then scaled/centred into the glyph via `ctx.scale`/`translate`. Canonical orientation is keyboard-at-bottom; the Big Band preset + `INSERT_DEFAULTS` rotate it ~`π/2` so the keys face the band. Its bbox centre lands low on the rotated body, so it returns a `labelOffset` to lift the "Piano" label off the bulge edge (see below).
- Each glyph is a pure `draw*` function in `instrument-glyphs.ts` returning `{ hw, hh, labelInside }` (plus an optional `labelOffset` — a screen-px nudge for a `labelInside` label, used by the off-centre grand piano so its label clears the edges) for the bounding box. Labels that aren't inside go below the glyph, or **above it when the attached music stand would touch the text** (`standHitsLabel`) — usual for anything behind the band, since the stand sits on the conductor's side.
- **Smart insert position**: `makeInstrument` (state.ts) places new instruments
  where ensembles actually put them via the `INSERT_DEFAULTS` table — a
  per-type `{ angle, pad }` where `pad` is px beyond the back row
  (`renderer.backRowRadius(config)`, passed in by main.ts), so the defaults
  scale with the chart. Tuned from the Concert Band / Big Band presets:
  timpani back-right, mallets back-left, kit/gong/aux back-centre, piano +
  amps + harp on the left flank. Small props (mic, stand, chair, stool) keep
  the old "in front of the conductor" fallback. Positions are stored polar in
  the unflipped frame, and the renderer's flip mirroring puts them on the right
  side when flipped — so `makeInstrument` deliberately doesn't take `flipped`
  (adjusting for it there flipped small props twice, into the players).
- **Palette drag**: pressing an `[data-add-instrument]` button and dragging
  (mouse/pen only — touch keeps tap-to-add so the sidebar can scroll) shows a
  `.palette-ghost` chip until the pointer enters `#canvas-area`, then creates
  the instrument under the pointer (`setInstrumentCentre`) and hands it to an
  ordinary `dragState` (`moved: true`, history already pushed), so the rest is
  a normal instrument drag with auto-fit frozen. Releasing off the canvas rolls
  it back (`history.discardLast()` + `setConfig(preDragConfig)`); Escape goes
  through `cancelActiveDrag`, which also clears `paletteDrag`. The button's
  trailing click is swallowed (`suppressPaletteClick`); a plain click still
  adds at the `INSERT_DEFAULTS` spot.
- **Snapping**: every instrument translation drag (palette drops included)
  runs its new centre through `snapPoint` (snap.ts) with targets from
  `instrumentSnapTargets()` in main.ts — each other instrument's centre x/y
  lines and its mirror across the stage centre line, the centre line itself,
  every row (arc rows → arcs, straight rows → horizontal lines at
  `oy + yDir·r`), and a virtual next row one `rowSpacing` behind the back row.
  Lines snap independently; one caught line can pair with an arc (their
  intersection); otherwise the point is pulled radially onto an arc. The
  threshold is `SNAP_PX` screen px ÷ `chartUnitsToScreen()` (viewScale ×
  viewZoom × chartScale). Guides go to `renderer.snapGuides` (drawn pink,
  dashed, in chart space by `drawSnapGuides`) and are cleared by `drawCanvas`
  whenever no `dragState` is live. Cmd/Ctrl held = no snap.
- **Multi-select**: `selectedInstrumentIds` (main.ts) is the selection;
  `selectedInstrumentId` is set only when exactly one is selected, and that's
  all the inspector and the rotate / ✕ handles act on (the renderer draws
  handles only when `selectedInstrumentIds.size === 1`). Always go through
  `setSelectedInstruments(ids)` / `setSelectedInstrument(id)`. Shift-click
  toggles membership; the Edit-tab marquee (no tool armed) also selects
  instruments whose centre is in the box (`renderer.instrumentsInRect`).
  Grabbing a selected instrument drags the whole group: `DragState.group`
  holds every member's start centre, the grabbed one is snapped (against
  targets excluding the group) and the rest follow by the same displacement.
  Alt-drag copies the whole group (`duplicatedFrom` = originals' ids). Delete
  and arrow-key nudges act on the whole selection.
- Drag/rotate handled by `DragState` / `RotateState` in main.ts. Selected instrument shows a green MS-Office-style rotate handle.
- **Size** (`FixedInstrument.size`, chosen from per-type presets in the inspector): physical size genuinely varies for one symbol — a glockenspiel and a marimba are both "mallets". Fixed presets rather than free resizing, so two of the same instrument on a chart stay identical. The options per type come from `sizeOptionsFor()` in instrument-glyphs.ts (S/M/L/XL by default), and `renderInspector` rebuilds the buttons on each selection.
  - **Two glyphs size themselves** (`glyphHandlesOwnSize`), because a uniform scale is the wrong model for them. **Mallets** grow in *length only* — the frame lengthens, its depth stays put, and the key separators multiply so key width is constant (more octaves, not more bulk); redrawing at the new dimensions rather than stretching the canvas also keeps stroke weights even. **The traps table** uses explicit dimensions per size: S is a *square* stool-top rather than a shrunken oblong, L is longer at the same depth, and there's no XL. These return final dimensions, so the renderer must not scale them again — hence the `glyphHandlesOwnSize` guard in both `renderInstruments` and `glyphDims`.
  - Everything else is scaled uniformly: `renderInstruments` scales the glyph draw then unwinds the transform (keeping the selection box's stroke weight constant) and scales the reported `hw`/`hh`/`radius`/`labelOffset` by hand. `instrumentScale()` clamps to [0.5, 2.5] so a hand-edited or shared chart can't crush the auto-fit.
  - `glyphDims` applies the size too, so title clearance and `contentExtents` account for a resized glyph for free — the latter's flat 46px instrument pad is now `max(46, hw, hh)`, since an XL marimba is ~170px long. Size 1 deletes the field rather than storing it, keeping default charts clean in saves and share links.
- **Alt/Option-drag duplicates** an instrument: pointerdown snapshots the config *before* copying, pushes the copy, and drags it — so the drag's single history entry rolls back both the copy and its move. `DragState.duplicatedFrom` holds the original's id; if the pointer never crosses the drag threshold the copy would sit invisibly on top of the original, so pointerup deletes it and reselects the original.
- **Shift while rotating snaps to `ROTATE_SNAP`** (15°, giving the useful 45°/90° stops) — squaring a piano or drum kit to the stage by eye never quite lands.
- Keyboard on the selected instrument: **Delete/Backspace** removes it; **arrow keys nudge it** 2px (Shift = 10px). The nudge converts the screen-space delta into the stored polar frame (mirror-scaled when flipped) and pushes history once per burst (`lastArrowNudge`: same instrument, <1s apart = one undo step), mirroring the one-push-per-drag rule.
- **Instrument labels** (`FixedInstrument.label`, blank/undefined = the type's default) can be edited in the inspector or on the canvas via `openInstrumentLabelEditor`, which reuses `#chair-label-input` (`editingInstrumentId`, mutually exclusive with `editingChair` / `editingConductor`; the default name is just the placeholder). Ways in: **double-click** in any editable tab (except with the Stand tool armed outside Layout), **Edit label…** in the right-click menu, or a click with the **Label** tool (which stamps the picker's armed label instead, if there is one). Because a click also follows every drag, the click/dblclick handlers use `pressedInstrumentId` (set on each pointerup; null if the press became a drag, an Alt-copy or a Shift-click), not a hit test. Canvas `pointerdown` blurs an open label editor *before* anything snapshots the config, so a label edit and the drag straight after it are separate undo steps.
- A fixed instrument can carry its own music stand (`hasStand`). With the **Stand** chair-tool active (Edit/Setup, not Layout), pressing an instrument always arms a drag (`DragState.toggleStandOnClick`); a press that never crosses `DRAG_THRESHOLD` toggles the stand on `pointerup`, while an actual drag just repositions it. So instruments stay draggable in stand mode instead of every press toggling the stand.

## Persistence

### Chart files (Save / Save as / New)

Saving to My charts is **explicit**; the autosave is only a safety net. (With
save-on-every-edit, starting a new chart by editing an old one would overwrite
the old one before you'd made a copy.) The state, all in `main.ts`:

- `currentChartId` — the library entry being edited, or null if never saved.
- `currentChartName` — its **name** (`SavedChart.title`), which is separate from
  the printed **title** (`config.title`). It starts as the title; after that
  only renaming changes it. Saving never does.
- `baseline` — `fingerprint()` of the chart when last saved, opened or created.
  `isDirty()` compares against it, so undoing back to the saved state counts as
  saved. Fingerprints ignore ids, key order and undefined fields. **Any sidebar
  field needs a default in `makeDefaultConfig`**: `readInputs()` writes every
  field on any change, so one without a default makes untouched charts look
  edited.
- `savedTitle` — the title at that point. If it has changed, `saveCurrentChart`
  asks whether this is a new chart or an update, once per title change.

Rules to keep:

- **Anything that replaces the chart on screen** calls `okToLeaveChart()` (Save /
  Don't save / Cancel, only if dirty), then `openDocument()`. That clears the
  undo history — otherwise undo pulls the old chart's contents into the new one,
  and Save overwrites it with them. Load from the library *after* asking, since
  the answer may save to it. `setConfig` alone is for changes within a chart.
- **User actions on chart files** go through `runFileAction()`: one at a time,
  with storage errors reported.
- **Presets and custom orchestras** (`applyPreset`) ask *Start a new chart* or
  *Replace this seating* when the chart is saved. Replacing keeps its title
  unless one was typed. An untouched preset doesn't count as unsaved work.
- **`updateChart` keeps the version it replaces** as `previous`, and
  `restorePrevious` swaps the two, so a restore can be reversed. An unchanged
  chart isn't rewritten, which would push the real previous version out. If
  there isn't room for both, the new version is saved without `previous`.
- **Library writes resolve when the transaction completes**, not when the
  request succeeds: running out of storage can abort the commit afterwards.
- **Share links** open as new, unsaved charts. The hash stays in the URL while
  the chart is untouched (`showingShareLink`) and goes at the first edit or save
  (`releaseShareLink`), so a refresh can't replace that work with the link's
  version. A link that would replace unsaved work asks first, including one
  pasted into an open tab (`hashchange`).
- **Two tabs can open the same saved chart.** Their recovery copies are
  separate, but both save to the same entry and the last save wins (the one it
  replaced becomes `previous`). Nothing warns about it.

### Recovery copies, one per tab (`recovery.ts`)

Each tab has an id in sessionStorage, a copy in localStorage
(`stageplan_working_chart:<id>`), and holds the Web Lock `stageplan_tab:<id>`
for as long as it's open. The lock is needed because duplicating a tab also
copies its sessionStorage, and because the browser frees a lock even if the tab
crashes. A copy whose lock nobody holds is an **orphan**.

`Recovery.claim()` runs first at startup:

| Tab | Gets |
|---|---|
| Has an id, and its lock is free (a refresh) | its own copy (`own`) |
| Has an id, but the lock is taken (a duplicate) | a new id, starting from that copy (`duplicate`) |
| No id, no other tabs open (reopening the app) | the most recently used orphan (`resumed`) |
| No id, other tabs open (an extra tab) | a blank chart (`new`) |
| The old shared copy exists (upgrading) | that copy, moved to its own (`resumed`) |
| No Web Locks (older browsers) | the one shared copy, as before (`shared`) |

- "Most recently used" goes by `usedAt` (`lastUsed`, set by `scheduleAutosave`),
  not when the copy was written: quitting the browser writes every tab's.
- Orphans with unsaved work are listed at the top of My charts, to open or
  discard, with a dot on its button (`renderRecovered`). **They're never deleted
  automatically.** Orphans without any go after 7 days, or sooner if an autosave
  runs out of room. Not straight away, because a browser can unload a background
  tab to save memory and bring it back later.
- **Never read-then-write another tab's copy without its lock.** Use
  `recovery.take()`, which also covers its tab coming back at that moment.
- If Back/Forward brings a page back from memory (`pageshow` with `persisted`),
  its lock may have gone to another tab. It reloads, with `copyFrozen` set so
  nothing writes to the copy first.

### Formats and autosave

- **Backup file** (`saveToJson`; "Download backup file" in Export, "Open backup file" in My charts): full `ChartConfig` including `backgroundImage` as a data URL. Survives anything.
- **Share link**: `encodeToHash` (async) strips `backgroundImage` (URLs can't carry MB-scale data) **and all row/chair/instrument ids** (runtime identity only — incompressible UUID noise), deflates the JSON with the native `CompressionStream('deflate-raw')`, and base64**url**s the bytes under a `#2.` prefix (a symphony chart is ~900 chars vs ~24k under the old scheme). `decodeFromHash` (async) dispatches on the prefix — legacy v1 links (`btoa(encodeURIComponent(json))`, no prefix; '.' can't appear in btoa output) still decode — and regenerates fresh ids via `restoreIds`. Browsers without `CompressionStream` (pre-2023) fall back to *encoding* v1, which decodes everywhere. Returns `{ hash, strippedBackground }`; when stripped, the share-URL display appends a one-line warning telling the user to download a backup file for full fidelity. The round-trip, legacy fallback, id regeneration and size bound are locked by `tests/serializer.test.ts`.
- **PNG export / Print**: rendered to **A4-landscape proportions** (`EXPORT_W`×`EXPORT_H`, 2100×1485 ≈ √2), not the screen-shaped on-screen canvas, so the chart auto-fills the page. PNG renders to a throwaway off-screen canvas; print re-renders the live canvas at that size in a `beforeprint` handler (and restores it in `afterprint`). Both suppress the instrument selection box **and pass `showGhosts: false`** so hidden/disabled seats leave no mark at all (the dashed ghost outline is an editing affordance only). The on-screen render passes `showGhosts: activeTab !== 'export'`, so the Export-tab preview is a faithful WYSIWYG of the output, while Setup/Edit/Layout keep ghosts visible and clickable. The print `@media` CSS then `object-fit: contain`s the now-A4 canvas onto the A4 page with no letterboxing.
- **Working-chart autosave** (this tab's recovery copy, see above): mirrors the chart on screen plus its file state (`WorkingChart`) on a 500ms debounce after every render (`scheduleAutosave`), and restores it on the next launch. That's also when the file bar's status updates; the guards call `isDirty()` directly, so they're never out of date. `persistWorkingChart()` returns `'full' | 'partial' | 'failed'` — `partial` means the quota forced it to drop `backgroundImage` (`backgroundDropped`). After startup, `syncWithLibrary()` checks the restored chart against its library copy: it picks up a rename or deletion from another tab, resets `baseline`, and puts a dropped photo back (the next Save would otherwise wipe it from the saved chart). It doesn't hold up startup.
- **Flushing**: the autosave is also written when the tab is hidden (phones often close background tabs without a `beforeunload`) and on `pagehide`.
- **Unload guard**: `beforeunload` flushes the autosave, then warns only if unsaved work would really be lost — never when the autosave kept everything, or when the chart has no unsaved changes and is in My charts.
- **URL hash on load**: decoded by `decodeFromHash`, passed through `migrateConfig` (which merges in any newer default fields the saved config is missing).
- **Malformed input is rejected, not absorbed.** `serializer.migrate()` throws unless the data is an object with a `rows` array, so a stray JSON file or a corrupt share link fails cleanly (the file loader and `openSharedChart` each show a message, and the chart on screen stays) instead of `migrateConfig` spreading garbage over the defaults.

## About / intro modal

The ⓘ button opens `#about-modal` — branding/support links **plus a short
how-it-works guide** (`.about-guide`: a tab-by-tab overview and a "worth
knowing" list, aimed at non-technical first-time users). `maybeShowIntro()`
(called at the end of `init`) pops it **automatically on the first visit only**,
gated by a `localStorage` flag (`stageplan_intro_seen`); thereafter it's
ⓘ-only. Skipped when the URL has a hash (a shared-chart link — that visitor
wants the chart, not a tour) and wrapped in try/catch for storage-blocked
browsers. The guide is hand-written HTML in `index.html`; keep it in step with
the actual tab/feature layout.

## Coordinate conventions

- Canvas y is downward (HTML5 standard).
- "Front of stage" = bottom of canvas = +y direction. Conductor sits there by default.
- "Flipped" layout puts the conductor at the top instead.
- `yDir = -1` (default) means chairs are above the conductor (smaller y). `yDir = 1` (flipped) means below.
- Polar angle convention: 0 = right, π/2 = down, π = left, -π/2 = up.

## Common gotchas

- **Canvas editing uses POINTER events** (`pointerdown/move/up` on canvas+window) so touch/pen work, not mouse events. Non-primary pointers are dropped (`if (!e.isPrimary) return`) and the canvas has `touch-action: none`. The hover-cursor listener is the one exception — still `mousemove`, since hover is mouse-only. `click`/`dblclick` stay as-is (they fire for taps too). Dispatching a synthetic `MouseEvent('mousedown')` will NOT trigger the handlers — use `PointerEvent`.
- **`ChartConfig.straightRows`** counts straight rows from the *back*, not the front.
- **Renderer caches `backgroundImage`** by src — if you swap the image data URL but keep the same string, it won't re-decode.
- **Hit targets are stored on the Renderer instance** and reset every render. Don't call hitTest before the first render.
- **`applyPreset` handles undo history itself** (a push when replacing, a cleared history for a new chart). Don't push in callers; pass extra instruments as `addExtras` so they're in the same undo step. The **Clear this chart's seating** button (`#clear-preset-btn`) is the inverse: it resets `rows`/`instruments`/`layout`/`straightRows`/`arcRange`/`rowSpacing`/`flipped` to `makeDefaultConfig()` values (plain rows, no colours/labels/instruments) while leaving title, notes, background and conductor placement alone.
- **The advanced modal inputs and `readInputs()` must stay in sync.** Adding a new advanced setting means: update `types.ts`, `state.ts` defaults, `index.html` markup, the DOM ref + `readInputs` + `updateAllInputs` blocks in `main.ts`, and the change-listener loop in `bindEvents`.
- **`tsconfig.json` sets `noEmit: true`.** Vite/esbuild does the actual transpile; the `tsc` in `npm run build` is a type-check only. Without `noEmit`, `tsc` dumps compiled `.js` next to every `.ts` in `src/`, and the dev server then serves those stale `.js` instead of transforming the live `.ts` — silently running old code. The `.js` files are gitignored (`src/*.js`); if you ever see them, delete them.
- **`config` is module-global in main.ts.** Any wholesale replacement goes through `setConfig(newConfig)` (undo, redo), or `openDocument()`, which calls it, when a *different* chart is opened (see *Chart files*). `setConfig` migrates, clears stale UI state, syncs the sidebar, and re-renders. In-place mutations (most user actions) just call `renderChart()` directly.

## Sidebar ↔ config bindings

Every sidebar/modal input is registered with a paired `bindText` /
`bindBool` / `bindNumber` helper at module top in `main.ts`. Each binding
takes a getter (config → value) and a setter (value → config), including
any clamping and unit conversion. `readInputs()` runs all setters in the
order they were registered; `updateAllInputs()` runs all getters. **Adding
a new sidebar field is one `bind*` call, not three separate edits.**

Special cases (button enabled state, conditional visibility, the row list
rebuild) live in `updateAllInputs` after the binding loop.

## Known cleanup opportunities (deferred)

These were identified in the May 2026 code-quality audit. Items struck
through have since been done.

- ~~`renderStraightRowInArc` and the row-loop inside `renderStraight` are
  ~90% duplicate~~ — done, consolidated into `renderStraightRow`.
- ~~`readInputs()` and `updateAllInputs()` repeat the same ~14 fields
  twice~~ — done, replaced with table-driven `bindText/bindBool/bindNumber`.
- ~~`renderer.ts` is 1200 lines in one class. The 6 instrument-glyph methods
  (~250 lines) have nothing to do with row layout — splitting into
  `src/instrument-glyphs.ts` would clean things up.~~ — done; renderer.ts
  down to ~940 lines, glyphs now in their own module.
- ~~`main.ts` is ~1000 lines and has no internal structure — could split
  into `dom.ts` (refs), `events.ts` (handlers), `row-ui.ts` (row list).~~
  — partially done; `dom.ts` extracted. `events.ts` and `row-ui.ts`
  splits deferred (the row UI is tightly coupled to the shared `config`
  / `history` state and would need a heavy props pass).
- ~~`applyPreset` is ~270 lines doing notation/customRows/sections dispatch
  + chair construction + instrument placement. The "build rows from
  preset" part probably belongs in `presets.ts`.~~ — done; the pure build
  is now `buildPreset` in `presets.ts`, `applyPreset` is a 17-line wrapper.
- ~~State management is implicit — a `setConfig(newConfig)` wrapper that
  calls `renderChart` automatically would make data flow more obvious.~~
  — done; all wholesale config replacements go through `setConfig`.
