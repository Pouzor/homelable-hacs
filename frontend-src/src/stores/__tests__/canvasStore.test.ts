import { describe, it, expect, beforeEach } from 'vitest'
import { useCanvasStore, serviceStatusKey } from '@/stores/canvasStore'
import type { Node, Edge, NodeChange } from '@xyflow/react'
import type { NodeData, EdgeData } from '@/types'

const makeNode = (id: string, overrides: Partial<NodeData> = {}): Node<NodeData> => ({
  id,
  type: 'server',
  position: { x: 0, y: 0 },
  data: { label: id, type: 'server', status: 'unknown', services: [], ...overrides },
})

const makeEdge = (id: string, source: string, target: string): Edge<EdgeData> => ({
  id,
  source,
  target,
  type: 'ethernet',
  data: { type: 'ethernet' },
})

describe('canvasStore', () => {
  beforeEach(() => {
    useCanvasStore.setState({
      nodes: [],
      edges: [],
      hasUnsavedChanges: false,
      selectedNodeId: null,
      selectedNodeIds: [],
      editingGroupRectId: null,
      editingTextId: null,
      past: [],
      future: [],
      clipboard: [],
    })
  })

  it('starts empty', () => {
    const { nodes, edges, hasUnsavedChanges } = useCanvasStore.getState()
    expect(nodes).toHaveLength(0)
    expect(edges).toHaveLength(0)
    expect(hasUnsavedChanges).toBe(false)
  })

  it('setEditingTextId sets and clears editing text id', () => {
    const { setEditingTextId } = useCanvasStore.getState()
    setEditingTextId('t1')
    expect(useCanvasStore.getState().editingTextId).toBe('t1')
    setEditingTextId(null)
    expect(useCanvasStore.getState().editingTextId).toBeNull()
  })

  it('addNode supports text type with text_content and style', () => {
    const { addNode } = useCanvasStore.getState()
    const textNode: Node<NodeData> = {
      id: 't1',
      type: 'text',
      position: { x: 50, y: 50 },
      data: {
        label: '',
        type: 'text',
        status: 'unknown',
        services: [],
        text_content: 'Hello world',
        custom_colors: {
          text_color: '#ffffff',
          text_size: 24,
          font: 'mono',
          border_style: 'dashed',
          border_width: 2,
          border: '#00d4ff',
          background: '#00000000',
        },
      },
      width: 200,
      height: 60,
    }
    addNode(textNode)
    const stored = useCanvasStore.getState().nodes.find((n) => n.id === 't1')
    expect(stored?.type).toBe('text')
    expect(stored?.data.text_content).toBe('Hello world')
    expect(stored?.data.custom_colors?.text_size).toBe(24)
    expect(stored?.data.custom_colors?.border_style).toBe('dashed')
  })

  it('updateNode updates text_content and custom_colors on a text node', () => {
    const { addNode, updateNode } = useCanvasStore.getState()
    addNode({ ...makeNode('t1', { type: 'text', text_content: 'old' }), type: 'text' })
    updateNode('t1', { text_content: 'new', custom_colors: { text_color: '#ff0000', text_size: 32 } })
    const stored = useCanvasStore.getState().nodes.find((n) => n.id === 't1')
    expect(stored?.data.text_content).toBe('new')
    expect(stored?.data.custom_colors?.text_color).toBe('#ff0000')
    expect(stored?.data.custom_colors?.text_size).toBe(32)
  })

  it('deleteNode removes a text node', () => {
    const { addNode, deleteNode } = useCanvasStore.getState()
    addNode({ ...makeNode('t1', { type: 'text' }), type: 'text' })
    deleteNode('t1')
    expect(useCanvasStore.getState().nodes).toHaveLength(0)
  })

  it('addNode adds a node and marks unsaved', () => {
    const { addNode } = useCanvasStore.getState()
    addNode(makeNode('n1'))
    const { nodes, hasUnsavedChanges } = useCanvasStore.getState()
    expect(nodes).toHaveLength(1)
    expect(nodes[0].id).toBe('n1')
    expect(hasUnsavedChanges).toBe(true)
  })

  it('addNode nests under parent only when parent is in container mode', () => {
    const parent = { ...makeNode('p1', { container_mode: false }), position: { x: 100, y: 100 } }
    const child = { ...makeNode('c1', { parent_id: 'p1' }), position: { x: 150, y: 180 } }
    useCanvasStore.getState().addNode(parent)
    useCanvasStore.getState().addNode(child)
    const childNode = useCanvasStore.getState().nodes.find((n) => n.id === 'c1')
    expect(childNode?.parentId).toBeUndefined()

    useCanvasStore.getState().updateNode('p1', { container_mode: true })
    useCanvasStore.getState().setProxmoxContainerMode('p1', true)
    const nested = useCanvasStore.getState().nodes.find((n) => n.id === 'c1')
    expect(nested?.parentId).toBe('p1')
    expect(nested?.extent).toBe('parent')
  })

  it('addNode strips parentId/extent when the parent is not a container', () => {
    // Regression: a stray extent:'parent' on a non-container parent traps the
    // node in the parent's tiny box with no way to drag it out (issue #205).
    const parent = { ...makeNode('p1', { container_mode: false }), position: { x: 100, y: 100 } }
    useCanvasStore.getState().addNode(parent)
    const trapped: Node<NodeData> = {
      ...makeNode('c1', { parent_id: 'p1' }),
      position: { x: 150, y: 180 },
      parentId: 'p1',
      extent: 'parent',
    }
    useCanvasStore.getState().addNode(trapped)
    const child = useCanvasStore.getState().nodes.find((n) => n.id === 'c1')
    expect(child?.parentId).toBeUndefined()
    expect(child?.extent).toBeUndefined()
  })

  it('docker_container nests under docker_host with container_mode on', () => {
    const host = { ...makeNode('dh1', { type: 'docker_host', container_mode: true }), position: { x: 100, y: 100 } }
    const container = { ...makeNode('dc1', { type: 'docker_container' }), position: { x: 160, y: 180 } }
    useCanvasStore.getState().addNode(host)
    useCanvasStore.getState().addNode(container)
    useCanvasStore.getState().updateNode('dc1', { parent_id: 'dh1' })
    const node = useCanvasStore.getState().nodes.find((n) => n.id === 'dc1')
    expect(node?.parentId).toBe('dh1')
    expect(node?.extent).toBe('parent')
  })

  it('updateNode updates data fields', () => {
    useCanvasStore.getState().addNode(makeNode('n1', { label: 'old' }))
    useCanvasStore.getState().updateNode('n1', { label: 'new', ip: '10.0.0.1' })
    const node = useCanvasStore.getState().nodes.find((n) => n.id === 'n1')
    expect(node?.data.label).toBe('new')
    expect(node?.data.ip).toBe('10.0.0.1')
  })

  it('updateNode setting parent_id on container-mode proxmox sets parentId and relative position', () => {
    const proxmox = { ...makeNode('px1', { type: 'proxmox', container_mode: true }), position: { x: 100, y: 100 } }
    const lxc = { ...makeNode('lxc1', { type: 'lxc' }), position: { x: 160, y: 180 } }
    useCanvasStore.getState().addNode(proxmox)
    useCanvasStore.getState().addNode(lxc)
    useCanvasStore.getState().updateNode('lxc1', { parent_id: 'px1' })
    const node = useCanvasStore.getState().nodes.find((n) => n.id === 'lxc1')
    expect(node?.parentId).toBe('px1')
    expect(node?.extent).toBe('parent')
    // Position should be relative to parent (160-100=60, 180-100=80)
    expect(node?.position.x).toBe(60)
    expect(node?.position.y).toBe(80)
  })

  it('updateNode setting parent_id on a group nests the node visually', () => {
    const group = { ...makeNode('g1', { type: 'group' }), position: { x: 100, y: 100 } }
    const child = { ...makeNode('s1', { type: 'server' }), position: { x: 160, y: 180 } }
    useCanvasStore.getState().addNode(group)
    useCanvasStore.getState().addNode(child)
    useCanvasStore.getState().updateNode('s1', { parent_id: 'g1' })
    const node = useCanvasStore.getState().nodes.find((n) => n.id === 's1')
    expect(node?.parentId).toBe('g1')
    expect(node?.extent).toBe('parent')
    expect(node?.position).toEqual({ x: 60, y: 80 })
  })

  it('updateNode re-sending an unchanged group parent_id keeps the node in place', () => {
    const group = { ...makeNode('g1', { type: 'group' }), position: { x: 100, y: 100 } }
    const child = {
      ...makeNode('s1', { type: 'server', parent_id: 'g1' }),
      parentId: 'g1',
      extent: 'parent' as const,
      position: { x: 20, y: 30 },
    }
    useCanvasStore.setState({ nodes: [group, child] })
    // What the node modal submits on an unrelated edit: label plus the parent it
    // already had. It must not detach or re-offset the node.
    useCanvasStore.getState().updateNode('s1', { label: 'renamed', parent_id: 'g1' })
    const node = useCanvasStore.getState().nodes.find((n) => n.id === 's1')
    expect(node?.data.parent_id).toBe('g1')
    expect(node?.parentId).toBe('g1')
    expect(node?.extent).toBe('parent')
    expect(node?.position).toEqual({ x: 20, y: 30 })
  })

  it('addNode keeps a node nested when its parent is a group', () => {
    const group = { ...makeNode('g1', { type: 'group' }), position: { x: 100, y: 100 } }
    useCanvasStore.setState({ nodes: [group] })
    useCanvasStore.getState().addNode({ ...makeNode('s1', { type: 'server', parent_id: 'g1' }), position: { x: 160, y: 180 } })
    const node = useCanvasStore.getState().nodes.find((n) => n.id === 's1')
    expect(node?.parentId).toBe('g1')
    expect(node?.extent).toBe('parent')
    expect(node?.position).toEqual({ x: 60, y: 80 })
  })

  it('updateNode setting parent_id on non-container proxmox does NOT set React Flow parentId', () => {
    const proxmox = { ...makeNode('px1', { type: 'proxmox', container_mode: false }), position: { x: 100, y: 100 } }
    const lxc = { ...makeNode('lxc1', { type: 'lxc' }), position: { x: 160, y: 180 } }
    useCanvasStore.getState().addNode(proxmox)
    useCanvasStore.getState().addNode(lxc)
    useCanvasStore.getState().updateNode('lxc1', { parent_id: 'px1' })
    const node = useCanvasStore.getState().nodes.find((n) => n.id === 'lxc1')
    expect(node?.parentId).toBeUndefined()
    expect(node?.extent).toBeUndefined()
  })

  it('updateNode clearing parent_id converts position to absolute and clears parentId', () => {
    const proxmox = { ...makeNode('px1', { type: 'proxmox', container_mode: true }), position: { x: 100, y: 100 } }
    const lxc = { ...makeNode('lxc1', { type: 'lxc', parent_id: 'px1' }), position: { x: 130, y: 140 }, parentId: 'px1', extent: 'parent' as const }
    useCanvasStore.getState().addNode(proxmox)
    useCanvasStore.getState().addNode(lxc)
    useCanvasStore.getState().updateNode('lxc1', { parent_id: undefined })
    const node = useCanvasStore.getState().nodes.find((n) => n.id === 'lxc1')
    expect(node?.parentId).toBeUndefined()
    expect(node?.extent).toBeUndefined()
    // Position should be absolute (100+30=130, 100+40=140)
    expect(node?.position.x).toBe(130)
    expect(node?.position.y).toBe(140)
  })

  it('updateNode with parent_id puts parents before children in array', () => {
    const proxmox = { ...makeNode('px1', { type: 'proxmox', container_mode: true }), position: { x: 0, y: 0 } }
    const lxc = { ...makeNode('lxc1', { type: 'lxc' }), position: { x: 10, y: 10 } }
    useCanvasStore.getState().addNode(proxmox)
    useCanvasStore.getState().addNode(lxc)
    useCanvasStore.getState().updateNode('lxc1', { parent_id: 'px1' })
    const { nodes } = useCanvasStore.getState()
    const pxIdx = nodes.findIndex((n) => n.id === 'px1')
    const lxcIdx = nodes.findIndex((n) => n.id === 'lxc1')
    expect(pxIdx).toBeLessThan(lxcIdx)
  })

  it('deleteNode removes node and its connected edges', () => {
    const store = useCanvasStore.getState()
    store.addNode(makeNode('n1'))
    store.addNode(makeNode('n2'))
    useCanvasStore.setState((s) => ({ edges: [...s.edges, makeEdge('e1', 'n1', 'n2')] }))
    useCanvasStore.getState().deleteNode('n1')
    const { nodes, edges } = useCanvasStore.getState()
    expect(nodes.find((n) => n.id === 'n1')).toBeUndefined()
    expect(edges.find((e) => e.id === 'e1')).toBeUndefined()
  })

  it('deleteNode clears selectedNodeId if it was the deleted node', () => {
    useCanvasStore.getState().addNode(makeNode('n1'))
    useCanvasStore.getState().setSelectedNode('n1')
    expect(useCanvasStore.getState().selectedNodeId).toBe('n1')
    useCanvasStore.getState().deleteNode('n1')
    expect(useCanvasStore.getState().selectedNodeId).toBeNull()
  })

  it('markSaved clears hasUnsavedChanges', () => {
    useCanvasStore.getState().addNode(makeNode('n1'))
    expect(useCanvasStore.getState().hasUnsavedChanges).toBe(true)
    useCanvasStore.getState().markSaved()
    expect(useCanvasStore.getState().hasUnsavedChanges).toBe(false)
  })

  it('loadCanvas replaces state', () => {
    useCanvasStore.getState().addNode(makeNode('old'))
    useCanvasStore.getState().loadCanvas([makeNode('n1'), makeNode('n2')], [makeEdge('e1', 'n1', 'n2')])
    const { nodes, edges, hasUnsavedChanges } = useCanvasStore.getState()
    expect(nodes).toHaveLength(2)
    expect(edges).toHaveLength(1)
    expect(hasUnsavedChanges).toBe(false)
  })

  it('setSelectedNode sets and clears selection', () => {
    useCanvasStore.getState().setSelectedNode('n1')
    expect(useCanvasStore.getState().selectedNodeId).toBe('n1')
    useCanvasStore.getState().setSelectedNode(null)
    expect(useCanvasStore.getState().selectedNodeId).toBeNull()
  })

  it('onNodesChange marks unsaved for position changes', () => {
    useCanvasStore.getState().addNode(makeNode('n1'))
    useCanvasStore.getState().markSaved()
    useCanvasStore.getState().onNodesChange([{ type: 'position', id: 'n1', dragging: false }])
    expect(useCanvasStore.getState().hasUnsavedChanges).toBe(true)
  })

  it('onNodesChange does not mark unsaved for select-only changes', () => {
    useCanvasStore.getState().addNode(makeNode('n1'))
    useCanvasStore.getState().markSaved()
    useCanvasStore.getState().onNodesChange([{ type: 'select', id: 'n1', selected: true }])
    expect(useCanvasStore.getState().hasUnsavedChanges).toBe(false)
  })

  it('onEdgesChange marks unsaved for remove changes', () => {
    useCanvasStore.setState((s) => ({ edges: [...s.edges, makeEdge('e1', 'n1', 'n2')] }))
    useCanvasStore.getState().markSaved()
    useCanvasStore.getState().onEdgesChange([{ type: 'remove', id: 'e1' }])
    expect(useCanvasStore.getState().hasUnsavedChanges).toBe(true)
  })

  it('onEdgesChange does not mark unsaved for select-only changes', () => {
    useCanvasStore.setState((s) => ({ edges: [...s.edges, makeEdge('e1', 'n1', 'n2')] }))
    useCanvasStore.getState().markSaved()
    useCanvasStore.getState().onEdgesChange([{ type: 'select', id: 'e1', selected: true }])
    expect(useCanvasStore.getState().hasUnsavedChanges).toBe(false)
  })

  it('onConnect adds an edge between two nodes', () => {
    useCanvasStore.getState().onConnect({ source: 'n1', target: 'n2', sourceHandle: null, targetHandle: null })
    const { edges, hasUnsavedChanges } = useCanvasStore.getState()
    expect(edges).toHaveLength(1)
    expect(edges[0].source).toBe('n1')
    expect(edges[0].target).toBe('n2')
    expect(hasUnsavedChanges).toBe(true)
  })

  it('onConnect preserves type and label from edge data', () => {
    const conn = Object.assign({ source: 'n1', target: 'n2', sourceHandle: null, targetHandle: null }, { type: 'wifi', label: 'uplink' })
    useCanvasStore.getState().onConnect(conn)
    const { edges } = useCanvasStore.getState()
    expect(edges[0].type).toBe('wifi')
    expect(edges[0].data?.type).toBe('wifi')
    expect(edges[0].data?.label).toBe('uplink')
  })

  it('onConnect preserves animated from edge data', () => {
    const conn = Object.assign({ source: 'n1', target: 'n2', sourceHandle: null, targetHandle: null }, { type: 'ethernet', animated: 'snake' })
    useCanvasStore.getState().onConnect(conn)
    const { edges } = useCanvasStore.getState()
    expect(edges[0].data?.animated).toBe('snake')
  })

  it('onConnect allows multiple edges between the same two nodes (no dedupe)', () => {
    // Regression: React Flow addEdge() dropped a second edge between the same
    // source+target when handles were null/equal. A homelab has multiple links
    // between two devices, so every connect must add an edge.
    useCanvasStore.getState().onConnect({ source: 'n1', target: 'n2', sourceHandle: null, targetHandle: null })
    useCanvasStore.getState().onConnect({ source: 'n1', target: 'n2', sourceHandle: null, targetHandle: null })
    const { edges } = useCanvasStore.getState()
    expect(edges).toHaveLength(2)
    expect(edges[0].id).not.toBe(edges[1].id)
  })

  it('onConnect preserves endpoint marker shapes from edge data', () => {
    const conn = Object.assign({ source: 'n1', target: 'n2', sourceHandle: null, targetHandle: null }, { type: 'ethernet', marker_start: 'diamond', marker_end: 'arrow' })
    useCanvasStore.getState().onConnect(conn)
    const { edges } = useCanvasStore.getState()
    expect(edges[0].data?.marker_start).toBe('diamond')
    expect(edges[0].data?.marker_end).toBe('arrow')
  })

  it('onConnect preserves sourceHandle and targetHandle for cluster edges', () => {
    const conn = Object.assign({ source: 'n1', target: 'n2', sourceHandle: 'cluster-right', targetHandle: 'cluster-left' }, { type: 'cluster' })
    useCanvasStore.getState().onConnect(conn)
    const { edges } = useCanvasStore.getState()
    expect(edges).toHaveLength(1)
    expect(edges[0].sourceHandle).toBe('cluster-right')
    expect(edges[0].targetHandle).toBe('cluster-left')
    expect(edges[0].type).toBe('cluster')
  })

  it('deleteNode also removes children with matching parentId', () => {
    useCanvasStore.getState().addNode(makeNode('parent', { container_mode: true }))
    useCanvasStore.getState().addNode(makeNode('child', { parent_id: 'parent' }))
    useCanvasStore.getState().deleteNode('parent')
    const { nodes } = useCanvasStore.getState()
    expect(nodes.find((n) => n.id === 'parent')).toBeUndefined()
    expect(nodes.find((n) => n.id === 'child')).toBeUndefined()
  })

  it('addNode with parent_id sets parentId and extent when parent is in container mode', () => {
    useCanvasStore.getState().addNode(makeNode('parent', { container_mode: true }))
    useCanvasStore.getState().addNode(makeNode('child', { parent_id: 'parent' }))
    const child = useCanvasStore.getState().nodes.find((n) => n.id === 'child')
    expect(child?.parentId).toBe('parent')
    expect(child?.extent).toBe('parent')
  })

  // ── selectedNodeIds ───────────────────────────────────────────────────────

  it('selectedNodeIds starts empty', () => {
    expect(useCanvasStore.getState().selectedNodeIds).toEqual([])
  })

  it('onNodesChange syncs selectedNodeIds from select changes', () => {
    useCanvasStore.getState().addNode(makeNode('n1'))
    useCanvasStore.getState().addNode(makeNode('n2'))
    useCanvasStore.getState().onNodesChange([
      { type: 'select', id: 'n1', selected: true },
      { type: 'select', id: 'n2', selected: true },
    ])
    expect(useCanvasStore.getState().selectedNodeIds).toEqual(expect.arrayContaining(['n1', 'n2']))
    expect(useCanvasStore.getState().selectedNodeIds).toHaveLength(2)
  })

  it('setSelectedNode(null) resets selectedNodeIds to empty', () => {
    useCanvasStore.setState({ selectedNodeIds: ['n1', 'n2'] })
    useCanvasStore.getState().setSelectedNode(null)
    expect(useCanvasStore.getState().selectedNodeIds).toEqual([])
  })

  it('setSelectedNode(id) sets selectedNodeIds to [id], clearing multi-selection', () => {
    useCanvasStore.setState({ selectedNodeIds: ['n1', 'n2'] })
    useCanvasStore.getState().setSelectedNode('n1')
    // Single node click resets multi-selection to just the clicked node
    expect(useCanvasStore.getState().selectedNodeIds).toEqual(['n1'])
  })

  // ── createGroup ───────────────────────────────────────────────────────────

  it('createGroup creates a group node at the bounding box of selected nodes', () => {
    // n1 at (100,100), n2 at (300,200); both default to 200x80
    const n1 = { ...makeNode('n1'), position: { x: 100, y: 100 }, width: 200, height: 80 }
    const n2 = { ...makeNode('n2'), position: { x: 300, y: 200 }, width: 200, height: 80 }
    useCanvasStore.setState({ nodes: [n1, n2] })

    useCanvasStore.getState().createGroup(['n1', 'n2'], 'My Group')

    const { nodes } = useCanvasStore.getState()
    const group = nodes.find((n) => n.data.type === 'group')
    expect(group).toBeDefined()
    expect(group?.data.label).toBe('My Group')
    // groupX = 100-24=76, groupY = 100-48=52
    expect(group?.position.x).toBe(76)
    expect(group?.position.y).toBe(52)
    // groupW = (500-100)+48=448, groupH = (280-100)+48+24=252
    expect(group?.width).toBe(448)
    expect(group?.height).toBe(252)
  })

  it('createGroup converts children to relative positions', () => {
    const n1 = { ...makeNode('n1'), position: { x: 100, y: 100 }, width: 200, height: 80 }
    const n2 = { ...makeNode('n2'), position: { x: 300, y: 200 }, width: 200, height: 80 }
    useCanvasStore.setState({ nodes: [n1, n2] })

    useCanvasStore.getState().createGroup(['n1', 'n2'], 'G')

    const { nodes } = useCanvasStore.getState()
    const c1 = nodes.find((n) => n.id === 'n1')
    const c2 = nodes.find((n) => n.id === 'n2')
    // groupX=76, groupY=52 → relative: n1=(24,48), n2=(224,148)
    expect(c1?.position).toEqual({ x: 24, y: 48 })
    expect(c2?.position).toEqual({ x: 224, y: 148 })
  })

  it('createGroup sets parentId and extent on children', () => {
    const n1 = { ...makeNode('n1'), position: { x: 100, y: 100 } }
    const n2 = { ...makeNode('n2'), position: { x: 200, y: 100 } }
    useCanvasStore.setState({ nodes: [n1, n2] })

    useCanvasStore.getState().createGroup(['n1', 'n2'], 'G')

    const { nodes } = useCanvasStore.getState()
    const group = nodes.find((n) => n.data.type === 'group')!
    const c1 = nodes.find((n) => n.id === 'n1')
    const c2 = nodes.find((n) => n.id === 'n2')
    expect(c1?.parentId).toBe(group.id)
    expect(c1?.extent).toBe('parent')
    expect(c2?.parentId).toBe(group.id)
  })

  it('createGroup places the group node before its children in the array', () => {
    const n1 = { ...makeNode('n1'), position: { x: 100, y: 100 } }
    const n2 = { ...makeNode('n2'), position: { x: 200, y: 100 } }
    useCanvasStore.setState({ nodes: [n1, n2] })

    useCanvasStore.getState().createGroup(['n1', 'n2'], 'G')

    const { nodes } = useCanvasStore.getState()
    const groupIdx = nodes.findIndex((n) => n.data.type === 'group')
    const c1Idx = nodes.findIndex((n) => n.id === 'n1')
    const c2Idx = nodes.findIndex((n) => n.id === 'n2')
    expect(groupIdx).toBeLessThan(c1Idx)
    expect(groupIdx).toBeLessThan(c2Idx)
  })

  it('createGroup snapshots history and marks unsaved', () => {
    const n1 = { ...makeNode('n1'), position: { x: 100, y: 100 } }
    useCanvasStore.setState({ nodes: [n1] })
    useCanvasStore.getState().markSaved()

    useCanvasStore.getState().createGroup(['n1'], 'G')

    expect(useCanvasStore.getState().past).toHaveLength(1)
    expect(useCanvasStore.getState().hasUnsavedChanges).toBe(true)
  })

  it('createGroup clears selection', () => {
    const n1 = { ...makeNode('n1'), position: { x: 100, y: 100 } }
    useCanvasStore.setState({ nodes: [n1], selectedNodeId: 'n1', selectedNodeIds: ['n1'] })

    useCanvasStore.getState().createGroup(['n1'], 'G')

    expect(useCanvasStore.getState().selectedNodeId).toBeNull()
    expect(useCanvasStore.getState().selectedNodeIds).toEqual([])
  })

  // ── ungroup ───────────────────────────────────────────────────────────────

  it('ungroup restores children to absolute positions', () => {
    const group = {
      ...makeNode('g1', { type: 'group', label: 'G' }),
      position: { x: 76, y: 52 },
    }
    const c1 = { ...makeNode('n1'), position: { x: 24, y: 48 }, parentId: 'g1', extent: 'parent' as const }
    const c2 = { ...makeNode('n2'), position: { x: 224, y: 148 }, parentId: 'g1', extent: 'parent' as const }
    useCanvasStore.setState({ nodes: [group, c1, c2] })

    useCanvasStore.getState().ungroup('g1')

    const { nodes } = useCanvasStore.getState()
    const r1 = nodes.find((n) => n.id === 'n1')
    const r2 = nodes.find((n) => n.id === 'n2')
    expect(r1?.position).toEqual({ x: 100, y: 100 })
    expect(r2?.position).toEqual({ x: 300, y: 200 })
  })

  it('ungroup removes parentId and extent from children', () => {
    const group = { ...makeNode('g1', { type: 'group', label: 'G' }), position: { x: 0, y: 0 } }
    const child = { ...makeNode('n1'), position: { x: 50, y: 50 }, parentId: 'g1', extent: 'parent' as const }
    useCanvasStore.setState({ nodes: [group, child] })

    useCanvasStore.getState().ungroup('g1')

    const { nodes } = useCanvasStore.getState()
    const released = nodes.find((n) => n.id === 'n1')
    expect(released?.parentId).toBeUndefined()
    expect(released?.extent).toBeUndefined()
  })

  it('ungroup deletes the group node', () => {
    const group = { ...makeNode('g1', { type: 'group', label: 'G' }), position: { x: 0, y: 0 } }
    useCanvasStore.setState({ nodes: [group] })

    useCanvasStore.getState().ungroup('g1')

    expect(useCanvasStore.getState().nodes.find((n) => n.id === 'g1')).toBeUndefined()
  })

  it('ungroup snapshots history and marks unsaved', () => {
    const group = { ...makeNode('g1', { type: 'group', label: 'G' }), position: { x: 0, y: 0 } }
    useCanvasStore.setState({ nodes: [group] })
    useCanvasStore.getState().markSaved()

    useCanvasStore.getState().ungroup('g1')

    expect(useCanvasStore.getState().past).toHaveLength(1)
    expect(useCanvasStore.getState().hasUnsavedChanges).toBe(true)
  })

  // ── addToGroup ──────────────────────────────────────────────────────────────

  it('addToGroup nests a top-level node with parent-relative position', () => {
    const group = { ...makeNode('g1', { type: 'group', label: 'G' }), position: { x: 76, y: 52 }, width: 448, height: 252 }
    const child = { ...makeNode('n1'), position: { x: 300, y: 200 } }
    useCanvasStore.setState({ nodes: [group, child] })

    useCanvasStore.getState().addToGroup('g1', 'n1')

    const moved = useCanvasStore.getState().nodes.find((n) => n.id === 'n1')
    expect(moved?.parentId).toBe('g1')
    expect(moved?.extent).toBe('parent')
    expect(moved?.data.parent_id).toBe('g1')
    // 300-76=224, 200-52=148
    expect(moved?.position).toEqual({ x: 224, y: 148 })
  })

  it('addToGroup places the group before the child in the array', () => {
    const child = { ...makeNode('n1'), position: { x: 300, y: 200 } }
    const group = { ...makeNode('g1', { type: 'group', label: 'G' }), position: { x: 0, y: 0 } }
    // child first to prove reordering
    useCanvasStore.setState({ nodes: [child, group] })

    useCanvasStore.getState().addToGroup('g1', 'n1')

    const { nodes } = useCanvasStore.getState()
    expect(nodes.findIndex((n) => n.id === 'g1')).toBeLessThan(nodes.findIndex((n) => n.id === 'n1'))
  })

  it('addToGroup is a no-op when target is not a group', () => {
    const notGroup = { ...makeNode('s1'), position: { x: 0, y: 0 } }
    const child = { ...makeNode('n1'), position: { x: 50, y: 50 } }
    useCanvasStore.setState({ nodes: [notGroup, child] })
    useCanvasStore.getState().markSaved()

    useCanvasStore.getState().addToGroup('s1', 'n1')

    expect(useCanvasStore.getState().nodes.find((n) => n.id === 'n1')?.parentId).toBeUndefined()
    expect(useCanvasStore.getState().hasUnsavedChanges).toBe(false)
  })

  it('addToGroup is a no-op when child already belongs to the group', () => {
    const group = { ...makeNode('g1', { type: 'group', label: 'G' }), position: { x: 0, y: 0 } }
    const child = { ...makeNode('n1'), position: { x: 50, y: 50 }, parentId: 'g1', extent: 'parent' as const }
    useCanvasStore.setState({ nodes: [group, child] })
    useCanvasStore.getState().markSaved()

    useCanvasStore.getState().addToGroup('g1', 'n1')

    expect(useCanvasStore.getState().hasUnsavedChanges).toBe(false)
  })

  it('addToGroup snapshots history and marks unsaved', () => {
    const group = { ...makeNode('g1', { type: 'group', label: 'G' }), position: { x: 0, y: 0 } }
    const child = { ...makeNode('n1'), position: { x: 50, y: 50 } }
    useCanvasStore.setState({ nodes: [group, child] })
    useCanvasStore.getState().markSaved()

    useCanvasStore.getState().addToGroup('g1', 'n1')

    expect(useCanvasStore.getState().past).toHaveLength(1)
    expect(useCanvasStore.getState().hasUnsavedChanges).toBe(true)
  })

  // ── addToContainer ──────────────────────────────────────────────────────────

  it('addToContainer nests a top-level node under a container_mode node', () => {
    const container = { ...makeNode('px1', { type: 'proxmox', container_mode: true, label: 'PX' }), position: { x: 76, y: 52 }, width: 448, height: 252 }
    const child = { ...makeNode('n1'), position: { x: 300, y: 200 } }
    useCanvasStore.setState({ nodes: [container, child] })

    useCanvasStore.getState().addToContainer('px1', 'n1')

    const moved = useCanvasStore.getState().nodes.find((n) => n.id === 'n1')
    expect(moved?.parentId).toBe('px1')
    expect(moved?.extent).toBe('parent')
    expect(moved?.data.parent_id).toBe('px1')
    // 300-76=224, 200-52=148
    expect(moved?.position).toEqual({ x: 224, y: 148 })
  })

  it('addToContainer works for any container_mode type (docker_host)', () => {
    const host = { ...makeNode('dh1', { type: 'docker_host', container_mode: true }), position: { x: 0, y: 0 } }
    const child = { ...makeNode('n1'), position: { x: 50, y: 50 } }
    useCanvasStore.setState({ nodes: [host, child] })

    useCanvasStore.getState().addToContainer('dh1', 'n1')

    expect(useCanvasStore.getState().nodes.find((n) => n.id === 'n1')?.parentId).toBe('dh1')
  })

  it('addToContainer places the container before the child in the array', () => {
    const child = { ...makeNode('n1'), position: { x: 300, y: 200 } }
    const container = { ...makeNode('px1', { type: 'proxmox', container_mode: true }), position: { x: 0, y: 0 } }
    useCanvasStore.setState({ nodes: [child, container] })

    useCanvasStore.getState().addToContainer('px1', 'n1')

    const { nodes } = useCanvasStore.getState()
    expect(nodes.findIndex((n) => n.id === 'px1')).toBeLessThan(nodes.findIndex((n) => n.id === 'n1'))
  })

  it('addToContainer is a no-op when target is not in container_mode', () => {
    const notContainer = { ...makeNode('px1', { type: 'proxmox', container_mode: false }), position: { x: 0, y: 0 } }
    const child = { ...makeNode('n1'), position: { x: 50, y: 50 } }
    useCanvasStore.setState({ nodes: [notContainer, child] })
    useCanvasStore.getState().markSaved()

    useCanvasStore.getState().addToContainer('px1', 'n1')

    expect(useCanvasStore.getState().nodes.find((n) => n.id === 'n1')?.parentId).toBeUndefined()
    expect(useCanvasStore.getState().hasUnsavedChanges).toBe(false)
  })

  it('addToContainer is a no-op when child already belongs to the container', () => {
    const container = { ...makeNode('px1', { type: 'proxmox', container_mode: true }), position: { x: 0, y: 0 } }
    const child = { ...makeNode('n1'), position: { x: 50, y: 50 }, parentId: 'px1', extent: 'parent' as const }
    useCanvasStore.setState({ nodes: [container, child] })
    useCanvasStore.getState().markSaved()

    useCanvasStore.getState().addToContainer('px1', 'n1')

    expect(useCanvasStore.getState().hasUnsavedChanges).toBe(false)
  })

  it('addToContainer snapshots history and marks unsaved', () => {
    const container = { ...makeNode('px1', { type: 'proxmox', container_mode: true }), position: { x: 0, y: 0 } }
    const child = { ...makeNode('n1'), position: { x: 50, y: 50 } }
    useCanvasStore.setState({ nodes: [container, child] })
    useCanvasStore.getState().markSaved()

    useCanvasStore.getState().addToContainer('px1', 'n1')

    expect(useCanvasStore.getState().past).toHaveLength(1)
    expect(useCanvasStore.getState().hasUnsavedChanges).toBe(true)
  })

  // ── removeFromGroup ─────────────────────────────────────────────────────────

  it('removeFromGroup releases the child to absolute coords and keeps the group', () => {
    const group = { ...makeNode('g1', { type: 'group', label: 'G' }), position: { x: 76, y: 52 } }
    const child = { ...makeNode('n1'), position: { x: 224, y: 148 }, parentId: 'g1', extent: 'parent' as const }
    useCanvasStore.setState({ nodes: [group, child] })

    useCanvasStore.getState().removeFromGroup('g1', 'n1')

    const { nodes } = useCanvasStore.getState()
    const released = nodes.find((n) => n.id === 'n1')
    expect(released?.parentId).toBeUndefined()
    expect(released?.extent).toBeUndefined()
    expect(released?.data.parent_id).toBeUndefined()
    // 224+76=300, 148+52=200
    expect(released?.position).toEqual({ x: 300, y: 200 })
    // group survives
    expect(nodes.find((n) => n.id === 'g1')).toBeDefined()
  })

  it('removeFromGroup is a no-op when child is not in the group', () => {
    const group = { ...makeNode('g1', { type: 'group', label: 'G' }), position: { x: 0, y: 0 } }
    const child = { ...makeNode('n1'), position: { x: 50, y: 50 } }
    useCanvasStore.setState({ nodes: [group, child] })
    useCanvasStore.getState().markSaved()

    useCanvasStore.getState().removeFromGroup('g1', 'n1')

    expect(useCanvasStore.getState().hasUnsavedChanges).toBe(false)
  })

  it('removeFromGroup snapshots history and marks unsaved', () => {
    const group = { ...makeNode('g1', { type: 'group', label: 'G' }), position: { x: 0, y: 0 } }
    const child = { ...makeNode('n1'), position: { x: 50, y: 50 }, parentId: 'g1', extent: 'parent' as const }
    useCanvasStore.setState({ nodes: [group, child] })
    useCanvasStore.getState().markSaved()

    useCanvasStore.getState().removeFromGroup('g1', 'n1')

    expect(useCanvasStore.getState().past).toHaveLength(1)
    expect(useCanvasStore.getState().hasUnsavedChanges).toBe(true)
  })

  it('updateEdge updates edge data and marks unsaved', () => {
    useCanvasStore.setState((s) => ({ edges: [...s.edges, makeEdge('e1', 'n1', 'n2')] }))
    useCanvasStore.getState().markSaved()
    useCanvasStore.getState().updateEdge('e1', { type: 'wifi', label: 'uplink' })
    const edge = useCanvasStore.getState().edges.find((e) => e.id === 'e1')
    expect(edge?.data?.type).toBe('wifi')
    expect(edge?.data?.label).toBe('uplink')
    expect(useCanvasStore.getState().hasUnsavedChanges).toBe(true)
  })

  it('reconnectEdge swaps source/target and normalizes handles', () => {
    useCanvasStore.setState((s) => ({
      edges: [...s.edges, { ...makeEdge('e1', 'n1', 'n2'), sourceHandle: 'bottom', targetHandle: 'top' }],
    }))
    useCanvasStore.getState().markSaved()
    useCanvasStore.getState().reconnectEdge('e1', {
      source: 'n1',
      target: 'n3',
      sourceHandle: 'bottom-2-t',
      targetHandle: 'top-t',
    })
    const edge = useCanvasStore.getState().edges.find((e) => e.id === 'e1')
    expect(edge?.target).toBe('n3')
    expect(edge?.source).toBe('n1')
    expect(edge?.sourceHandle).toBe('bottom-2')
    expect(edge?.targetHandle).toBe('top')
    expect(useCanvasStore.getState().hasUnsavedChanges).toBe(true)
  })

  it('reconnectEdge snapshots history for undo', () => {
    useCanvasStore.setState((s) => ({ edges: [...s.edges, makeEdge('e1', 'n1', 'n2')], past: [] }))
    useCanvasStore.getState().reconnectEdge('e1', { source: 'n1', target: 'n3', sourceHandle: null, targetHandle: null })
    expect(useCanvasStore.getState().past.length).toBe(1)
  })

  it('deleteEdge removes the edge and marks unsaved', () => {
    useCanvasStore.setState((s) => ({ edges: [...s.edges, makeEdge('e1', 'n1', 'n2'), makeEdge('e2', 'n2', 'n3')] }))
    useCanvasStore.getState().markSaved()
    useCanvasStore.getState().deleteEdge('e1')
    const { edges, hasUnsavedChanges } = useCanvasStore.getState()
    expect(edges.find((e) => e.id === 'e1')).toBeUndefined()
    expect(edges.find((e) => e.id === 'e2')).toBeDefined()
    expect(hasUnsavedChanges).toBe(true)
  })

  it('setProxmoxContainerMode ON sets width/height for docker_host (not just proxmox)', () => {
    const host: Node<NodeData> = { id: 'dh', type: 'docker_host', position: { x: 0, y: 0 }, data: { label: 'dh', type: 'docker_host', status: 'unknown', services: [], container_mode: false } }
    useCanvasStore.setState({ nodes: [host] })
    useCanvasStore.getState().setProxmoxContainerMode('dh', true)
    const updated = useCanvasStore.getState().nodes.find((n) => n.id === 'dh')
    expect(updated?.data.container_mode).toBe(true)
    expect(updated?.width).toBe(300)
    expect(updated?.height).toBe(200)
  })

  it('setProxmoxContainerMode OFF clears width/height for docker_host', () => {
    const host: Node<NodeData> = { id: 'dh', type: 'docker_host', position: { x: 0, y: 0 }, width: 300, height: 200, data: { label: 'dh', type: 'docker_host', status: 'unknown', services: [], container_mode: true } }
    useCanvasStore.setState({ nodes: [host] })
    useCanvasStore.getState().setProxmoxContainerMode('dh', false)
    const updated = useCanvasStore.getState().nodes.find((n) => n.id === 'dh')
    expect(updated?.data.container_mode).toBe(false)
    expect(updated?.width).toBeUndefined()
    expect(updated?.height).toBeUndefined()
  })

  it('setProxmoxContainerMode ON nests children inside proxmox', () => {
    const proxmox: Node<NodeData> = { id: 'px', type: 'proxmox', position: { x: 0, y: 0 }, data: { label: 'px', type: 'proxmox', status: 'unknown', services: [], container_mode: false } }
    const child = makeNode('vm1', { parent_id: 'px', type: 'vm' })
    useCanvasStore.setState({ nodes: [proxmox, child] })
    useCanvasStore.getState().setProxmoxContainerMode('px', true)
    const { nodes } = useCanvasStore.getState()
    const updatedProxy = nodes.find((n) => n.id === 'px')
    const updatedChild = nodes.find((n) => n.id === 'vm1')
    expect(updatedProxy?.data.container_mode).toBe(true)
    expect(updatedProxy?.width).toBe(300)
    expect(updatedChild?.parentId).toBe('px')
    expect(updatedChild?.extent).toBe('parent')
  })

  it('setProxmoxContainerMode OFF detaches children', () => {
    const proxmox: Node<NodeData> = { id: 'px', type: 'proxmox', position: { x: 0, y: 0 }, data: { label: 'px', type: 'proxmox', status: 'unknown', services: [], container_mode: true }, parentId: undefined }
    const child: Node<NodeData> = { id: 'vm1', type: 'vm', position: { x: 0, y: 0 }, data: { label: 'vm1', type: 'vm', status: 'unknown', services: [], parent_id: 'px' }, parentId: 'px', extent: 'parent' }
    useCanvasStore.setState({ nodes: [proxmox, child] })
    useCanvasStore.getState().setProxmoxContainerMode('px', false)
    const { nodes } = useCanvasStore.getState()
    const updatedChild = nodes.find((n) => n.id === 'vm1')
    expect(nodes.find((n) => n.id === 'px')?.data.container_mode).toBe(false)
    expect(updatedChild?.parentId).toBeUndefined()
    expect(updatedChild?.extent).toBeUndefined()
  })

  it('setEditingGroupRectId sets and clears the editing id', () => {
    useCanvasStore.getState().setEditingGroupRectId('rect-1')
    expect(useCanvasStore.getState().editingGroupRectId).toBe('rect-1')
    useCanvasStore.getState().setEditingGroupRectId(null)
    expect(useCanvasStore.getState().editingGroupRectId).toBeNull()
  })

  it('setNodeZIndex updates the node zIndex and marks unsaved', () => {
    useCanvasStore.getState().addNode(makeNode('n1'))
    useCanvasStore.getState().markSaved()
    useCanvasStore.getState().setNodeZIndex('n1', -5)
    const node = useCanvasStore.getState().nodes.find((n) => n.id === 'n1')
    expect(node?.zIndex).toBe(-5)
    expect(useCanvasStore.getState().hasUnsavedChanges).toBe(true)
  })

  it('setNodePosition sets x/y and marks unsaved', () => {
    useCanvasStore.setState({ nodes: [makeNode('n1')], hasUnsavedChanges: false })
    useCanvasStore.getState().setNodePosition('n1', { x: 312, y: 48 })
    const n = useCanvasStore.getState().nodes.find((x) => x.id === 'n1')!
    expect(n.position).toEqual({ x: 312, y: 48 })
    expect(useCanvasStore.getState().hasUnsavedChanges).toBe(true)
  })

  it('setNodePosition updates only the provided axis and accepts negatives', () => {
    useCanvasStore.setState({ nodes: [{ ...makeNode('n1'), position: { x: 10, y: 20 } }] })
    useCanvasStore.getState().setNodePosition('n1', { y: -75 })
    const n = useCanvasStore.getState().nodes.find((x) => x.id === 'n1')!
    expect(n.position).toEqual({ x: 10, y: -75 })
  })

  it('setNodePosition leaves other nodes untouched', () => {
    const other = { ...makeNode('n2'), position: { x: 1, y: 2 } }
    useCanvasStore.setState({ nodes: [makeNode('n1'), other] })
    useCanvasStore.getState().setNodePosition('n1', { x: 500 })
    expect(useCanvasStore.getState().nodes.find((x) => x.id === 'n2')).toBe(other)
  })

  it('setNodeSize sets explicit width/height and marks unsaved', () => {
    useCanvasStore.setState({ nodes: [makeNode('n1')], hasUnsavedChanges: false })
    useCanvasStore.getState().setNodeSize('n1', { width: 220, height: 130 })
    const n = useCanvasStore.getState().nodes.find((x) => x.id === 'n1')!
    expect(n.width).toBe(220)
    expect(n.height).toBe(130)
    expect(useCanvasStore.getState().hasUnsavedChanges).toBe(true)
  })

  it('setNodeSize clamps below the minimum box', () => {
    useCanvasStore.setState({ nodes: [makeNode('n1')] })
    useCanvasStore.getState().setNodeSize('n1', { width: 10, height: 10 })
    const n = useCanvasStore.getState().nodes.find((x) => x.id === 'n1')!
    expect(n.width).toBe(140)
    expect(n.height).toBe(50)
  })

  it('setNodeSize updates only the provided axis', () => {
    useCanvasStore.setState({ nodes: [{ ...makeNode('n1'), width: 200, height: 100 }] })
    useCanvasStore.getState().setNodeSize('n1', { width: 300 })
    const n = useCanvasStore.getState().nodes.find((x) => x.id === 'n1')!
    expect(n.width).toBe(300)
    expect(n.height).toBe(100)
  })

  it('addNode with groupRect type preserves zIndex and dimensions', () => {
    const rectNode: Node<NodeData> = {
      id: 'rect-1',
      type: 'groupRect',
      position: { x: 100, y: 100 },
      data: { label: 'Zone A', type: 'groupRect', status: 'unknown', services: [] },
      width: 360,
      height: 240,
      zIndex: -9,
    }
    useCanvasStore.getState().addNode(rectNode)
    const stored = useCanvasStore.getState().nodes.find((n) => n.id === 'rect-1')
    expect(stored?.type).toBe('groupRect')
    expect(stored?.zIndex).toBe(-9)
    expect(stored?.width).toBe(360)
    expect(stored?.height).toBe(240)
  })

  it('loadCanvas sorts parents before children', () => {
    const parent = makeNode('p1')
    const child: Node<NodeData> = { ...makeNode('c1', { parent_id: 'p1' }), parentId: 'p1', extent: 'parent' }
    useCanvasStore.getState().loadCanvas([child, parent], [])
    const { nodes } = useCanvasStore.getState()
    const parentIdx = nodes.findIndex((n) => n.id === 'p1')
    const childIdx = nodes.findIndex((n) => n.id === 'c1')
    expect(parentIdx).toBeLessThan(childIdx)
  })

  // --- History (undo/redo) ---

  it('snapshotHistory pushes current state to past and clears future', () => {
    const { addNode, snapshotHistory } = useCanvasStore.getState()
    addNode(makeNode('n1'))
    snapshotHistory()
    const { past, future } = useCanvasStore.getState()
    expect(past).toHaveLength(1)
    expect(past[0].nodes).toHaveLength(1)
    expect(future).toHaveLength(0)
  })

  it('undo restores previous state and moves current to future', () => {
    const { addNode, snapshotHistory, undo } = useCanvasStore.getState()
    addNode(makeNode('n1'))
    snapshotHistory()
    addNode(makeNode('n2'))
    undo()
    const { nodes, past, future } = useCanvasStore.getState()
    expect(nodes).toHaveLength(1)
    expect(nodes[0].id).toBe('n1')
    expect(past).toHaveLength(0)
    expect(future).toHaveLength(1)
  })

  it('redo re-applies undone state', () => {
    const { addNode, snapshotHistory, undo, redo } = useCanvasStore.getState()
    addNode(makeNode('n1'))
    snapshotHistory()
    addNode(makeNode('n2'))
    undo()
    redo()
    const { nodes, future } = useCanvasStore.getState()
    expect(nodes).toHaveLength(2)
    expect(future).toHaveLength(0)
  })

  it('undo does nothing when past is empty', () => {
    const { addNode, undo } = useCanvasStore.getState()
    addNode(makeNode('n1'))
    undo()
    expect(useCanvasStore.getState().nodes).toHaveLength(1)
  })

  it('snapshotHistory clears future (new branch)', () => {
    const { addNode, snapshotHistory, undo } = useCanvasStore.getState()
    addNode(makeNode('n1'))
    snapshotHistory()
    addNode(makeNode('n2'))
    undo()
    // now take a new action
    snapshotHistory()
    addNode(makeNode('n3'))
    expect(useCanvasStore.getState().future).toHaveLength(0)
  })

  // --- Clipboard (copy/paste) ---

  it('copySelectedNodes stores only selected nodes', () => {
    useCanvasStore.setState({
      nodes: [
        { ...makeNode('a'), selected: true },
        { ...makeNode('b'), selected: false },
      ],
      edges: [],
    })
    useCanvasStore.getState().copySelectedNodes()
    const { clipboard } = useCanvasStore.getState()
    expect(clipboard).toHaveLength(1)
    expect(clipboard[0].id).toBe('a')
  })

  it('applyLayout snapshots history and can be undone', () => {
    const { addNode, applyLayout, undo } = useCanvasStore.getState()
    addNode(makeNode('n1'))
    const before = useCanvasStore.getState().nodes
    // simulate an auto-layout that moves the node
    applyLayout([{ ...before[0], position: { x: 500, y: 500 } }], [])
    expect(useCanvasStore.getState().nodes[0].position).toEqual({ x: 500, y: 500 })
    expect(useCanvasStore.getState().past).toHaveLength(1)
    undo()
    expect(useCanvasStore.getState().nodes[0].position).toEqual({ x: 0, y: 0 })
  })

  it('applyLayout marks the canvas unsaved and clears future', () => {
    const { addNode, snapshotHistory, undo, applyLayout } = useCanvasStore.getState()
    addNode(makeNode('n1'))
    snapshotHistory()
    addNode(makeNode('n2'))
    undo() // creates a future entry
    expect(useCanvasStore.getState().future).toHaveLength(1)
    applyLayout(useCanvasStore.getState().nodes, [])
    const s = useCanvasStore.getState()
    expect(s.hasUnsavedChanges).toBe(true)
    expect(s.future).toHaveLength(0)
  })

  it('applyLayout keeps pending inventory edits pending', () => {
    const node = makeNode('n1', { notes: 'old' })
    useCanvasStore.getState().loadCanvas([node], [])
    useCanvasStore.getState().updateNode('n1', { notes: 'new' })
    const { factsBaseline, nodes, applyLayout } = useCanvasStore.getState()
    applyLayout(nodes, [])
    expect(useCanvasStore.getState().factsBaseline).toBe(factsBaseline)
  })

  it('pasteNodes creates new nodes with new IDs and offset position', () => {
    const node = { ...makeNode('src'), position: { x: 100, y: 100 }, selected: true }
    useCanvasStore.setState({ nodes: [node], edges: [], clipboard: [node] })
    useCanvasStore.getState().pasteNodes()
    const { nodes } = useCanvasStore.getState()
    expect(nodes).toHaveLength(2)
    const pasted = nodes.find((n) => n.id !== 'src')!
    expect(pasted).toBeDefined()
    expect(pasted.position.x).toBe(150)
    expect(pasted.position.y).toBe(150)
    expect(pasted.selected).toBe(false)
  })

  it('pasteNodes drops the inventory link so a copy is its own device', () => {
    const original = makeNode('a', { label: 'Immich', device_id: 'dev-1', ip: '10.0.0.5' })
    useCanvasStore.setState({ nodes: [original], edges: [], clipboard: [original] })
    useCanvasStore.getState().pasteNodes()
    const { nodes } = useCanvasStore.getState()
    const pasted = nodes.find((n) => n.id !== 'a')!
    expect(pasted.data.device_id).toBeUndefined()
    expect(pasted.data.label).toBe('Immich')
    expect(pasted.data.ip).toBe('10.0.0.5')
    expect(nodes.find((n) => n.id === 'a')!.data.device_id).toBe('dev-1')
  })

  it('pasteNodes does nothing when clipboard is empty', () => {
    useCanvasStore.setState({ nodes: [makeNode('n1')], edges: [], clipboard: [] })
    useCanvasStore.getState().pasteNodes()
    expect(useCanvasStore.getState().nodes).toHaveLength(1)
  })

  // --- Node resizing (width / height) ---

  it('addNode preserves explicit width and height', () => {
    const node: Node<NodeData> = { ...makeNode('n1'), width: 280, height: 120 }
    useCanvasStore.getState().addNode(node)
    const stored = useCanvasStore.getState().nodes.find((n) => n.id === 'n1')
    expect(stored?.width).toBe(280)
    expect(stored?.height).toBe(120)
  })

  it('onNodesChange dimensions change updates width and height', () => {
    useCanvasStore.getState().addNode(makeNode('n1'))
    useCanvasStore.getState().markSaved()
    useCanvasStore.getState().onNodesChange([
      { type: 'dimensions', id: 'n1', dimensions: { width: 320, height: 180 }, resizing: true },
    ])
    const node = useCanvasStore.getState().nodes.find((n) => n.id === 'n1')
    expect(node?.measured?.width ?? node?.width).toBeDefined()
    expect(useCanvasStore.getState().hasUnsavedChanges).toBe(true)
  })

  it('loadCanvas preserves width and height on resized nodes', () => {
    const resized: Node<NodeData> = { ...makeNode('n1'), width: 300, height: 160 }
    useCanvasStore.getState().loadCanvas([resized], [])
    const stored = useCanvasStore.getState().nodes.find((n) => n.id === 'n1')
    expect(stored?.width).toBe(300)
    expect(stored?.height).toBe(160)
  })

  it('loadCanvas preserves undefined width/height for default-sized nodes', () => {
    useCanvasStore.getState().loadCanvas([makeNode('n1')], [])
    const stored = useCanvasStore.getState().nodes.find((n) => n.id === 'n1')
    expect(stored?.width).toBeUndefined()
    expect(stored?.height).toBeUndefined()
  })

  // ── bottom_handles edge remapping ──────────────────────────────────────────

  it('remaps source edges to "bottom" when bottom_handles is reduced', () => {
    const node = makeNode('n1', { bottom_handles: 4 })
    const edge = { ...makeEdge('e1', 'n1', 'n2'), sourceHandle: 'bottom-3' }
    useCanvasStore.setState({ nodes: [node, makeNode('n2')], edges: [edge] })

    useCanvasStore.getState().updateNode('n1', { bottom_handles: 2 })

    const updated = useCanvasStore.getState().edges.find((e) => e.id === 'e1')
    expect(updated?.sourceHandle).toBe('bottom')
  })

  it('remaps target edges to "bottom" when bottom_handles is reduced', () => {
    const node = makeNode('n2', { bottom_handles: 3 })
    const edge = { ...makeEdge('e1', 'n1', 'n2'), targetHandle: 'bottom-3' }
    useCanvasStore.setState({ nodes: [makeNode('n1'), node], edges: [edge] })

    useCanvasStore.getState().updateNode('n2', { bottom_handles: 1 })

    const updated = useCanvasStore.getState().edges.find((e) => e.id === 'e1')
    expect(updated?.targetHandle).toBe('bottom')
  })

  it('does not remap edges that are on handles still present after reduction', () => {
    const node = makeNode('n1', { bottom_handles: 4 })
    const edge = { ...makeEdge('e1', 'n1', 'n2'), sourceHandle: 'bottom-2' }
    useCanvasStore.setState({ nodes: [node, makeNode('n2')], edges: [edge] })

    useCanvasStore.getState().updateNode('n1', { bottom_handles: 3 })

    const updated = useCanvasStore.getState().edges.find((e) => e.id === 'e1')
    expect(updated?.sourceHandle).toBe('bottom-2')
  })

  it('does not remap edges when bottom_handles increases', () => {
    const node = makeNode('n1', { bottom_handles: 2 })
    const edge = { ...makeEdge('e1', 'n1', 'n2'), sourceHandle: 'bottom' }
    useCanvasStore.setState({ nodes: [node, makeNode('n2')], edges: [edge] })

    useCanvasStore.getState().updateNode('n1', { bottom_handles: 4 })

    const updated = useCanvasStore.getState().edges.find((e) => e.id === 'e1')
    expect(updated?.sourceHandle).toBe('bottom')
  })

  it('never remaps the "bottom" handle itself', () => {
    const node = makeNode('n1', { bottom_handles: 4 })
    const edge = { ...makeEdge('e1', 'n1', 'n2'), sourceHandle: 'bottom' }
    useCanvasStore.setState({ nodes: [node, makeNode('n2')], edges: [edge] })

    useCanvasStore.getState().updateNode('n1', { bottom_handles: 1 })

    const updated = useCanvasStore.getState().edges.find((e) => e.id === 'e1')
    expect(updated?.sourceHandle).toBe('bottom')
  })

  // ── per-side edge remapping (issue #243) ──────────────────────────────────

  it('remaps top edges to "top" slot 0 when top_handles is reduced', () => {
    const node = makeNode('n1', { top_handles: 3 })
    const edge = { ...makeEdge('e1', 'n1', 'n2'), sourceHandle: 'top-3' }
    useCanvasStore.setState({ nodes: [node, makeNode('n2')], edges: [edge] })

    useCanvasStore.getState().updateNode('n1', { top_handles: 1 })

    expect(useCanvasStore.getState().edges.find((e) => e.id === 'e1')?.sourceHandle).toBe('top')
  })

  it('remaps left/right edges to "bottom" when the side drops to 0 (slot 0 gone)', () => {
    const node = makeNode('n1', { left_handles: 2, right_handles: 2 })
    const edges = [
      { ...makeEdge('e1', 'n1', 'n2'), sourceHandle: 'left' },
      { ...makeEdge('e2', 'n1', 'n2'), sourceHandle: 'left-2' },
      { ...makeEdge('e3', 'n1', 'n2'), targetHandle: 'right', source: 'n2', target: 'n1' },
    ]
    useCanvasStore.setState({ nodes: [node, makeNode('n2')], edges })

    useCanvasStore.getState().updateNode('n1', { left_handles: 0, right_handles: 0 })

    const after = useCanvasStore.getState().edges
    expect(after.find((e) => e.id === 'e1')?.sourceHandle).toBe('bottom')
    expect(after.find((e) => e.id === 'e2')?.sourceHandle).toBe('bottom')
    expect(after.find((e) => e.id === 'e3')?.targetHandle).toBe('bottom')
  })

  it('remaps a side to its own slot 0 when shrinking but not to 0', () => {
    const node = makeNode('n1', { right_handles: 3 })
    const edge = { ...makeEdge('e1', 'n1', 'n2'), sourceHandle: 'right-3' }
    useCanvasStore.setState({ nodes: [node, makeNode('n2')], edges: [edge] })

    useCanvasStore.getState().updateNode('n1', { right_handles: 1 })

    expect(useCanvasStore.getState().edges.find((e) => e.id === 'e1')?.sourceHandle).toBe('right')
  })

  it('leaves edges on other sides untouched when one side shrinks', () => {
    const node = makeNode('n1', { top_handles: 3, bottom_handles: 3 })
    const edges = [
      { ...makeEdge('e1', 'n1', 'n2'), sourceHandle: 'bottom-3' },
      { ...makeEdge('e2', 'n1', 'n2'), sourceHandle: 'top-2' },
    ]
    useCanvasStore.setState({ nodes: [node, makeNode('n2')], edges })

    useCanvasStore.getState().updateNode('n1', { bottom_handles: 1 })

    const after = useCanvasStore.getState().edges
    expect(after.find((e) => e.id === 'e1')?.sourceHandle).toBe('bottom')
    expect(after.find((e) => e.id === 'e2')?.sourceHandle).toBe('top-2')
  })
})

describe('canvasStore — custom style apply', () => {
  beforeEach(() => {
    useCanvasStore.setState({
      nodes: [],
      edges: [],
      hasUnsavedChanges: false,
      selectedNodeId: null,
      selectedNodeIds: [],
      editingGroupRectId: null,
      editingTextId: null,
      past: [],
      future: [],
      clipboard: [],
    })
  })

  const serverStyle = {
    borderColor: '#ff0000',
    borderOpacity: 1,
    bgColor: '#111111',
    bgOpacity: 1,
    iconColor: '#ff0000',
    iconOpacity: 1,
    width: 220,
    height: 90,
  }

  it('applyTypeNodeStyle updates matching nodes custom_colors', () => {
    useCanvasStore.setState({
      nodes: [makeNode('n1', { type: 'server' }), makeNode('n2', { type: 'proxmox' })],
      edges: [],
    })
    useCanvasStore.getState().applyTypeNodeStyle('server', serverStyle)

    const n1 = useCanvasStore.getState().nodes.find((n) => n.id === 'n1')!
    const n2 = useCanvasStore.getState().nodes.find((n) => n.id === 'n2')!
    expect(n1.data.custom_colors?.border).toBe('#ff0000')
    expect(n1.width).toBe(220)
    expect(n1.height).toBe(90)
    expect(n2.data.custom_colors?.border).toBeUndefined()
  })

  it('applyTypeNodeStyle with opacity < 1 produces rgba', () => {
    useCanvasStore.setState({ nodes: [makeNode('n1', { type: 'server' })], edges: [] })
    useCanvasStore.getState().applyTypeNodeStyle('server', { ...serverStyle, borderOpacity: 0.5 })

    const n1 = useCanvasStore.getState().nodes.find((n) => n.id === 'n1')!
    expect(n1.data.custom_colors?.border).toMatch(/^rgba\(/)
  })

  it('applyTypeNodeStyle marks canvas unsaved', () => {
    useCanvasStore.setState({ nodes: [makeNode('n1')], edges: [] })
    useCanvasStore.getState().applyTypeNodeStyle('server', serverStyle)
    expect(useCanvasStore.getState().hasUnsavedChanges).toBe(true)
  })

  it('applyTypeEdgeStyle updates matching edges', () => {
    const e1: Edge<EdgeData> = { id: 'e1', source: 'n1', target: 'n2', type: 'ethernet', data: { type: 'ethernet' } }
    const e2: Edge<EdgeData> = { id: 'e2', source: 'n1', target: 'n2', type: 'wifi', data: { type: 'wifi' } }
    useCanvasStore.setState({ nodes: [], edges: [e1, e2] })

    useCanvasStore.getState().applyTypeEdgeStyle('ethernet', { color: '#00ff00', opacity: 1, pathStyle: 'smooth', lineStyle: 'dotted', widthMult: 3, animated: 'flow', arrowStart: 'circle', arrowEnd: 'arrow' })

    const updated1 = useCanvasStore.getState().edges.find((e) => e.id === 'e1')!
    const updated2 = useCanvasStore.getState().edges.find((e) => e.id === 'e2')!
    expect(updated1.data?.custom_color).toBe('#00ff00')
    expect(updated1.data?.path_style).toBe('smooth')
    expect(updated1.data?.line_style).toBe('dotted')
    expect(updated1.data?.width_mult).toBe(3)
    expect(updated1.data?.animated).toBe('flow')
    expect(updated1.data?.marker_start).toBe('circle')
    expect(updated1.data?.marker_end).toBe('arrow')
    expect(updated2.data?.custom_color).toBeUndefined()
    expect(updated2.data?.marker_end).toBeUndefined()
  })

  it('applyAllCustomStyles applies all defined types', () => {
    const proxmoxNode = makeNode('np', { type: 'proxmox' })
    const serverNode = makeNode('ns', { type: 'server' })
    const e1: Edge<EdgeData> = { id: 'e1', source: 'np', target: 'ns', type: 'ethernet', data: { type: 'ethernet' } }
    useCanvasStore.setState({ nodes: [proxmoxNode, serverNode], edges: [e1] })

    useCanvasStore.getState().applyAllCustomStyles({
      nodes: {
        proxmox: { borderColor: '#ff6e00', borderOpacity: 1, bgColor: '#111', bgOpacity: 1, iconColor: '#ff6e00', iconOpacity: 1, width: 0, height: 0 },
      },
      edges: {
        ethernet: { color: '#aabbcc', opacity: 1, pathStyle: 'bezier', lineStyle: 'dashed', widthMult: 2, animated: 'none', arrowStart: 'none', arrowEnd: 'square' },
      },
    })

    const np = useCanvasStore.getState().nodes.find((n) => n.id === 'np')!
    const ns = useCanvasStore.getState().nodes.find((n) => n.id === 'ns')!
    const e = useCanvasStore.getState().edges.find((e) => e.id === 'e1')!
    expect(np.data.custom_colors?.border).toBe('#ff6e00')
    expect(ns.data.custom_colors?.border).toBeUndefined()
    expect(e.data?.custom_color).toBe('#aabbcc')
    expect(e.data?.line_style).toBe('dashed')
    expect(e.data?.width_mult).toBe(2)
    expect(e.data?.marker_end).toBe('square')
    expect(e.data?.marker_start).toBe('none')
    expect(useCanvasStore.getState().hasUnsavedChanges).toBe(true)
  })
})

describe('canvasStore — per-service status overlay', () => {
  beforeEach(() => {
    useCanvasStore.setState({ serviceStatuses: {}, hasUnsavedChanges: false })
  })

  it('serviceStatusKey is stable for the same node/port/protocol', () => {
    expect(serviceStatusKey('n1', 80, 'tcp')).toBe('n1:80/tcp@')
    expect(serviceStatusKey('n1', undefined, undefined)).toBe('n1:/@')
  })

  it('serviceStatusKey separates two vhosts sharing a port', () => {
    expect(serviceStatusKey('n1', 443, 'tcp', 'blog.example.com')).not.toBe(
      serviceStatusKey('n1', 443, 'tcp', 'shop.example.com'),
    )
  })

  it('setServiceStatuses keys a host-overridden service by its own host', () => {
    useCanvasStore.getState().setServiceStatuses('n1', [
      { port: 443, protocol: 'tcp', host: 'blog.example.com', status: 'online' },
      { port: 443, protocol: 'tcp', host: 'shop.example.com', status: 'offline' },
    ])
    const { serviceStatuses } = useCanvasStore.getState()
    expect(serviceStatuses[serviceStatusKey('n1', 443, 'tcp', 'blog.example.com')]).toBe('online')
    expect(serviceStatuses[serviceStatusKey('n1', 443, 'tcp', 'shop.example.com')]).toBe('offline')
  })

  it('setServiceStatuses stores statuses keyed per node+service', () => {
    useCanvasStore.getState().setServiceStatuses('n1', [
      { port: 80, protocol: 'tcp', status: 'offline' },
      { port: 443, protocol: 'tcp', status: 'online' },
    ])
    const { serviceStatuses } = useCanvasStore.getState()
    expect(serviceStatuses[serviceStatusKey('n1', 80, 'tcp')]).toBe('offline')
    expect(serviceStatuses[serviceStatusKey('n1', 443, 'tcp')]).toBe('online')
  })

  it('overlay never marks the canvas dirty (stays out of saves)', () => {
    useCanvasStore.getState().setServiceStatuses('n1', [
      { port: 80, protocol: 'tcp', status: 'offline' },
    ])
    expect(useCanvasStore.getState().hasUnsavedChanges).toBe(false)
  })
})

describe('canvasStore — floorMap', () => {
  const fm = {
    imageData: '/homelable_media/abc.png',
    posX: 10, posY: 20, width: 800, height: 600,
    opacity: 0.8, locked: false, enabled: true,
  }

  beforeEach(() => useCanvasStore.setState({ floorMap: null, hasUnsavedChanges: false }))

  it('setFloorMap sets and marks unsaved', () => {
    useCanvasStore.getState().setFloorMap(fm)
    expect(useCanvasStore.getState().floorMap).toEqual(fm)
    expect(useCanvasStore.getState().hasUnsavedChanges).toBe(true)
  })

  it('setFloorMap(null) clears the plan — prevents cross-design bleed on load', () => {
    useCanvasStore.setState({ floorMap: fm })
    useCanvasStore.getState().setFloorMap(null)
    expect(useCanvasStore.getState().floorMap).toBeNull()
  })

  it('updateFloorMap patches an existing plan (position preserved)', () => {
    useCanvasStore.setState({ floorMap: fm })
    useCanvasStore.getState().updateFloorMap({ posX: 99, opacity: 0.5 })
    expect(useCanvasStore.getState().floorMap).toEqual({ ...fm, posX: 99, opacity: 0.5 })
  })

  it('updateFloorMap is a no-op when no plan exists', () => {
    useCanvasStore.getState().updateFloorMap({ posX: 5 })
    expect(useCanvasStore.getState().floorMap).toBeNull()
  })

  it('requestFloorMapEdit bumps the nonce each call', () => {
    const start = useCanvasStore.getState().floorMapEditNonce
    useCanvasStore.getState().requestFloorMapEdit()
    useCanvasStore.getState().requestFloorMapEdit()
    expect(useCanvasStore.getState().floorMapEditNonce).toBe(start + 2)
  })
})

describe('canvasStore — container host edits keep children & size', () => {
  beforeEach(() => {
    useCanvasStore.setState({ nodes: [], edges: [], hasUnsavedChanges: false })
  })

  // Regression: editing any field on a container host (e.g. its icon) used to
  // re-fire setProxmoxContainerMode(true) because the modal always re-sends
  // container_mode. Re-running the ON transition re-applied the
  // absolute->relative conversion to children that were ALREADY relative,
  // collapsing them into a corner. A redundant ON call must be a no-op for
  // already-nested children.
  it('setProxmoxContainerMode ON is idempotent for already-nested children', () => {
    const proxmox: Node<NodeData> = {
      id: 'px',
      type: 'proxmox',
      position: { x: 500, y: -300 },
      width: 852,
      height: 212,
      data: { label: 'px', type: 'proxmox', status: 'unknown', services: [], container_mode: true },
    }
    const child: Node<NodeData> = {
      id: 'vm1',
      type: 'vm',
      position: { x: 10, y: 62 },
      data: { label: 'vm1', type: 'vm', status: 'unknown', services: [], parent_id: 'px' },
      parentId: 'px',
      extent: 'parent',
    }
    useCanvasStore.setState({ nodes: [proxmox, child] })
    useCanvasStore.getState().setProxmoxContainerMode('px', true)
    const c = useCanvasStore.getState().nodes.find((n) => n.id === 'vm1')
    expect(c?.position).toEqual({ x: 10, y: 62 })
    expect(c?.parentId).toBe('px')
    expect(c?.extent).toBe('parent')
  })

  it('setProxmoxContainerMode OFF is idempotent for already-detached children', () => {
    const px: Node<NodeData> = {
      id: 'px',
      type: 'proxmox',
      position: { x: 500, y: -300 },
      data: { label: 'px', type: 'proxmox', status: 'unknown', services: [], container_mode: false },
    }
    const child: Node<NodeData> = {
      id: 'vm1',
      type: 'vm',
      position: { x: 510, y: -238 },
      data: { label: 'vm1', type: 'vm', status: 'unknown', services: [], parent_id: 'px' },
    }
    useCanvasStore.setState({ nodes: [px, child] })
    useCanvasStore.getState().setProxmoxContainerMode('px', false)
    expect(useCanvasStore.getState().nodes.find((n) => n.id === 'vm1')?.position).toEqual({ x: 510, y: -238 })
  })

  // Regression: editing any field on a container-mode vm/lxc/docker_host used to reset its
  // manually-set height, snapping it back to auto-fit size and scrambling nested children.
  it.each(['vm', 'lxc', 'docker_host'] as const)(
    'updateNode preserves manual height for a container-mode %s when properties change',
    (type) => {
      const host: Node<NodeData> = {
        id: 'h1',
        type,
        position: { x: 0, y: 0 },
        width: 400,
        height: 300,
        data: { label: type, type, status: 'unknown', services: [], container_mode: true },
      }
      useCanvasStore.setState({ nodes: [host], edges: [] })
      useCanvasStore.getState().updateNode('h1', { properties: [], label: 'renamed' })
      expect(useCanvasStore.getState().nodes.find((n) => n.id === 'h1')?.height).toBe(300)
    }
  )

  // homelable #661: the stored height is a minimum, kept on every edit.
  // BaseNode grows it when new content no longer fits; the store never clears it.
  it('updateNode keeps the height of a vm NOT in container mode when properties change', () => {
    const leaf: Node<NodeData> = {
      id: 'v1',
      type: 'vm',
      position: { x: 0, y: 0 },
      width: 200,
      height: 120,
      data: { label: 'vm', type: 'vm', status: 'unknown', services: [], container_mode: false },
    }
    useCanvasStore.setState({ nodes: [leaf], edges: [] })
    useCanvasStore.getState().updateNode('v1', { properties: [] })
    expect(useCanvasStore.getState().nodes.find((n) => n.id === 'v1')?.height).toBe(120)
  })

  it('updateNode keeps a manual height on a plain node when a property is added', () => {
    useCanvasStore.setState({ nodes: [{ ...makeNode('c1', { type: 'docker_container' }), height: 300 }], edges: [] })
    useCanvasStore.getState().updateNode('c1', {
      label: 'renamed',
      properties: [{ key: 'Port', value: '8080', icon: null, visible: true }],
    })
    const node = useCanvasStore.getState().nodes.find((n) => n.id === 'c1')
    expect(node?.height).toBe(300)
    expect(node?.data.label).toBe('renamed')
  })

  it('growNodeHeight raises the height without marking the canvas unsaved', () => {
    useCanvasStore.setState({ nodes: [{ ...makeNode('g1'), height: 100 }], edges: [], hasUnsavedChanges: false })
    useCanvasStore.getState().growNodeHeight('g1', 140.2)
    expect(useCanvasStore.getState().nodes.find((n) => n.id === 'g1')?.height).toBe(141)
    expect(useCanvasStore.getState().hasUnsavedChanges).toBe(false)
  })

  it('growNodeHeight never shrinks a node', () => {
    useCanvasStore.setState({ nodes: [{ ...makeNode('g1'), height: 200 }], edges: [] })
    const before = useCanvasStore.getState().nodes
    useCanvasStore.getState().growNodeHeight('g1', 150)
    expect(useCanvasStore.getState().nodes).toBe(before)
  })

  it('growNodeHeight leaves an auto-sized node alone', () => {
    useCanvasStore.setState({ nodes: [makeNode('g1')], edges: [] })
    useCanvasStore.getState().growNodeHeight('g1', 150)
    expect(useCanvasStore.getState().nodes[0].height).toBeUndefined()
  })

  it('updateNode preserves height for a proxmox host when properties change', () => {
    const px: Node<NodeData> = {
      id: 'px1',
      type: 'proxmox',
      position: { x: 0, y: 0 },
      width: 500,
      height: 350,
      data: { label: 'px', type: 'proxmox', status: 'unknown', services: [], container_mode: true },
    }
    useCanvasStore.setState({ nodes: [px], edges: [] })
    useCanvasStore.getState().updateNode('px1', { properties: [] })
    expect(useCanvasStore.getState().nodes.find((n) => n.id === 'px1')?.height).toBe(350)
  })
})

describe('canvasStore — edge waypoints follow dragged nodes', () => {
  const wpEdge = (id: string, source: string, target: string, waypoints?: { x: number; y: number }[]): Edge<EdgeData> => ({
    id,
    source,
    target,
    type: 'ethernet',
    data: { type: 'ethernet', ...(waypoints ? { waypoints } : {}) },
  })

  /** A `position` NodeChange as React Flow emits during/after a drag. */
  const posChange = (id: string, x: number, y: number): NodeChange<Node<NodeData>> => ({
    type: 'position',
    id,
    position: { x, y },
    dragging: false,
  })

  const node = (id: string, position = { x: 0, y: 0 }, extra: Partial<Node<NodeData>> = {}): Node<NodeData> => ({
    id,
    type: 'server',
    position,
    data: { label: id, type: 'server', status: 'unknown', services: [] },
    ...extra,
  })

  beforeEach(() => {
    useCanvasStore.setState({ nodes: [], edges: [], hasUnsavedChanges: false })
  })

  it('translates waypoints by the delta when a connected node is dragged', () => {
    useCanvasStore.setState({
      nodes: [node('a'), node('b')],
      edges: [wpEdge('e1', 'a', 'b', [{ x: 100, y: 100 }, { x: 150, y: 120 }])],
    })
    // node 'a' starts at (0,0), dragged to (40,-10) -> delta (40,-10)
    useCanvasStore.getState().onNodesChange([posChange('a', 40, -10)])

    expect(useCanvasStore.getState().edges[0].data!.waypoints).toEqual([{ x: 140, y: 90 }, { x: 190, y: 110 }])
  })

  it('leaves waypoints untouched when an unrelated node is dragged', () => {
    useCanvasStore.setState({
      nodes: [node('a'), node('b'), node('c')],
      edges: [wpEdge('e1', 'a', 'b', [{ x: 100, y: 100 }])],
    })
    useCanvasStore.getState().onNodesChange([posChange('c', 40, 40)])

    expect(useCanvasStore.getState().edges[0].data!.waypoints).toEqual([{ x: 100, y: 100 }])
  })

  it('translates waypoints of edges between children when their container is dragged', () => {
    // Children are parent-relative; their stored position does NOT change when
    // the container moves, so the delta must be propagated down.
    useCanvasStore.setState({
      nodes: [
        {
          id: 'box',
          type: 'lxc',
          position: { x: 0, y: 0 },
          data: { label: 'box', type: 'lxc', status: 'unknown', services: [], container_mode: true },
        },
        node('a', { x: 20, y: 20 }, { parentId: 'box', extent: 'parent' }),
        node('b', { x: 80, y: 60 }, { parentId: 'box', extent: 'parent' }),
      ],
      edges: [wpEdge('e1', 'a', 'b', [{ x: 200, y: 200 }])],
    })
    useCanvasStore.getState().onNodesChange([posChange('box', 30, 15)])

    expect(useCanvasStore.getState().edges[0].data!.waypoints).toEqual([{ x: 230, y: 215 }])
  })

  it('translates once (not doubled) when both endpoints move by the same delta', () => {
    useCanvasStore.setState({
      nodes: [
        {
          id: 'box',
          type: 'lxc',
          position: { x: 0, y: 0 },
          data: { label: 'box', type: 'lxc', status: 'unknown', services: [], container_mode: true },
        },
        node('a', { x: 20, y: 20 }, { parentId: 'box', extent: 'parent' }),
        node('b', { x: 80, y: 60 }, { parentId: 'box', extent: 'parent' }),
      ],
      edges: [wpEdge('e1', 'a', 'b', [{ x: 100, y: 100 }])],
    })
    useCanvasStore.getState().onNodesChange([posChange('box', 10, 10)])

    // +10 once, not +20
    expect(useCanvasStore.getState().edges[0].data!.waypoints).toEqual([{ x: 110, y: 110 }])
  })

  it('does not alter edges without waypoints', () => {
    useCanvasStore.setState({ nodes: [node('a'), node('b')], edges: [wpEdge('e1', 'a', 'b')] })
    const before = useCanvasStore.getState().edges[0]
    useCanvasStore.getState().onNodesChange([posChange('a', 40, 40)])
    expect(useCanvasStore.getState().edges[0]).toBe(before)
  })

  it('ignores select-only changes (no movement)', () => {
    useCanvasStore.setState({
      nodes: [node('a'), node('b')],
      edges: [wpEdge('e1', 'a', 'b', [{ x: 100, y: 100 }])],
    })
    useCanvasStore.getState().onNodesChange([{ type: 'select', id: 'a', selected: true }])
    expect(useCanvasStore.getState().edges[0].data!.waypoints).toEqual([{ x: 100, y: 100 }])
  })

  // A corrupt row pointing a node at itself made the child walk recurse
  // forever. The overflow was thrown inside onNodesChange's reducer, so the
  // whole state update was discarded: the node selected but never moved.
  const withParent = (id: string, parentId: string): Node<NodeData> => {
    const n = node(id)
    return { ...n, data: { ...n.data, parent_id: parentId } }
  }

  it('moves a node that is recorded as its own parent', () => {
    useCanvasStore.setState({ nodes: [withParent('a', 'a')], edges: [] })
    useCanvasStore.getState().onNodesChange([posChange('a', 40, 40)])
    expect(useCanvasStore.getState().nodes[0].position).toEqual({ x: 40, y: 40 })
  })

  it('translates waypoints once for a self-parented node instead of hanging', () => {
    useCanvasStore.setState({
      nodes: [withParent('a', 'a'), node('b')],
      edges: [wpEdge('e1', 'a', 'b', [{ x: 100, y: 100 }])],
    })
    useCanvasStore.getState().onNodesChange([posChange('a', 10, 10)])
    expect(useCanvasStore.getState().edges[0].data!.waypoints).toEqual([{ x: 110, y: 110 }])
  })

  it('survives a longer parent cycle (a -> b -> a)', () => {
    useCanvasStore.setState({ nodes: [withParent('a', 'b'), withParent('b', 'a')], edges: [] })
    useCanvasStore.getState().onNodesChange([posChange('a', 25, 25)])
    expect(useCanvasStore.getState().nodes[0].position).toEqual({ x: 25, y: 25 })
  })
})

// Nothing used to stop a node being written as its own parent, and the row is
// fatal: it freezes the node on the canvas and survives a save.
describe('canvasStore — self-parent guard', () => {
  beforeEach(() => {
    useCanvasStore.setState({ nodes: [], edges: [], hasUnsavedChanges: false })
  })

  it('updateNode ignores a parent_id pointing at the node itself', () => {
    const n = { ...makeNode('n1', { container_mode: true }), position: { x: 50, y: 50 } }
    useCanvasStore.setState({ nodes: [n] })

    useCanvasStore.getState().updateNode('n1', { parent_id: 'n1', label: 'renamed' })

    const after = useCanvasStore.getState().nodes[0]
    expect(after.data.parent_id).toBeUndefined()
    expect(after.parentId).toBeUndefined()
    // The rest of the edit still lands — the key is dropped, not the update.
    expect(after.data.label).toBe('renamed')
    expect(after.position).toEqual({ x: 50, y: 50 })
  })

  it('updateNode self-parent does not detach a node from its real parent', () => {
    const parent = { ...makeNode('p1', { container_mode: true }), position: { x: 100, y: 100 } }
    useCanvasStore.setState({ nodes: [parent] })
    useCanvasStore.getState().addNode({ ...makeNode('c1', { parent_id: 'p1' }), position: { x: 140, y: 160 } })

    useCanvasStore.getState().updateNode('c1', { parent_id: 'c1' })

    const child = useCanvasStore.getState().nodes.find((x) => x.id === 'c1')!
    expect(child.parentId).toBe('p1')
    expect(child.data.parent_id).toBe('p1')
  })

  it('addNode strips a parent_id pointing at the node itself', () => {
    useCanvasStore.getState().addNode({
      ...makeNode('n1', { parent_id: 'n1', container_mode: true }),
      position: { x: 30, y: 30 },
    })

    const added = useCanvasStore.getState().nodes[0]
    expect(added.data.parent_id).toBeUndefined()
    expect(added.parentId).toBeUndefined()
    expect(added.position).toEqual({ x: 30, y: 30 })
  })
})
