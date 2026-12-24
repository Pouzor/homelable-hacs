import { useState, useCallback, useEffect } from 'react'
import { Plus, Save, ScanLine, ChevronLeft, ChevronRight, LayoutDashboard, Clock, EyeOff, Square, Eye, Download, Type, PlusCircle, Pencil, Trash2, ChevronUp, ChevronDown, Map, Rows3, BookOpen } from 'lucide-react'
import { Logo } from '@/components/ui/Logo'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useCanvasStore } from '@/stores/canvasStore'
import { useDesignStore } from '@/stores/designStore'
import { designsApi, mediaApi } from '@/api/client'
import { resolveDesignIcon, DEFAULT_DESIGN_ICON } from '@/utils/designIcons'
import { DesignModal, type DesignFormData } from '@/components/modals/DesignModal'
import type { Design } from '@/types'
import { AccessoryTray } from '@/rack/components/AccessoryTray'
import { useRackStore } from '@/rack/store'
import { freeUnits } from '@/rack/layout'
import { toast } from 'sonner'
import { useLatestRelease } from '@/hooks/useLatestRelease'

import { PendingDevicesModal } from '@/components/modals/PendingDevicesModal'
import { useUiStore } from '@/stores/uiStore'
import { openDocumentation, openDocumentationForDevice } from '@/documentation/navigate'
import { ScanHistoryModal } from '@/components/modals/ScanHistoryModal'
import { ZigbeeImportModal } from '@/components/zigbee/ZigbeeImportModal'
import { ZwaveImportModal } from '@/components/zwave/ZwaveImportModal'
import { ProxmoxImportModal } from '@/components/proxmox/ProxmoxImportModal'
import { UnifiImportModal } from '@/components/unifi/UnifiImportModal'
import { ImportSourceModal, type ImportSourceKey } from '@/components/modals/ImportSourceModal'
import { buildProxmoxClusterEdges } from '@/components/proxmox/clusterEdges'
import type { ProxmoxNode, ProxmoxEdge } from '@/components/proxmox/types'
import { getCenteredPosition } from '@/utils/viewportCenter'
import type { NodeData } from '@/types'
import type { Node, Connection } from '@xyflow/react'

const STANDALONE = import.meta.env.VITE_STANDALONE === 'true'
// The dev server talks to the standalone API, which has no HA-side Proxmox or
// UniFi commands to call.
const IMPORT_SOURCES: ImportSourceKey[] = STANDALONE
  ? ['zigbee', 'zwave']
  : ['zigbee', 'zwave', 'proxmox', 'unifi']

type SidebarView = 'canvas' | 'documentation' | 'pending' | 'hidden' | 'history'

const ALL_VIEWS = [
  { id: 'canvas' as SidebarView, icon: LayoutDashboard, label: 'Canvas' },
  { id: 'documentation' as SidebarView, icon: BookOpen, label: 'Documentation' },
  { id: 'pending' as SidebarView, icon: ScanLine, label: 'Device Inventory' },
  { id: 'hidden' as SidebarView, icon: EyeOff, label: 'Hidden Devices' },
  { id: 'history' as SidebarView, icon: Clock, label: 'Scan History' },
]
const VIEWS = STANDALONE ? ALL_VIEWS.slice(0, 1) : ALL_VIEWS

interface SidebarProps {
  onAddNode: () => void
  onAddGroupRect: () => void
  onAddText: () => void
  onScan: () => void
  onSave: () => void
  onNodeApproved: (nodeId: string) => void
  forceView?: SidebarView
  onClearForceView?: () => void
  highlightPendingId?: string
}

export function Sidebar({ onAddNode, onAddGroupRect, onAddText, onScan, onSave, onNodeApproved: _onNodeApproved, forceView, onClearForceView, highlightPendingId }: SidebarProps) {
  const [_collapsed, setCollapsed] = useState(false)
  const [_activeView, setActiveView] = useState<SidebarView>('canvas')
  const [zigbeeOpen, setZigbeeOpen] = useState(false)
  const [zwaveOpen, setZwaveOpen] = useState(false)
  const [proxmoxOpen, setProxmoxOpen] = useState(false)
  const [unifiOpen, setUnifiOpen] = useState(false)
  const [importPickerOpen, setImportPickerOpen] = useState(false)
  const [pendingModalOpen, setPendingModalOpen] = useState(false)
  const [pendingModalStatus, setPendingModalStatus] = useState<'pending' | 'hidden'>('pending')
  const [scanHistoryOpen, setScanHistoryOpen] = useState(false)

  // When forceView is set, override local state without useEffect
  const collapsed = forceView ? false : _collapsed
  // Canvas and Documentation are the two top-level sections (uiStore); the
  // other entries only open modals over whichever is showing.
  const appView = useUiStore((s) => s.view)
  const setAppView = useUiStore((s) => s.setView)
  const inDocs = appView === 'documentation'
  const activeView = forceView ?? (inDocs ? 'documentation' : _activeView)

  const { nodes, hasUnsavedChanges: canvasDirty, hideIp, toggleHideIp, addNode, onConnect, snapshotHistory, markUnsaved, floorMap, setFloorMap } = useCanvasStore()
  const floorMapEditNonce = useCanvasStore((s) => s.floorMapEditNonce)
  // A rack design swaps the canvas actions for rack ones, and its own store
  // owns the unsaved-changes badge.
  const isRack = useDesignStore((s) => s.activeDesignType) === 'rack'
  const rackDirty = useRackStore((s) => s.hasUnsavedChanges)
  const openDeviceEditor = useRackStore((s) => s.openDeviceEditor)
  const hasUnsavedChanges = isRack ? rackDirty : canvasDirty

  // Direct "Add to Canvas" for a Proxmox import: drop the selected hosts/guests
  // as typed nodes and wire host→guest 'virtual' + host↔host 'cluster' edges.
  const handleProxmoxAddToCanvas = useCallback((pmNodes: ProxmoxNode[], pmEdges: ProxmoxEdge[]) => {
    snapshotHistory()
    const COLS = 4
    const SPACING_X = 190
    const SPACING_Y = 110
    const cols = Math.min(COLS, pmNodes.length)
    const rows = Math.ceil(pmNodes.length / COLS)
    const origin = getCenteredPosition(cols * SPACING_X, rows * SPACING_Y)
    // Multiple hosts from one import = a cluster → chain them via left/right
    // 'cluster' edges. Those endpoints need one left + one right handle each
    // (both default to 0), so grant them to the host nodes up front.
    const clusterEdges = buildProxmoxClusterEdges(pmNodes)
    const cluster = clusterEdges.length > 0
    pmNodes.forEach((pn, i) => {
      const col = i % COLS
      const row = Math.floor(i / COLS)
      const position = { x: origin.x + col * SPACING_X, y: origin.y + row * SPACING_Y }
      const isClusterHost = cluster && pn.type === 'proxmox'
      const newNode: Node<NodeData> = {
        id: pn.id,
        type: pn.type,
        position,
        data: {
          label: pn.label,
          type: pn.type as NodeData['type'],
          status: (pn.status === 'online' ? 'online' : 'unknown') as NodeData['status'],
          services: [],
          // The import already upserted the Device Inventory row; carry its id so
          // the canvas save links to that row instead of minting a second one.
          ...(pn.device_id ? { device_id: pn.device_id } : {}),
          ...(pn.ip ? { ip: pn.ip } : {}),
          ...(pn.hostname ? { hostname: pn.hostname } : {}),
          ...(isClusterHost ? { left_handles: 1, right_handles: 1 } : {}),
        },
      }
      addNode(newNode)
    })
    // Host → guest links render as 'virtual' edges (VM/LXC ↔ host).
    pmEdges.forEach((pe) => {
      onConnect({
        source: pe.source,
        sourceHandle: 'bottom',
        target: pe.target,
        targetHandle: 'top-t',
        type: 'virtual',
      } as unknown as Connection)
    })
    // Host ↔ host links render as 'cluster' edges (left → right chain).
    clusterEdges.forEach((ce) => {
      onConnect({
        source: ce.source,
        sourceHandle: ce.sourceHandle,
        target: ce.target,
        targetHandle: ce.targetHandle,
        type: 'cluster',
      } as unknown as Connection)
    })
    markUnsaved()
  }, [addNode, onConnect, snapshotHistory, markUnsaved])
  const { designs, activeDesignId, setActiveDesign, addDesign, updateDesign, removeDesign, reorderDesigns } = useDesignStore()
  const [designSwitcherOpen, setDesignSwitcherOpen] = useState(false)
  const [designModal, setDesignModal] = useState<{ mode: 'create' | 'edit'; design?: Design } | null>(null)
  // Bumped on every open so the modal remounts and re-seeds its local state from
  // the current floor plan — otherwise a reopen keeps stale width/height/lock
  // and Save would clobber a canvas-side resize/move.
  const [openSeq, setOpenSeq] = useState(0)

  const openDesignModal = useCallback((m: { mode: 'create' | 'edit'; design?: Design }) => {
    setOpenSeq((s) => s + 1)
    setDesignModal(m)
  }, [])

  const handleDesignSubmit = useCallback(async (data: DesignFormData) => {
    if (!designModal) return
    try {
      if (designModal.mode === 'create') {
        // Copy from an existing canvas (nodes, edges, viewport) when a source is
        // picked; otherwise start blank.
        const res = data.sourceId
          ? await designsApi.copy(data.sourceId, { name: data.name, icon: data.icon })
          : await designsApi.create({ name: data.name, icon: data.icon, design_type: data.designType ?? 'network' })
        addDesign(res.data)
      } else if (designModal.design) {
        const res = await designsApi.update(designModal.design.id, { name: data.name, icon: data.icon })
        updateDesign(res.data.id, { name: res.data.name, icon: res.data.icon })
      }
      // Floor plan is canvas data attached to the active design. `undefined`
      // means the section wasn't shown → leave it untouched. Applied to the
      // store and persisted on the next explicit canvas Save.
      if (data.floorMap !== undefined) {
        setFloorMap(data.floorMap)
      }
      setDesignModal(null)
    } catch {
      toast.error(designModal.mode === 'create' ? 'Failed to create canvas' : 'Failed to update canvas')
    }
  }, [designModal, addDesign, updateDesign, setFloorMap])

  // Swap a canvas with its neighbour. Applied at once, rolled back if the save fails.
  const handleDesignMove = useCallback(async (index: number, offset: -1 | 1) => {
    const target = index + offset
    if (target < 0 || target >= designs.length) return
    const previous = designs.map((d) => d.id)
    const ids = [...previous]
    ;[ids[index], ids[target]] = [ids[target], ids[index]]
    reorderDesigns(ids)
    try {
      await designsApi.reorder(ids)
    } catch {
      reorderDesigns(previous)
      toast.error('Failed to reorder canvases')
    }
  }, [designs, reorderDesigns])

  const handleUploadImage = useCallback(async (file: File): Promise<string> => {
    try {
      const { url } = await mediaApi.upload(file)
      return url
    } catch {
      toast.error('Image upload failed')
      throw new Error('upload failed')
    }
  }, [])

  const isActiveEdit = designModal?.mode === 'edit' && designModal.design?.id === activeDesignId

  // Double-click on the floor plan (canvas) asks to edit the active canvas.
  useEffect(() => {
    if (floorMapEditNonce === 0) return
    const active = designs.find((d) => d.id === activeDesignId)
    if (active) openDesignModal({ mode: 'edit', design: active })
    // Only react to the nonce bump, not to design/active changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [floorMapEditNonce])

  // "Add Floorplan" opens the active canvas's edit modal, where the floor plan
  // section lives (it's gated to the active design — see isActiveEdit).
  const openFloorPlan = useCallback(() => {
    const active = designs.find((d) => d.id === activeDesignId)
    if (active) openDesignModal({ mode: 'edit', design: active })
  }, [designs, activeDesignId, openDesignModal])

  const handleDesignDelete = useCallback(async (d: Design) => {
    if (designs.length <= 1) { toast.error('Cannot delete the only canvas'); return }
    if (!window.confirm(`Delete canvas "${d.name}"? Its nodes and links will be removed.`)) return
    try {
      await designsApi.delete(d.id)
      removeDesign(d.id)
      toast.success('Canvas deleted')
    } catch {
      toast.error('Failed to delete canvas')
    }
  }, [designs.length, removeDesign])

  const networkNodes = nodes.filter((n) => n.data.type !== 'groupRect' && n.data.type !== 'text')
  const onlineCount = networkNodes.filter((n) => n.data.status === 'online').length
  const offlineCount = networkNodes.filter((n) => n.data.status === 'offline').length

  const handleScan = useCallback(() => {
    onScan()
  }, [onScan])

  return (
    <aside
      className="flex flex-col border-r border-border bg-popover transition-all duration-200 relative shrink-0"
      style={{ width: collapsed ? 48 : 220 }}
    >
      {/* Toggle */}
      <button
        onClick={() => setCollapsed((c) => !c)}
        className="absolute -right-3 top-6 z-10 flex items-center justify-center w-6 h-6 rounded-full border border-border bg-secondary text-muted-foreground hover:text-foreground transition-colors"
      >
        {collapsed ? <ChevronRight size={12} /> : <ChevronLeft size={12} />}
      </button>

      {/* Logo */}
      <div className="flex items-center px-3 py-4 border-b border-border overflow-hidden">
        <Logo size={28} showText={!collapsed} />
      </div>

      {/* Design (canvas) switcher */}
      {!collapsed && designs.length > 0 && (
        <div className="px-2 pt-2 pb-1 border-b border-border relative">
          <button
            onClick={() => setDesignSwitcherOpen((o) => !o)}
            className="flex items-center gap-2 w-full px-2 py-1.5 rounded-md text-xs font-medium bg-secondary border border-border hover:border-border transition-colors cursor-pointer"
          >
            {activeDesignId ? (() => {
              const active = designs.find((d) => d.id === activeDesignId)
              const Icon = resolveDesignIcon(active?.icon)
              return <><Icon size={14} className="shrink-0 text-primary" /><span className="truncate text-foreground">{active?.name ?? 'Select Canvas'}</span></>
            })() : <span className="text-muted-foreground">Select Canvas</span>}
          </button>
          {designSwitcherOpen && (
            <>
              {/* Overlay to close */}
              <div className="fixed inset-0 z-40" onClick={() => setDesignSwitcherOpen(false)} />
              <div className="absolute left-2 right-2 top-full mt-1 z-50 bg-secondary border border-border rounded-md shadow-xl overflow-hidden">
                {designs.map((d, index) => {
                  const Icon = resolveDesignIcon(d.icon)
                  const isActive = d.id === activeDesignId
                  return (
                    <div
                      key={d.id}
                      className={`group relative flex items-center transition-colors ${
                        isActive ? 'bg-primary/10 text-primary' : 'text-muted-foreground hover:bg-border'
                      }`}
                    >
                      <button
                        onClick={() => { setActiveDesign(d.id); setDesignSwitcherOpen(false) }}
                        className="flex items-center gap-2 flex-1 min-w-0 px-3 py-2 text-xs cursor-pointer hover:text-foreground"
                      >
                        <Icon size={14} className="shrink-0" />
                        <span className="truncate">{d.name}</span>
                      </button>
                      {/* Overlaid, not in the flow: hidden actions must not eat the name's width. */}
                      <div
                        data-testid="design-row-actions"
                        className="absolute inset-y-0 right-0 flex items-center bg-border pl-1 opacity-0 pointer-events-none group-hover:opacity-100 group-hover:pointer-events-auto group-focus-within:opacity-100 group-focus-within:pointer-events-auto transition-opacity"
                      >
                        <button
                          aria-label={`Move ${d.name} up`}
                          title="Move up"
                          disabled={index === 0}
                          onClick={() => handleDesignMove(index, -1)}
                          className="shrink-0 p-1 text-muted-foreground hover:text-foreground cursor-pointer disabled:opacity-0 disabled:cursor-default"
                        >
                          <ChevronUp size={12} />
                        </button>
                        <button
                          aria-label={`Move ${d.name} down`}
                          title="Move down"
                          disabled={index === designs.length - 1}
                          onClick={() => handleDesignMove(index, 1)}
                          className="shrink-0 p-1 text-muted-foreground hover:text-foreground cursor-pointer disabled:opacity-0 disabled:cursor-default"
                        >
                          <ChevronDown size={12} />
                        </button>
                        <button
                          aria-label={`Edit ${d.name}`}
                          title="Edit canvas"
                          onClick={() => { openDesignModal({ mode: 'edit', design: d }); setDesignSwitcherOpen(false) }}
                          className="shrink-0 p-1.5 text-muted-foreground hover:text-foreground cursor-pointer"
                        >
                          <Pencil size={12} />
                        </button>
                        <button
                          aria-label={`Delete ${d.name}`}
                          title="Delete canvas"
                          disabled={designs.length <= 1}
                          onClick={() => handleDesignDelete(d)}
                          className="shrink-0 p-1.5 pr-2 text-muted-foreground hover:text-destructive cursor-pointer disabled:opacity-0"
                        >
                          <Trash2 size={12} />
                        </button>
                      </div>
                    </div>
                  )
                })}
                <div className="border-t border-border" />
                <button
                  onClick={() => { openDesignModal({ mode: 'create' }); setDesignSwitcherOpen(false) }}
                  className="flex items-center gap-2 w-full px-3 py-2 text-xs text-primary hover:bg-primary/10 transition-colors cursor-pointer"
                >
                  <PlusCircle size={14} />
                  <span>New Canvas</span>
                </button>
              </div>
            </>
          )}
        </div>
      )}

      {/* Views */}
      <nav className="flex flex-col gap-0.5 p-2">
        {VIEWS.map(({ id, icon: Icon, label }) => (
          <SidebarItem
            key={id}
            icon={id === 'canvas' && isRack ? Rows3 : Icon}
            label={id === 'canvas' && isRack ? 'Rack view' : label}
            collapsed={collapsed}
            active={activeView === id}
            onClick={() => {
              onClearForceView?.()
              if (id === 'pending') {
                setPendingModalStatus('pending')
                setPendingModalOpen(true)
                return
              }
              if (id === 'hidden') {
                setPendingModalStatus('hidden')
                setPendingModalOpen(true)
                return
              }
              if (id === 'history') {
                setScanHistoryOpen(true)
                return
              }
              if (id === 'documentation') {
                void openDocumentation()
                return
              }
              setAppView('canvas')
              setActiveView(id)
            }}
          />
        ))}
      </nav>

      {/* Spacer — pending / hidden / history all open in modals. On a rack
          canvas the accessory tray takes the space: it scrolls, everything
          else stays pinned. */}
      {isRack && !inDocs && !collapsed ? <AccessoryTray /> : !collapsed && <div className="flex-1" />}

      {/* Stats footer — and below it the canvas actions, which act on a canvas
          Documentation does not show. */}
      {!collapsed && !inDocs && isRack && <RackStats />}
      {!collapsed && !inDocs && !isRack && (
        <div className="px-3 py-2 border-t border-border text-xs text-muted-foreground space-y-0.5">
          <div className="flex justify-between">
            <span>Total</span>
            <span className="text-foreground font-mono">{networkNodes.length}</span>
          </div>
          <div className="flex justify-between">
            <span className="text-success">Online</span>
            <span className="font-mono text-success">{onlineCount}</span>
          </div>
          <div className="flex justify-between">
            <span className="text-destructive">Offline</span>
            <span className="font-mono text-destructive">{offlineCount}</span>
          </div>
        </div>
      )}

      {/* Actions */}
      {!inDocs && (
      <div className="flex flex-col gap-0.5 p-2 border-t border-border">
        {isRack ? (
          <SidebarItem icon={Plus} label="Add Device" collapsed={collapsed} onClick={() => openDeviceEditor()} />
        ) : (
          <>
            <SidebarItem icon={Plus} label="Add Node" collapsed={collapsed} onClick={onAddNode} />
            <SidebarItem icon={Square} label="Add Zone" collapsed={collapsed} onClick={onAddGroupRect} />
            <SidebarItem icon={Type} label="Add Text" collapsed={collapsed} onClick={onAddText} />
            {!STANDALONE && <SidebarItem icon={ScanLine} label="Scan Network" collapsed={collapsed} onClick={handleScan} />}
            {/* One entry for every import source (homelable #505) — the list
                grows with each integration and near-identical links crowd the rail. */}
            <SidebarItem icon={Download} label="Import from…" collapsed={collapsed} onClick={() => setImportPickerOpen(true)} />
            {!STANDALONE && <SidebarItem icon={Map} label="Add Floorplan" collapsed={collapsed} onClick={openFloorPlan} />}
            <SidebarItem
              icon={hideIp ? EyeOff : Eye}
              label={hideIp ? 'Show IPs' : 'Hide IPs'}
              collapsed={collapsed}
              onClick={toggleHideIp}
              active={hideIp}
            />
          </>
        )}
        <SidebarItem
          icon={Save}
          label={isRack ? 'Save Rack' : 'Save Canvas'}
          collapsed={collapsed}
          onClick={() => onSave()}
          badge={hasUnsavedChanges}
          accent
        />
      </div>
      )}

      {!collapsed && <VersionBadge />}

      <ImportSourceModal
        open={importPickerOpen}
        onClose={() => setImportPickerOpen(false)}
        sources={IMPORT_SOURCES}
        onPick={(source) => {
          setImportPickerOpen(false)
          if (source === 'zigbee') setZigbeeOpen(true)
          else if (source === 'zwave') setZwaveOpen(true)
          else if (source === 'proxmox') setProxmoxOpen(true)
          else setUnifiOpen(true)
        }}
      />
      <ZigbeeImportModal
        open={zigbeeOpen}
        onClose={() => setZigbeeOpen(false)}
        onImported={() => {
          // Import runs in the background — surface it under Scan History
          // (running → done), mirroring the IP scan flow.
          setScanHistoryOpen(true)
        }}
      />
      <ZwaveImportModal
        open={zwaveOpen}
        onClose={() => setZwaveOpen(false)}
        onImported={() => {
          setScanHistoryOpen(true)
        }}
      />
      <ProxmoxImportModal
        open={proxmoxOpen}
        onClose={() => setProxmoxOpen(false)}
        onAddToCanvas={handleProxmoxAddToCanvas}
        onPendingImported={() => {
          // Background import — surface it under Scan History (running → done).
          setScanHistoryOpen(true)
        }}
      />
      <UnifiImportModal
        open={unifiOpen}
        onClose={() => setUnifiOpen(false)}
        onImported={() => {
          // Background import — surface it under Scan History (running → done).
          setScanHistoryOpen(true)
        }}
      />
      <PendingDevicesModal
        open={pendingModalOpen}
        onClose={() => setPendingModalOpen(false)}
        highlightId={highlightPendingId}
        initialStatus={pendingModalStatus}
        onOpenDocumentation={
          STANDALONE
            ? undefined
            : (deviceId, label) => {
                setPendingModalOpen(false)
                void openDocumentationForDevice(deviceId, label)
              }
        }
      />
      <ScanHistoryModal
        open={scanHistoryOpen}
        onClose={() => setScanHistoryOpen(false)}
      />

      <DesignModal
        key={`${designModal?.mode === 'edit' ? designModal.design?.id : 'create'}-${openSeq}`}
        open={!!designModal}
        onClose={() => setDesignModal(null)}
        onSubmit={handleDesignSubmit}
        initial={designModal?.mode === 'edit' && designModal.design
          ? { name: designModal.design.name, icon: designModal.design.icon ?? DEFAULT_DESIGN_ICON }
          : undefined}
        title={designModal?.mode === 'edit' ? 'Edit Canvas' : 'New Canvas'}
        submitLabel={designModal?.mode === 'edit' ? 'Save' : 'Create'}
        sourceDesigns={designModal?.mode === 'create' ? designs : []}
        // A rack canvas has no floor plan to lay under it.
        showFloorMap={!STANDALONE && isActiveEdit && !isRack}
        initialFloorMap={!STANDALONE && isActiveEdit ? floorMap : null}
        onUploadImage={handleUploadImage}
      />
    </aside>
  )
}

/** Rack equivalent of the node stats footer: capacity rather than reachability. */
function RackStats() {
  const racks = useRackStore((s) => s.racks)
  const devices = useRackStore((s) => s.devices)
  const cables = useRackStore((s) => s.cables)

  const free = racks.reduce((sum, rack) => sum + freeUnits(rack, devices), 0)
  const total = racks.reduce((sum, rack) => sum + rack.uHeight, 0)

  return (
    <div className="px-3 py-2 border-t border-border text-xs text-muted-foreground space-y-0.5">
      <div className="flex justify-between">
        <span>Racks</span>
        <span className="text-foreground font-mono">{racks.length}</span>
      </div>
      <div className="flex justify-between">
        <span>Mounted</span>
        <span className="text-foreground font-mono">{devices.length}</span>
      </div>
      <div className="flex justify-between">
        <span>Cables</span>
        <span className="text-foreground font-mono">{cables.length}</span>
      </div>
      <div className="flex justify-between">
        <span className="text-success">Free</span>
        <span className="font-mono text-success">{free}U / {total}U</span>
      </div>
    </div>
  )
}

function VersionBadge() {
  const current = __APP_VERSION__
  const { latest, hasUpdate } = useLatestRelease(current)

  return (
    <div className="px-3 py-2 border-t border-border flex flex-col gap-1">
      <a
        href={`https://github.com/Pouzor/homelable-hacs/releases/tag/v${current}`}
        target="_blank"
        rel="noopener noreferrer"
        className="font-mono text-[11px] text-muted-foreground hover:text-foreground transition-colors"
      >
        v{current}
      </a>
      {hasUpdate && latest && (
        <a
          href={latest.url.startsWith('https://') ? latest.url : '#'}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-medium bg-warning/15 text-warning border border-warning/30 hover:bg-warning/25 transition-colors self-start"
        >
          ↑ v{latest.version} available
        </a>
      )}
    </div>
  )
}


interface SidebarItemProps {
  icon: React.ElementType
  label: string
  collapsed: boolean
  active?: boolean
  badge?: boolean
  accent?: boolean
  onClick?: () => void
}

function SidebarItem({ icon: Icon, label, collapsed, active, badge, accent, onClick }: SidebarItemProps) {
  const btn = (
    <button
      onClick={onClick}
      className={`relative flex items-center gap-2 w-full px-2 py-1.5 rounded-md text-sm transition-colors cursor-pointer ${
        active
          ? 'bg-primary/10 text-primary'
          : accent
          ? 'text-primary hover:bg-primary/10'
          : 'text-muted-foreground hover:text-foreground hover:bg-secondary'
      }`}
    >
      <Icon size={16} className="shrink-0" />
      {!collapsed && <span className="truncate">{label}</span>}
      {badge && (
        <span className="absolute top-1 right-1 w-1.5 h-1.5 rounded-full bg-warning" />
      )}
    </button>
  )

  if (collapsed) {
    return (
      <Tooltip>
        <TooltipTrigger>{btn}</TooltipTrigger>
        <TooltipContent side="right">{label}</TooltipContent>
      </Tooltip>
    )
  }

  return btn
}
