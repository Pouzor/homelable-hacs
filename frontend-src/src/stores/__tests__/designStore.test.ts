import { beforeEach, describe, expect, it } from 'vitest'
import { useDesignStore } from '@/stores/designStore'
import { makeDesign } from '@/test/factories'

const order = () => useDesignStore.getState().designs.map((d) => d.id)

describe('designStore — reorderDesigns', () => {
  beforeEach(() => {
    useDesignStore.setState({ designs: [], activeDesignId: null, activeDesignType: null })
    useDesignStore.getState().setDesigns([
      makeDesign({ id: 'a' }),
      makeDesign({ id: 'b', design_type: 'electrical' }),
      makeDesign({ id: 'c' }),
    ])
  })

  it('puts the list in the given order and keeps the active design', () => {
    useDesignStore.getState().setActiveDesign('b')
    useDesignStore.getState().reorderDesigns(['c', 'a', 'b'])
    expect(order()).toEqual(['c', 'a', 'b'])
    expect(useDesignStore.getState().activeDesignId).toBe('b')
    expect(useDesignStore.getState().activeDesignType).toBe('electrical')
  })

  it('never drops a design the order omits, and ignores unknown ids', () => {
    useDesignStore.getState().reorderDesigns(['ghost', 'c'])
    expect(order()).toEqual(['c', 'a', 'b'])
  })
})
