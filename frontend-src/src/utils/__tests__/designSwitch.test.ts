/**
 * Switching designs saved the one being left even when the panel had only
 * looked at it, and that save replaced the stored copy — wiping what another
 * HA tab had added since. Port of homelable #659.
 */
import { describe, it, expect, beforeEach } from 'vitest'
import type { Node } from '@xyflow/react'
import { useCanvasStore } from '@/stores/canvasStore'
import { useRackStore } from '@/rack/store'
import type { NodeData } from '@/types'
import { outgoingDesignDirty } from '../designSwitch'

const node = (id: string): Node<NodeData> => ({
  id,
  type: 'server',
  position: { x: 0, y: 0 },
  data: { label: id, type: 'server', status: 'unknown', services: [] },
})

describe('outgoingDesignDirty', () => {
  beforeEach(() => {
    useCanvasStore.getState().loadCanvas([node('a')], [])
    useRackStore.getState().reset()
  })

  it('reports a freshly loaded canvas as clean, so a look-only switch skips the save', () => {
    expect(outgoingDesignDirty('network')).toBe(false)
    expect(outgoingDesignDirty('electrical')).toBe(false)
  })

  it('reports a canvas with a user edit as dirty, so the switch still saves it', () => {
    useCanvasStore.getState().addNode(node('b'))
    expect(outgoingDesignDirty('network')).toBe(true)
  })

  it('reports the canvas clean again once saved', () => {
    useCanvasStore.getState().addNode(node('b'))
    useCanvasStore.getState().markSaved()
    expect(outgoingDesignDirty('network')).toBe(false)
  })

  it('reads the rack store for a rack design, not the canvas store', () => {
    useCanvasStore.getState().addNode(node('b'))
    expect(outgoingDesignDirty('rack')).toBe(false)

    useCanvasStore.getState().markSaved()
    useRackStore.getState().addRack()
    expect(outgoingDesignDirty('rack')).toBe(true)
    expect(outgoingDesignDirty('network')).toBe(false)
  })
})
