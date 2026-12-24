import { useEffect, useCallback, useRef, useState, lazy, Suspense } from 'react'
import { ReactFlowProvider, type Connection, type Edge } from '@xyflow/react'
import { type Node } from '@xyflow/react'

const LazyCanvas = lazy(() => import('@/components/canvas/LazyCanvas'))
// The rack renderer (React Flow, faceplate artwork) only loads for rack designs.
const RackCanvas = lazy(() => import('@/rack/components/RackCanvas').then((m) => ({ default: m.RackCanvas })))
const RackCablePanel = lazy(() => import('@/rack/components/RackCablePanel').then((m) => ({ default: m.RackCablePanel })))
// Code-split: the Documentation section pulls in the markdown renderer, which a
// user who never leaves the canvas should not pay for on first load.
const DocumentationView = lazy(() =>
  import('@/documentation/components/DocumentationView').then((m) => ({ default: m.DocumentationView })),
)
import { applyDagreLayout } from '@/utils/layout'
import { serializeNode, serializeEdge, migrateClusterHandles } from '@/utils/canvasSerializer'
import { groupIntoZones, liftEdgesToTopLevel, type AutoLayoutMode } from '@/utils/zoneGrouping'
import { generateUUID } from '@/utils/uuid'
import { getCenteredPosition } from '@/utils/viewportCenter'
import { isTypingTarget } from '@/utils/keyboard'
import { resolveVirtualEdgeParent, needsVirtualEdge } from '@/utils/virtualEdgeParent'
import { planContainerModeEdgeSync } from '@/utils/containerEdgeSync'
import { generateMarkdownTable } from '@/utils/exportMarkdown'
import { ExportModal } from '@/components/modals/ExportModal'
import { exportCanvasToYaml, downloadYaml } from '@/utils/exportYaml'
import { parseYamlToCanvas } from '@/utils/importYaml'
import { TooltipProvider } from '@/components/ui/tooltip'
import { Toaster } from '@/components/ui/sonner'
import { toast } from 'sonner'
import { isZoneSubnetCandidate } from '@/utils/subnet'
import { Sidebar } from '@/components/panels/Sidebar'
import { Toolbar } from '@/components/panels/Toolbar'
import { DetailPanel } from '@/components/panels/DetailPanel'
import { LoginPage } from '@/components/LoginPage'
import { NodeModal } from '@/components/modals/NodeModal'
import { EdgeModal } from '@/components/modals/EdgeModal'
import { ScanConfigModal } from '@/components/modals/ScanConfigModal'
import { GroupRectModal, type GroupRectFormData } from '@/components/modals/GroupRectModal'
import { TextModal, type TextFormData } from '@/components/modals/TextModal'
import { ThemeModal } from '@/components/modals/ThemeModal'
import { CustomStyleModal } from '@/components/modals/CustomStyleModal'
import { SearchModal } from '@/components/modals/SearchModal'
import { useUiStore } from '@/stores/uiStore'
import { openDocument, openDocumentationForDevice } from '@/documentation/navigate'
import { ShortcutsModal } from '@/components/modals/ShortcutsModal'
import { ConfirmAddToGroupModal } from '@/components/modals/ConfirmAddToGroupModal'
import { useCanvasStore } from '@/stores/canvasStore'
import { useDesignStore } from '@/stores/designStore'
import { useAuthStore } from '@/stores/authStore'
import { selectInterfaceIsLight, useThemeStore } from '@/stores/themeStore'
import { canvasApi, designsApi, scanApi } from '@/api/client'
import { hydrateCanvasPayload } from '@/utils/canvasPayload'
import { decideCanvasLoad } from '@/utils/canvasLoadDecision'
import { outgoingDesignDirty } from '@/utils/designSwitch'
import { demoNodes, demoEdges } from '@/utils/demoData'
import { useStatusPolling } from '@/hooks/useStatusPolling'
import { useRackStore } from '@/rack/store'
import type { NodeData, EdgeData, NodeType, DesignType, CustomStyleDef } from '@/types'

const STANDALONE = import.meta.env.VITE_STANDALONE === 'true'
const STANDALONE_STORAGE_KEY = 'homelable_canvas'

export default function App() {
  const { loadCanvas, applyLayout, markSaved, markUnsaved, selectedNodeId, selectedNodeIds, addNode, updateNode, deleteNode, onConnect, updateEdge, deleteEdge, setProxmoxContainerMode, setNodeZIndex, editingGroupRectId, setEditingGroupRectId, editingTextId, setEditingTextId, nodes, edges, snapshotHistory, undo, redo, copySelectedNodes, pasteNodes, addNodesToGroup, addNodesToContainer, addNodesToZone, importZoneSubnet, floorMap, setFloorMap } = useCanvasStore()
  const canvasRef = useRef<HTMLDivElement>(null)
  const { isAuthenticated } = useAuthStore()
  const { activeTheme, setTheme, customStyle, setCustomStyle } = useThemeStore()
  const interfaceIsLight = useThemeStore(selectInterfaceIsLight)
  const { activeDesignId, activeDesignType, setDesigns, setActiveDesign } = useDesignStore()
  const isRackDesign = activeDesignType === 'rack'

  /** Kind of a design by id, read straight from the store (no stale closure). */
  const designTypeOf = useCallback(
    (id: string | null | undefined): DesignType =>
      useDesignStore.getState().designs.find((d) => d.id === id)?.design_type ?? 'network',
    [],
  )

  useStatusPolling()

  const [themeModalOpen, setThemeModalOpen] = useState(false)
  const [styleEditorType, setStyleEditorType] = useState<NodeType | null>(null)
  const [searchOpen, setSearchOpen] = useState(false)
  const [sidebarForceView, setSidebarForceView] = useState<'pending' | undefined>(undefined)
  const [highlightPendingId, setHighlightPendingId] = useState<string | undefined>(undefined)
  // Open the Device Inventory on one device. Reset first so re-opening the
  // same id still re-triggers the Sidebar's forced view.
  const openPending = useCallback((deviceId: string) => {
    setHighlightPendingId(undefined)
    setSidebarForceView(undefined)
    setTimeout(() => {
      setHighlightPendingId(deviceId)
      setSidebarForceView('pending')
    }, 0)
  }, [])
  const [shortcutsOpen, setShortcutsOpen] = useState(false)
  const [addNodeOpen, setAddNodeOpen] = useState(false)
  const [addGroupRectOpen, setAddGroupRectOpen] = useState(false)
  const [addTextOpen, setAddTextOpen] = useState(false)
  const [editNodeId, setEditNodeId] = useState<string | null>(null)
  const [pendingConnection, setPendingConnection] = useState<Connection | null>(null)
  const [pendingGroupAdd, setPendingGroupAdd] = useState<{ nodeIds: string[]; groupId: string } | null>(null)
  const [pendingContainerAdd, setPendingContainerAdd] = useState<{ nodeIds: string[]; containerId: string } | null>(null)
  const [pendingZoneAdd, setPendingZoneAdd] = useState<{ nodeIds: string[]; zoneId: string } | null>(null)
  // Labels for the add-to-group/container/zone confirmation, in the order dropped.
  const labelsOf = useCallback(
    (ids: string[]) => ids.map((id) => nodes.find((n) => n.id === id)?.data.label ?? ''),
    [nodes],
  )
  const [editEdgeId, setEditEdgeId] = useState<string | null>(null)
  const [scanConfigOpen, setScanConfigOpen] = useState(false)
  const [exportModalOpen, setExportModalOpen] = useState(false)
  // True while the last canvas load failed. Drives the error banner and keeps
  // a real failure from being masked by the demo canvas.
  const [loadError, setLoadError] = useState(false)

  // Declare handleSave before the Ctrl+S effect so it is in scope.
  // Returns true on success, false on failure — the design-switch effect relies
  // on this to avoid loading (and clobbering) the canvas when a save fails.
  const handleSave = useCallback(async (designIdOverride?: string): Promise<boolean> => {
    try {
      const saveDesignId = designIdOverride ?? activeDesignId
      // Rack canvases own their own state and persistence path.
      if (designTypeOf(saveDesignId) === 'rack') {
        // Named explicitly: the design-switch flow saves the *old* design, and
        // the store refuses rather than writing under whichever one it holds.
        const ok = await useRackStore.getState().save(saveDesignId)
        if (ok) toast.success('Rack canvas saved')
        else toast.error('Save failed')
        return ok
      }
      if (STANDALONE) {
        localStorage.setItem(STANDALONE_STORAGE_KEY, JSON.stringify({ nodes, edges, theme_id: activeTheme, custom_style: customStyle }))
        markSaved()
        toast.success('Canvas saved')
        return true
      }
      // Read the baseline at save time (not through the render-time destructure)
      // so a device edited in the inventory a moment ago is already rebased.
      const factsBaseline = useCanvasStore.getState().factsBaseline
      const nodesToSave = nodes.map((n) => serializeNode(n, factsBaseline[n.id]))
      const edgesToSave = edges.map(serializeEdge)
      const viewport: Record<string, unknown> = { theme_id: activeTheme }
      if (floorMap) viewport.floor_map = floorMap
      await canvasApi.save({ nodes: nodesToSave, edges: edgesToSave, viewport, custom_style: customStyle, design_id: saveDesignId })
      // What was sent, not what the store holds now: an edit made while the
      // save was in flight is not in the payload and must stay pending.
      markSaved({ nodes, edges })
      toast.success('Canvas saved')
      return true
    } catch {
      toast.error('Save failed')
      return false
    }
  }, [nodes, edges, markSaved, activeTheme, customStyle, activeDesignId, floorMap, designTypeOf])

  // Keep a ref so the keydown handler always calls the latest version
  const handleSaveRef = useRef(handleSave)
  useEffect(() => { handleSaveRef.current = handleSave }, [handleSave])

  const loadCanvasFromApi = useCallback(async (designId?: string) => {
    let res
    try {
      res = await canvasApi.load(designId)
    } catch {
      // The integration errored or is unreachable. Surface it and STOP — never
      // fall back to the demo, which would hide the failure behind what looks
      // like a fresh install. The on-screen canvas is left untouched.
      setLoadError(true)
      toast.error('Could not load canvas — Homelable integration not responding')
      return
    }
    const hydrated = hydrateCanvasPayload(res.data)
    const mode = decideCanvasLoad(hydrated !== null, res.data.initialized === true)
    if (mode === 'real' && hydrated) {
      if (hydrated.themeId) setTheme(hydrated.themeId)
      if (hydrated.customStyle) setCustomStyle(hydrated.customStyle)
      // Clear when the target design has no floor plan, so it doesn't bleed
      // across canvases when switching designs.
      setFloorMap(hydrated.floorMap)
      loadCanvas(hydrated.nodes, hydrated.edges)
    } else if (mode === 'empty') {
      // Initialized but no nodes: the user cleared this canvas on purpose —
      // keep it empty instead of re-seeding the demo.
      const savedTheme = res.data.viewport?.theme_id
      if (savedTheme) setTheme(savedTheme)
      if (res.data.custom_style) setCustomStyle(res.data.custom_style as CustomStyleDef)
      setFloorMap(null)
      loadCanvas([], [])
    } else {
      // Brand-new, never-saved canvas: seed the demo.
      setFloorMap(null)
      loadCanvas(demoNodes, demoEdges)
    }
    setLoadError(false)
  }, [loadCanvas, setTheme, setCustomStyle, setFloorMap])

  /**
   * Load whichever canvas the design holds. Rack designs bypass the node/edge
   * canvas entirely — different store, different WS commands.
   */
  const loadAnyDesign = useCallback(async (designId: string) => {
    if (designTypeOf(designId) === 'rack') await useRackStore.getState().loadDesign(designId)
    else await loadCanvasFromApi(designId)
  }, [designTypeOf, loadCanvasFromApi])

  const loadDesignsAndCanvas = useCallback(async () => {
    if (STANDALONE) return
    try {
      const designs = (await designsApi.list()).data
      setDesigns(designs)
      const targetId = activeDesignId ?? designs[0]?.id
      if (targetId) {
        setActiveDesign(targetId)
        await loadAnyDesign(targetId)
      } else {
        loadCanvas(demoNodes, demoEdges)
      }
    } catch {
      // The integration errored or is unreachable — surface it. Do NOT seed the
      // demo: that would hide a real failure behind a fake "new install" canvas.
      setLoadError(true)
      toast.error('Could not reach the Homelable integration — check Home Assistant and retry')
    }
  }, [setDesigns, setActiveDesign, loadAnyDesign, activeDesignId, loadCanvas])

  // Keep a ref so the retry button always calls the latest loader.
  const loadDesignsAndCanvasRef = useRef(loadDesignsAndCanvas)
  useEffect(() => { loadDesignsAndCanvasRef.current = loadDesignsAndCanvas }, [loadDesignsAndCanvas])

  // Retry a failed load from the error banner.
  const handleRetryLoad = useCallback(() => {
    setLoadError(false)
    void loadDesignsAndCanvasRef.current()
  }, [])

  // Load canvas on auth (or immediately in standalone mode)
  useEffect(() => {
    if (STANDALONE) {
      try {
        const saved = localStorage.getItem(STANDALONE_STORAGE_KEY)
        if (saved) {
          const { nodes: savedNodes, edges: savedEdges, theme_id, custom_style } = JSON.parse(saved)
          if (theme_id) setTheme(theme_id)
          if (custom_style) setCustomStyle(custom_style)
          const migrated = migrateClusterHandles(savedNodes, savedEdges)
          loadCanvas(migrated.nodes, migrated.edges)
        } else {
          loadCanvas(demoNodes, demoEdges)
        }
      } catch {
        loadCanvas(demoNodes, demoEdges)
      }
      return
    }
    if (!isAuthenticated) return
    // Through the ref: only on auth change, not design change — the switch
    // effect below handles reloading when the active design changes.
    void loadDesignsAndCanvasRef.current()
  }, [isAuthenticated, loadCanvas, setTheme, setCustomStyle])

  // Reload canvas when the active design changes (after the initial load).
  const initialLoadDone = useRef(false)
  const prevDesignRef = useRef<string | null>(null)
  // Set while we programmatically revert activeDesignId after a failed save, so
  // the re-entrant effect run skips save/load and just re-syncs the refs.
  const revertingRef = useRef(false)
  useEffect(() => {
    if (revertingRef.current) {
      revertingRef.current = false
      prevDesignRef.current = activeDesignId
      return
    }
    if (!STANDALONE && isAuthenticated && activeDesignId && initialLoadDone.current) {
      const oldId = prevDesignRef.current
      // If the previous design was deleted (no longer in the list), don't try to
      // save into it — just load the newly-selected design.
      const oldStillExists = oldId ? useDesignStore.getState().designs.some((d) => d.id === oldId) : false
      // Save only a design with unsaved edits: a save replaces the stored copy,
      // so saving one this panel only looked at would wipe edits another tab
      // made since it loaded (homelable #659).
      if (oldId && oldId !== activeDesignId && oldStillExists && outgoingDesignDirty(designTypeOf(oldId))) {
        // Save current (old) canvas before switching. handleSave is called with
        // the old id so data lands under the correct design_id.
        const targetId = activeDesignId
        handleSave(oldId).then((ok) => {
          if (ok) {
            loadAnyDesign(targetId)
          } else {
            // Save failed: keep the unsaved canvas on screen by reverting the
            // selection back to the old design.
            toast.error('Switch cancelled — unsaved changes kept')
            revertingRef.current = true
            setActiveDesign(oldId)
          }
        })
      } else {
        loadAnyDesign(activeDesignId)
      }
    }
    if (activeDesignId) {
      prevDesignRef.current = activeDesignId
      initialLoadDone.current = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeDesignId])

  // Keep refs for store actions so keydown handler is always up-to-date without re-registering
  const undoRef = useRef(undo)
  const redoRef = useRef(redo)
  const copyRef = useRef(copySelectedNodes)
  const pasteRef = useRef(pasteNodes)
  useEffect(() => { undoRef.current = undo }, [undo])
  useEffect(() => { redoRef.current = redo }, [redo])
  useEffect(() => { copyRef.current = copySelectedNodes }, [copySelectedNodes])
  useEffect(() => { pasteRef.current = pasteNodes }, [pasteNodes])

  // Global keyboard shortcuts
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      const ctrl = e.ctrlKey || e.metaKey
      // Ignore shortcuts when typing in an input/textarea
      const isInput = isTypingTarget(e)

      // Documentation's editor binds its own Ctrl+S; the canvas save must not
      // fire under it.
      if (ctrl && e.key === 's') {
        if (useUiStore.getState().view === 'documentation') return
        e.preventDefault(); handleSaveRef.current(); return
      }
      // History and clipboard belong to the logical canvas; on a rack canvas
      // they would act on a canvas that is not on screen.
      const onRack = useDesignStore.getState().activeDesignType === 'rack'
      if (onRack && ctrl && ['z', 'y', 'c', 'v'].includes(e.key.toLowerCase())) return
      // Undo belongs to whatever is being typed in — the document editor keeps
      // its own history, a plain field has the browser's — and the canvas only
      // gets it when nothing has the caret (homelable #418). Documentation
      // shows no canvas, so the canvas history is left alone there too.
      const inDocs = useUiStore.getState().view === 'documentation'
      if (ctrl && e.key.toLowerCase() === 'z') {
        if (isInput || inDocs) return
        e.preventDefault()
        if (e.shiftKey) redoRef.current()
        else undoRef.current()
        return
      }
      if (ctrl && e.key.toLowerCase() === 'y') { if (isInput || inDocs) return; e.preventDefault(); redoRef.current(); return }
      if (inDocs && ctrl && ['c', 'v'].includes(e.key.toLowerCase())) return
      if (ctrl && e.key === 'k') { e.preventDefault(); setSearchOpen(true); return }
      if (ctrl && e.key === 'c' && !isInput) { copyRef.current(); return }
      if (ctrl && e.key === 'v' && !isInput) { pasteRef.current(); return }
      if (e.key === '?' && !isInput) { setShortcutsOpen(true); return }
    }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [])

  const handleAddNode = useCallback((data: Partial<NodeData>) => {
    snapshotHistory()
    const id = generateUUID()
    const isContainerNode = data.container_mode === true
    const parentNode = data.parent_id ? nodes.find((n) => n.id === data.parent_id) : null
    // Only nest when the parent is an actual container. For a non-container
    // parent the LXC/VM stays a free node (linked by a virtual edge) — setting
    // extent:'parent' on a non-container would trap it inside the parent's tiny
    // bounding box with no way to drag it out (issue #205 follow-up).
    // A visual group and a zone nest too, so they seed the position the same way
    // — mirrors the condition in the store's addNode, the authority here.
    const nestInParent = !!parentNode?.data.container_mode
      || parentNode?.data.type === 'group'
      || parentNode?.data.type === 'groupRect'
    // Seed an ABSOLUTE position near the container's top-left; addNode converts
    // it to container-relative. addNode is the single authority for parentId /
    // extent, so we don't set them here.
    const position = nestInParent && parentNode
      ? { x: parentNode.position.x + 20, y: parentNode.position.y + 50 }
      : getCenteredPosition(isContainerNode ? 300 : 0, isContainerNode ? 200 : 0)

    const newNode: Node<NodeData> = {
      id,
      type: data.type ?? 'generic',
      position,
      data: { status: 'unknown', services: [], ...data } as NodeData,
      ...(isContainerNode ? { width: 300, height: 200 } : {}),
    }
    addNode(newNode)
    toast.success(`Added "${data.label}"`)
  }, [addNode, nodes, snapshotHistory])

  // Subnet import is a one-shot action on an existing zone, so on the Add modal
  // there is no zone to run it against yet: the CIDR is held here and applied
  // once, right after the zone is created. Cleared whenever that modal closes.
  const pendingZoneSubnet = useRef<string | null>(null)

  const countSubnetMatches = useCallback(
    (cidr: string, zoneId?: string) =>
      nodes.filter((n) => isZoneSubnetCandidate(n, cidr, zoneId)).length,
    [nodes],
  )

  const reportSubnetImport = useCallback((moved: number, cidr: string) => {
    if (moved === 0) toast.info(`No unparented device in ${cidr}`)
    else toast.success(`Moved ${moved} device${moved > 1 ? 's' : ''} from ${cidr} into the zone`)
  }, [])

  const handleImportSubnetIntoZone = useCallback((zoneId: string, cidr: string) => {
    reportSubnetImport(importZoneSubnet(zoneId, cidr), cidr)
  }, [importZoneSubnet, reportSubnetImport])

  const handleAddGroupRect = useCallback((data: GroupRectFormData) => {
    snapshotHistory()
    const id = generateUUID()
    const newNode: Node<NodeData> = {
      id,
      type: 'groupRect',
      position: getCenteredPosition(360, 240),
      data: {
        label: data.label,
        type: 'groupRect',
        status: 'unknown',
        services: [],
        custom_colors: {
          border: data.border_color,
          border_style: data.border_style,
          border_width: data.border_width,
          background: data.background_color,
          text_color: data.text_color,
          text_position: data.text_position,
          text_size: data.text_size,
          label_position: data.label_position,
          font: data.font,
          z_order: data.z_order,
        },
      },
      width: 360,
      height: 240,
      zIndex: data.z_order - 10,
    }
    addNode(newNode)

    const cidr = pendingZoneSubnet.current
    pendingZoneSubnet.current = null
    // addNode has already committed, so the zone is in the store by now.
    if (cidr) reportSubnetImport(importZoneSubnet(id, cidr), cidr)
  }, [addNode, snapshotHistory, importZoneSubnet, reportSubnetImport])

  const handleUpdateGroupRect = useCallback((data: GroupRectFormData) => {
    if (!editingGroupRectId) return
    snapshotHistory()
    const existing = nodes.find((n) => n.id === editingGroupRectId)
    updateNode(editingGroupRectId, {
      label: data.label,
      custom_colors: {
        ...existing?.data.custom_colors,
        border: data.border_color,
        border_style: data.border_style,
        border_width: data.border_width,
        background: data.background_color,
        text_color: data.text_color,
        text_position: data.text_position,
        text_size: data.text_size,
        label_position: data.label_position,
        font: data.font,
        z_order: data.z_order,
      },
    })
    setNodeZIndex(editingGroupRectId, data.z_order - 10)
    setEditingGroupRectId(null)
  }, [editingGroupRectId, nodes, updateNode, setNodeZIndex, setEditingGroupRectId, snapshotHistory])

  const handleAddText = useCallback((data: TextFormData) => {
    snapshotHistory()
    const id = generateUUID()
    const newNode: Node<NodeData> = {
      id,
      type: 'text',
      position: getCenteredPosition(200, 60),
      data: {
        label: '',
        type: 'text',
        status: 'unknown',
        services: [],
        text_content: data.text,
        custom_colors: {
          border: data.border_color,
          border_style: data.border_style,
          border_width: data.border_width,
          background: data.background_color,
          text_color: data.text_color,
          text_size: data.text_size,
          font: data.font,
        },
      },
      width: 200,
      height: 60,
    }
    addNode(newNode)
  }, [addNode, snapshotHistory])

  const handleUpdateText = useCallback((data: TextFormData) => {
    if (!editingTextId) return
    snapshotHistory()
    const existing = nodes.find((n) => n.id === editingTextId)
    updateNode(editingTextId, {
      text_content: data.text,
      custom_colors: {
        ...existing?.data.custom_colors,
        border: data.border_color,
        border_style: data.border_style,
        border_width: data.border_width,
        background: data.background_color,
        text_color: data.text_color,
        text_size: data.text_size,
        font: data.font,
      },
    })
    setEditingTextId(null)
  }, [editingTextId, nodes, updateNode, setEditingTextId, snapshotHistory])

  const handleDeleteText = useCallback(() => {
    if (!editingTextId) return
    snapshotHistory()
    deleteNode(editingTextId)
    setEditingTextId(null)
  }, [editingTextId, deleteNode, setEditingTextId, snapshotHistory])

  const handleDeleteGroupRect = useCallback(() => {
    if (!editingGroupRectId) return
    snapshotHistory()
    deleteNode(editingGroupRectId)
    setEditingGroupRectId(null)
  }, [editingGroupRectId, deleteNode, setEditingGroupRectId, snapshotHistory])

  const handleEditNode = useCallback((id: string) => {
    setEditNodeId(id)
  }, [])

  const handleUpdateNode = useCallback((data: Partial<NodeData> & { _delete?: boolean }) => {
    if (!editNodeId) return
    snapshotHistory()
    if (data._delete) {
      deleteNode(editNodeId)
      setEditNodeId(null)
      return
    }
    const existingNode = nodes.find((n) => n.id === editNodeId)
    updateNode(editNodeId, data)
    // Only run the structural container transition when container_mode ACTUALLY
    // changed. The modal always includes container_mode in its payload, so firing
    // on presence alone re-ran the absolute<->relative child-position conversion on
    // every edit (e.g. an icon change), corrupting nested child positions (they pile
    // up in a corner) and re-adding virtual edges. Gate on a real toggle instead.
    const prevContainerMode = !!existingNode?.data.container_mode
    if (typeof data.container_mode === 'boolean' && data.container_mode !== prevContainerMode) {
      setProxmoxContainerMode(editNodeId, data.container_mode)
      // Re-express the relationship with domain children: visual nesting when ON,
      // a virtual edge when OFF. (data.parent_id is untouched by the toggle.)
      const childIds = nodes.filter((n) => n.data.parent_id === editNodeId).map((n) => n.id)
      const virtualEdges = edges
        .filter((e) => e.data?.type === 'virtual')
        .map((e) => ({ id: e.id, source: e.source, target: e.target }))
      const { addChildIds, removeEdgeIds } = planContainerModeEdgeSync(
        editNodeId, data.container_mode, childIds, virtualEdges,
      )
      removeEdgeIds.forEach((id) => deleteEdge(id))
      addChildIds.forEach((childId) =>
        onConnect({ source: childId, sourceHandle: 'top', target: editNodeId, targetHandle: 'bottom', type: 'virtual' } as unknown as Connection),
      )
    }
    // Sync virtual edge when parent_id changes on an LXC/VM node
    const nodeType = data.type ?? existingNode?.data.type
    if ((nodeType === 'lxc' || nodeType === 'vm' || nodeType === 'docker_container') && 'parent_id' in data) {
      const oldParentId = existingNode?.data.parent_id ?? null
      const newParentId = data.parent_id ?? null
      if (oldParentId !== newParentId) {
        // Remove any existing virtual edge between child and old parent
        if (oldParentId) {
          const oldEdge = edges.find((e) =>
            e.data?.type === 'virtual' &&
            ((e.source === editNodeId && e.target === oldParentId) ||
             (e.source === oldParentId && e.target === editNodeId))
          )
          if (oldEdge) deleteEdge(oldEdge.id)
        }
        // Create virtual edge only when the parent doesn't show containment
        // itself (container mode and visual groups nest the child — no edge)
        if (newParentId) {
          const parentNode = nodes.find((n) => n.id === newParentId)
          if (needsVirtualEdge(parentNode?.data)) {
            onConnect({ source: editNodeId, sourceHandle: 'top', target: newParentId, targetHandle: 'bottom', type: 'virtual' } as unknown as Connection)
          }
        }
      }
    }
    setEditNodeId(null)
  }, [editNodeId, updateNode, deleteNode, setProxmoxContainerMode, nodes, edges, deleteEdge, onConnect, snapshotHistory])

  const handleAutoLayout = useCallback(async (mode: AutoLayoutMode) => {
    if (mode === 'hierarchy') {
      const laid = applyDagreLayout(nodes, edges)
      // applyLayout keeps undo history so the user can revert an accidental
      // Auto Layout; loadCanvas would wipe it and mark the canvas saved.
      applyLayout(laid, edges)
      toast.success('Canvas auto-arranged')
      return
    }
    // Subnet zones follow the configured scan ranges, so a /23 LAN is one zone
    // rather than two /24s. Unreachable config → plain /24 zones.
    let ranges: string[] = []
    if (mode === 'subnet') {
      ranges = await scanApi.getConfig().then((res) => res.data.ranges ?? [], () => [])
    }
    const grouped = groupIntoZones(nodes, mode, undefined, ranges)
    if (grouped.moved === 0) {
      toast.info(mode === 'subnet' ? 'No free device with an IPv4 address to group' : 'No free device to group')
      return
    }
    // Dagre sees top-level boxes only: the edges are lifted onto the zones for
    // the layout pass, the canvas keeps the real ones. One applyLayout, so a
    // single undo reverts the zones, the moves and the arrangement together.
    const laid = applyDagreLayout(grouped.nodes, liftEdgesToTopLevel(grouped.nodes, edges))
    applyLayout(laid, edges)
    const zones = grouped.zonesCreated
    toast.success(
      `Grouped ${grouped.moved} device${grouped.moved > 1 ? 's' : ''}`
      + (zones > 0 ? ` into ${zones} new zone${zones > 1 ? 's' : ''}` : ' into existing zones'),
    )
  }, [nodes, edges, applyLayout])

  const handleExportMd = useCallback(async () => {
    const md = generateMarkdownTable(nodes)
    if (!md) { toast.error('No nodes to export'); return }
    await navigator.clipboard.writeText(md)
    toast.success('Markdown table copied to clipboard')
  }, [nodes])

  const handleExportYaml = useCallback(() => {
    if (nodes.length === 0) { toast.error('No nodes to export'); return }
    const content = exportCanvasToYaml(nodes, edges)
    downloadYaml(content)
    toast.success('Canvas exported as YAML')
  }, [nodes, edges])

  const handleImportYaml = useCallback((content: string) => {
    try {
      const { nodes: merged, edges: mergedEdges, imported } = parseYamlToCanvas(content, nodes, edges)
      snapshotHistory()
      loadCanvas(merged, mergedEdges)
      markUnsaved()
      toast.success(`Imported ${imported} node${imported !== 1 ? 's' : ''}`)
    } catch (err) {
      toast.error(`Import failed: ${err instanceof Error ? err.message : String(err)}`)
    }
  }, [nodes, edges, snapshotHistory, loadCanvas, markUnsaved])

  const handleExport = useCallback(() => {
    const el = canvasRef.current?.querySelector<HTMLElement>('.react-flow')
    if (!el) { toast.error('Canvas not ready'); return }
    setExportModalOpen(true)
  }, [])

  const handleEdgeConnect = useCallback((connection: Connection) => {
    setPendingConnection(connection)
  }, [])

  const handleEdgeConfirm = useCallback((edgeData: EdgeData) => {
    if (!pendingConnection) return
    snapshotHistory()
    onConnect({ ...pendingConnection, ...edgeData } as unknown as Connection)
    // When a virtual edge is drawn between a child node and a container node, sync parent_id
    if (edgeData.type === 'virtual') {
      const src = nodes.find((n) => n.id === pendingConnection.source)
      const tgt = nodes.find((n) => n.id === pendingConnection.target)
      if (src && tgt) {
        const assignment = resolveVirtualEdgeParent(
          { id: src.id, type: src.data.type as NodeData['type'] },
          { id: tgt.id, type: tgt.data.type as NodeData['type'] },
        )
        if (assignment) {
          updateNode(assignment.childId, { parent_id: assignment.parentId })
        }
      }
    }
    setPendingConnection(null)
  }, [pendingConnection, onConnect, nodes, updateNode, snapshotHistory])

  const handleEdgeDoubleClick = useCallback((edge: Edge<EdgeData>) => {
    setEditEdgeId(edge.id)
  }, [])

  const handleNodeDoubleClick = useCallback((node: Node<NodeData>) => {
    handleEditNode(node.id)
  }, [handleEditNode])

  const handleEdgeUpdate = useCallback((data: EdgeData) => {
    if (!editEdgeId) return
    snapshotHistory()
    updateEdge(editEdgeId, data)
    setEditEdgeId(null)
  }, [editEdgeId, updateEdge, snapshotHistory])

  const handleEdgeDelete = useCallback(() => {
    if (!editEdgeId) return
    snapshotHistory()
    deleteEdge(editEdgeId)
    setEditEdgeId(null)
  }, [editEdgeId, deleteEdge, snapshotHistory])

  const handleClearWaypoints = useCallback(() => {
    if (!editEdgeId) return
    snapshotHistory()
    updateEdge(editEdgeId, { waypoints: [] })
    setEditEdgeId(null)
  }, [editEdgeId, updateEdge, snapshotHistory])

  const editNode = editNodeId ? nodes.find((n) => n.id === editNodeId) : null
  const editEdge = editEdgeId ? edges.find((e) => e.id === editEdgeId) : null

  const appView = useUiStore((s) => s.view)

  if (!STANDALONE && !isAuthenticated) return <LoginPage />

  return (
    <TooltipProvider>
      <ReactFlowProvider>
        <div className="flex h-full w-full overflow-hidden bg-background">
          <Sidebar
            onAddNode={() => setAddNodeOpen(true)}
            onAddGroupRect={() => setAddGroupRectOpen(true)}
            onAddText={() => setAddTextOpen(true)}
            onScan={() => setScanConfigOpen(true)}
            onSave={handleSave}
            onNodeApproved={setEditNodeId}
            forceView={sidebarForceView}
            onClearForceView={() => setSidebarForceView(undefined)}
            highlightPendingId={highlightPendingId}
          />
          <div className="flex flex-col flex-1 min-w-0">
            {appView === 'documentation' ? (
              <Suspense
                fallback={<div className="flex flex-1 items-center justify-center text-xs text-muted-foreground">Loading documentation…</div>}
              >
                <DocumentationView />
              </Suspense>
            ) : (
            <>
            {loadError && (
              <div
                role="alert"
                className="flex items-center justify-between gap-3 border-b border-destructive/40 bg-destructive/10 px-4 py-2 text-sm text-destructive"
              >
                <span>Homelable integration not responding — the canvas could not be loaded.</span>
                <button
                  type="button"
                  onClick={handleRetryLoad}
                  className="rounded border border-destructive/40 px-2 py-0.5 hover:bg-destructive/20"
                >
                  Retry
                </button>
              </div>
            )}
            <Toolbar
              onSave={handleSave}
              onAutoLayout={handleAutoLayout}
              onExport={handleExport}
              onChangeStyle={() => setThemeModalOpen(true)}
              onUndo={undo}
              onRedo={redo}
              onShortcuts={() => setShortcutsOpen(true)}
              onExportMd={handleExportMd}
              onExportYaml={handleExportYaml}
              onImportYaml={handleImportYaml}
            />
            <div className="flex flex-1 min-h-0">
              <div ref={canvasRef} className="flex-1 min-w-0 h-full">
                {isRackDesign ? (
                  <Suspense fallback={<div className="flex h-full w-full items-center justify-center text-slate-400">Loading rack…</div>}>
                    <RackCanvas />
                  </Suspense>
                ) : (
                <Suspense fallback={<div className="flex h-full w-full items-center justify-center text-slate-400">Loading canvas…</div>}>
                  <LazyCanvas
                    onConnect={handleEdgeConnect}
                    onEdgeDoubleClick={handleEdgeDoubleClick}
                    onNodeDoubleClick={handleNodeDoubleClick}
                    onNodeDragStart={snapshotHistory}
                    onRequestAddToGroup={setPendingGroupAdd}
                    onRequestAddToContainer={setPendingContainerAdd}
                    onRequestAddToZone={setPendingZoneAdd}
                    onOpenPending={openPending}
                  />
                </Suspense>
                )}
              </div>
              {/* Rack designs keep the full width for mounted gear — a mount is
                  edited in its own modal — but a selected cable has no plate to
                  double-click, so it gets the rail. */}
              {isRackDesign
                ? <Suspense fallback={null}><RackCablePanel /></Suspense>
                : (selectedNodeId || selectedNodeIds.length > 1) && (
                  <DetailPanel
                    onEdit={handleEditNode}
                    onOpenInventory={openPending}
                    onOpenDocumentation={
                      STANDALONE ? undefined : (deviceId, label) => void openDocumentationForDevice(deviceId, label)
                    }
                  />
                )}
            </div>
            </>
            )}
          </div>
        </div>

        <NodeModal
          key={addNodeOpen ? 'add-open' : 'add-closed'}
          open={addNodeOpen}
          onClose={() => setAddNodeOpen(false)}
          onSubmit={handleAddNode}
          title="Add Node"
          parentCandidates={nodes.map((n) => ({ id: n.id, label: n.data.label ?? n.id, type: n.data.type, container_mode: n.data.container_mode }))}
          onEditTypeStyle={setStyleEditorType}
        />

        {/* key forces re-mount when editing a different node, resetting form state */}
        <NodeModal
          key={editNodeId ?? 'edit'}
          open={!!editNodeId}
          onClose={() => setEditNodeId(null)}
          onSubmit={handleUpdateNode}
          initial={editNode?.data}
          title="Edit Node"
          parentCandidates={(() => {
            const descendants = new Set<string>()
            if (editNodeId) {
              const queue = [editNodeId]
              while (queue.length) {
                const id = queue.shift()!
                for (const n of nodes) {
                  if (n.data.parent_id === id && !descendants.has(n.id)) {
                    descendants.add(n.id)
                    queue.push(n.id)
                  }
                }
              }
            }
            return nodes
              .filter((n) => !descendants.has(n.id))
              .map((n) => ({ id: n.id, label: n.data.label ?? n.id, type: n.data.type, container_mode: n.data.container_mode }))
          })()}
          currentNodeId={editNodeId ?? undefined}
          onEditTypeStyle={setStyleEditorType}
        />

        <EdgeModal
          key={pendingConnection ? `${pendingConnection.source}-${pendingConnection.sourceHandle}-${pendingConnection.target}-${pendingConnection.targetHandle}` : 'conn-idle'}
          open={!!pendingConnection}
          onClose={() => setPendingConnection(null)}
          onSubmit={handleEdgeConfirm}
        />

        <EdgeModal
          key={editEdgeId ?? 'edge-edit'}
          open={!!editEdgeId}
          onClose={() => setEditEdgeId(null)}
          onSubmit={handleEdgeUpdate}
          onDelete={handleEdgeDelete}
          onClearWaypoints={handleClearWaypoints}
          initial={editEdge?.data}
          title="Edit Link"
        />

        {!STANDALONE && (
          <ScanConfigModal
            open={scanConfigOpen}
            onClose={() => setScanConfigOpen(false)}
            onScanNow={() => {
              toast.success('Network scan started — check Scan History for results')
            }}
          />
        )}

        <GroupRectModal
          open={addGroupRectOpen}
          onClose={() => { pendingZoneSubnet.current = null; setAddGroupRectOpen(false) }}
          onSubmit={handleAddGroupRect}
          onImportSubnet={(cidr) => { pendingZoneSubnet.current = cidr }}
          countSubnetMatches={(cidr) => countSubnetMatches(cidr)}
          importOnSubmit
          title="Add Zone"
        />

        {/* key forces re-mount when editing a different rect */}
        <GroupRectModal
          key={editingGroupRectId ?? 'rect-edit'}
          open={!!editingGroupRectId}
          onClose={() => setEditingGroupRectId(null)}
          onSubmit={handleUpdateGroupRect}
          onDelete={handleDeleteGroupRect}
          onImportSubnet={(cidr) => { if (editingGroupRectId) handleImportSubnetIntoZone(editingGroupRectId, cidr) }}
          countSubnetMatches={(cidr) => countSubnetMatches(cidr, editingGroupRectId ?? undefined)}
          initial={(() => {
            const n = editingGroupRectId ? nodes.find((nd) => nd.id === editingGroupRectId) : null
            if (!n) return undefined
            const rc = n.data.custom_colors ?? {}
            return {
              label: n.data.label,
              font: rc.font ?? 'inter',
              text_color: rc.text_color ?? '#e6edf3',
              text_position: rc.text_position ?? 'top-left',
              border_color: rc.border ?? '#00d4ff',
              border_style: rc.border_style ?? 'solid',
              border_width: rc.border_width ?? 2,
              background_color: rc.background ?? '#00d4ff0d',
              text_size: rc.text_size ?? 12,
              label_position: rc.label_position ?? 'inside',
              z_order: rc.z_order ?? 1,
            }
          })()}
          title="Edit Zone"
        />

        <TextModal
          open={addTextOpen}
          onClose={() => setAddTextOpen(false)}
          onSubmit={handleAddText}
          title="Add Text"
        />

        <TextModal
          key={editingTextId ?? 'text-edit'}
          open={!!editingTextId}
          onClose={() => setEditingTextId(null)}
          onSubmit={handleUpdateText}
          onDelete={handleDeleteText}
          initial={(() => {
            const n = editingTextId ? nodes.find((nd) => nd.id === editingTextId) : null
            if (!n) return undefined
            const rc = n.data.custom_colors ?? {}
            return {
              text: n.data.text_content ?? n.data.label ?? '',
              font: rc.font ?? 'inter',
              text_color: rc.text_color ?? '#e6edf3',
              text_size: rc.text_size ?? 14,
              border_color: rc.border ?? '#30363d',
              border_style: (rc.border_style ?? 'none') as TextFormData['border_style'],
              border_width: rc.border_width ?? 1,
              background_color: rc.background ?? '#00000000',
            }
          })()}
          title="Edit Text"
        />

        {/* key forces re-mount on open so useState captures current theme as original */}
        <ThemeModal
          key={themeModalOpen ? 'theme-open' : 'theme-closed'}
          open={themeModalOpen}
          onClose={() => setThemeModalOpen(false)}
        />

        {/* Custom Style editor, opened from a node's Appearance shortcut with
            that node's type preselected. */}
        <CustomStyleModal
          key={styleEditorType ? `style-${styleEditorType}` : 'style-closed'}
          open={styleEditorType !== null}
          initialNodeType={styleEditorType ?? undefined}
          onClose={() => setStyleEditorType(null)}
        />

        <SearchModal
          open={searchOpen}
          onClose={() => setSearchOpen(false)}
          onOpenPending={openPending}
          onOpenDocument={STANDALONE ? undefined : (docId) => void openDocument(docId)}
        />
        <ShortcutsModal open={shortcutsOpen} onClose={() => setShortcutsOpen(false)} />

        <ConfirmAddToGroupModal
          open={!!pendingGroupAdd}
          nodeLabels={pendingGroupAdd ? labelsOf(pendingGroupAdd.nodeIds) : []}
          targetLabel={pendingGroupAdd ? (nodes.find((n) => n.id === pendingGroupAdd.groupId)?.data.label ?? '') : ''}
          onConfirm={() => {
            if (pendingGroupAdd) addNodesToGroup(pendingGroupAdd.groupId, pendingGroupAdd.nodeIds)
            setPendingGroupAdd(null)
          }}
          onCancel={() => setPendingGroupAdd(null)}
        />

        <ConfirmAddToGroupModal
          open={!!pendingContainerAdd}
          variant="container"
          nodeLabels={pendingContainerAdd ? labelsOf(pendingContainerAdd.nodeIds) : []}
          targetLabel={pendingContainerAdd ? (nodes.find((n) => n.id === pendingContainerAdd.containerId)?.data.label ?? '') : ''}
          onConfirm={() => {
            if (pendingContainerAdd) addNodesToContainer(pendingContainerAdd.containerId, pendingContainerAdd.nodeIds)
            setPendingContainerAdd(null)
          }}
          onCancel={() => setPendingContainerAdd(null)}
        />

        <ConfirmAddToGroupModal
          open={!!pendingZoneAdd}
          variant="zone"
          nodeLabels={pendingZoneAdd ? labelsOf(pendingZoneAdd.nodeIds) : []}
          targetLabel={pendingZoneAdd ? (nodes.find((n) => n.id === pendingZoneAdd.zoneId)?.data.label ?? '') : ''}
          onConfirm={() => {
            if (pendingZoneAdd) addNodesToZone(pendingZoneAdd.zoneId, pendingZoneAdd.nodeIds)
            setPendingZoneAdd(null)
          }}
          onCancel={() => setPendingZoneAdd(null)}
        />

        <ExportModal
          open={exportModalOpen}
          onClose={() => setExportModalOpen(false)}
          getElement={() => canvasRef.current?.querySelector<HTMLElement>('.react-flow') ?? null}
        />

        <Toaster theme={interfaceIsLight ? 'light' : 'dark'} position="bottom-right" />
      </ReactFlowProvider>
    </TooltipProvider>
  )
}
