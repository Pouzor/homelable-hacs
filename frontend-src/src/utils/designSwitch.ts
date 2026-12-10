import { useCanvasStore } from '@/stores/canvasStore'
import { useRackStore } from '@/rack/store'
import type { DesignType } from '@/types'

/**
 * Whether the design being left on a switch holds unsaved edits.
 *
 * A save replaces the design's whole node/edge (or rack) set with this panel's
 * copy, so saving a design the panel only looked at would delete anything
 * another HA tab or the API added since it loaded. Only a dirty design is saved
 * on switch. Rack designs live in their own store, with their own flag.
 * Port of homelable #659.
 */
export function outgoingDesignDirty(designType: DesignType): boolean {
  return designType === 'rack'
    ? useRackStore.getState().hasUnsavedChanges
    : useCanvasStore.getState().hasUnsavedChanges
}
