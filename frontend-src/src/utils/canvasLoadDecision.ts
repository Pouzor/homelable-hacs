/**
 * Decides what the panel renders when a design's canvas loads.
 *
 * Three cases must stay distinct (homelable discussion #650: clearing a canvas
 * re-showed the demo):
 *  - `real`  → the canvas has saved nodes; render them.
 *  - `empty` → the canvas is initialized (ever saved, or its design was created
 *              or copied on purpose) but has no nodes; the user cleared it —
 *              keep it empty.
 *  - `demo`  → brand-new, never-initialized canvas; seed the demo so a first-time
 *              user sees an example.
 *
 * Load errors are handled by the caller, NOT here — a failed load must show an
 * error and never fall back to `demo` (that would hide the real failure).
 */
export type CanvasLoadMode = 'real' | 'empty' | 'demo'

export function decideCanvasLoad(hasNodes: boolean, initialized: boolean): CanvasLoadMode {
  if (hasNodes) return 'real'
  if (initialized) return 'empty'
  return 'demo'
}
