import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { Sidebar } from '../Sidebar'
import { useCanvasStore } from '@/stores/canvasStore'
import { useDesignStore } from '@/stores/designStore'
import { useRackStore } from '@/rack/store'
import { useUiStore } from '@/stores/uiStore'
import type { Node } from '@xyflow/react'
import type { Design, NodeData } from '@/types'

// ── Mocks ────────────────────────────────────────────────────────────────────

vi.mock('@/stores/canvasStore')

const mockBulkApprove = vi.fn()
const mockBulkHide = vi.fn()

vi.mock('@/api/client', () => ({
  scanApi: {
    trigger: vi.fn().mockResolvedValue({}),
    pending: vi.fn().mockResolvedValue({ data: [] }),
    hidden: vi.fn().mockResolvedValue({ data: [] }),
    runs: vi.fn().mockResolvedValue({ data: [] }),
    stop: vi.fn().mockResolvedValue({}),
    clearPending: vi.fn().mockResolvedValue({}),
    approve: vi.fn().mockResolvedValue({ data: { approved: true, node_id: 'new-node-1' } }),
    hide: vi.fn().mockResolvedValue({ data: { hidden: true } }),
    ignore: vi.fn().mockResolvedValue({ data: { ignored: true } }),
    bulkApprove: (...args: unknown[]) => mockBulkApprove(...args),
    bulkHide: (...args: unknown[]) => mockBulkHide(...args),
  },
  subscribeScan: vi.fn().mockResolvedValue(() => {}),
  designsApi: {
    reorder: vi.fn().mockResolvedValue({}),
  },
}))

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

vi.mock('@/components/ui/Logo', () => ({
  Logo: ({ showText }: { showText: boolean }) => (
    <div data-testid="logo" data-show-text={showText} />
  ),
}))

vi.mock('@/components/ui/tooltip', () => ({
  Tooltip: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  TooltipTrigger: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  TooltipContent: () => null,
}))

vi.mock('@/components/modals/PendingDeviceModal', () => ({
  PendingDeviceModal: () => null,
}))

// Replace heavy modal subtrees with stubs that just announce open/closed state.
vi.mock('@/components/modals/PendingDevicesModal', () => ({
  PendingDevicesModal: ({ open, initialStatus }: { open: boolean; initialStatus?: string }) =>
    open ? <div data-testid="pending-devices-modal" data-initial-status={initialStatus ?? 'pending'} /> : null,
}))

vi.mock('@/components/zigbee/ZigbeeImportModal', () => ({
  ZigbeeImportModal: ({ open }: { open: boolean }) =>
    open ? <div data-testid="zigbee-import-modal" /> : null,
}))

vi.mock('@/components/zwave/ZwaveImportModal', () => ({
  ZwaveImportModal: ({ open }: { open: boolean }) =>
    open ? <div data-testid="zwave-import-modal" /> : null,
}))

vi.mock('@/components/proxmox/ProxmoxImportModal', () => ({
  ProxmoxImportModal: ({ open }: { open: boolean }) =>
    open ? <div data-testid="proxmox-import-modal" /> : null,
}))

vi.mock('@/components/unifi/UnifiImportModal', () => ({
  UnifiImportModal: ({ open }: { open: boolean }) =>
    open ? <div data-testid="unifi-import-modal" /> : null,
}))

// ── Helpers ───────────────────────────────────────────────────────────────────

const makeNode = (id: string, status: NodeData['status'], type: NodeData['type'] = 'server'): Node<NodeData> => ({
  id,
  type,
  position: { x: 0, y: 0 },
  data: { label: id, type, status, services: [] },
})

const mockToggleHideIp = vi.fn()

function mockStore(overrides: Partial<ReturnType<typeof useCanvasStore>> = {}) {
  vi.mocked(useCanvasStore).mockReturnValue({
    nodes: [],
    hasUnsavedChanges: false,
    hideIp: false,
    toggleHideIp: mockToggleHideIp,
    addNode: vi.fn(),
    scanEventTs: 0,
    ...overrides,
  } as ReturnType<typeof useCanvasStore>)
}

const defaultProps = {
  onAddNode: vi.fn(),
  onAddGroupRect: vi.fn(),
  onScan: vi.fn(),
  onSave: vi.fn(),
  onNodeApproved: vi.fn(),
}

// ── Tests ─────────────────────────────────────────────────────────────────────

describe('Sidebar', () => {
  beforeEach(() => {
    mockStore()
    vi.clearAllMocks()
  })

  // ── Render ─────────────────────────────────────────────────────────────────

  it('renders logo and nav items', () => {
    render(<Sidebar {...defaultProps} />)
    expect(screen.getByTestId('logo')).toBeInTheDocument()
    expect(screen.getByText('Add Node')).toBeInTheDocument()
    expect(screen.getByText('Save Canvas')).toBeInTheDocument()
    expect(screen.getByText('Scan Network')).toBeInTheDocument()
  })

  it('opens the active canvas Edit modal with the floor plan section on Add Floorplan', () => {
    const active: Design = {
      id: 'd1', name: 'Home', icon: 'dashboard', design_type: 'network',
      created_at: '', updated_at: '',
    }
    useDesignStore.setState({ designs: [active], activeDesignId: 'd1' })
    render(<Sidebar {...defaultProps} />)
    fireEvent.click(screen.getByText('Add Floorplan'))
    expect(screen.getByText('Edit Canvas')).toBeInTheDocument()
    expect(screen.getByText('Floor Plan')).toBeInTheDocument()
    useDesignStore.setState({ designs: [], activeDesignId: null })
  })

  it('calls onSave with no arguments when Save Canvas is clicked', () => {
    // Regression: passing the click event leaks it as handleSave's
    // designIdOverride, so the save lands under the wrong design id.
    const onSave = vi.fn()
    render(<Sidebar {...defaultProps} onSave={onSave} />)
    fireEvent.click(screen.getByText('Save Canvas'))
    expect(onSave).toHaveBeenCalledTimes(1)
    expect(onSave).toHaveBeenCalledWith()
  })

  it('shows all view nav items', () => {
    render(<Sidebar {...defaultProps} />)
    expect(screen.getByText('Canvas')).toBeInTheDocument()
    expect(screen.getByText('Device Inventory')).toBeInTheDocument()
    expect(screen.getByText('Hidden Devices')).toBeInTheDocument()
    expect(screen.getByText('Scan History')).toBeInTheDocument()
  })

  // ── Stats ──────────────────────────────────────────────────────────────────

  it('displays total / online / offline counts from store', () => {
    mockStore({
      nodes: [
        makeNode('n1', 'online'),
        makeNode('n2', 'online'),
        makeNode('n3', 'offline'),
        makeNode('n4', 'unknown'),
      ],
    })
    render(<Sidebar {...defaultProps} />)
    // Total (excludes groupRect)
    expect(screen.getByText('4')).toBeInTheDocument()
    // Online
    expect(screen.getByText('2')).toBeInTheDocument()
    // Offline
    expect(screen.getByText('1')).toBeInTheDocument()
  })

  it('excludes groupRect nodes from stats', () => {
    mockStore({
      nodes: [
        makeNode('n1', 'unknown'),  // 1 real node, not online/offline
        makeNode('zone', 'unknown', 'groupRect'),
      ],
    })
    render(<Sidebar {...defaultProps} />)
    // Total row shows 1 (groupRect excluded), online/offline both 0
    const totalRow = screen.getByText('Total').closest('div')!
    expect(totalRow).toHaveTextContent('1')
    expect(screen.getAllByText('0')).toHaveLength(2) // online=0, offline=0
  })

  // ── Collapse ───────────────────────────────────────────────────────────────

  it('collapses sidebar on toggle button click', () => {
    render(<Sidebar {...defaultProps} />)
    const aside = screen.getByRole('complementary')
    expect(aside).toHaveStyle({ width: '220px' })

    const toggle = aside.querySelector('button')!
    fireEvent.click(toggle)
    expect(aside).toHaveStyle({ width: '48px' })
  })

  it('hides label text when collapsed', () => {
    render(<Sidebar {...defaultProps} />)
    const aside = screen.getByRole('complementary')
    const toggle = aside.querySelector('button')!
    fireEvent.click(toggle)
    expect(screen.queryByText('Add Node')).not.toBeInTheDocument()
  })

  it('hides stats footer when collapsed', () => {
    render(<Sidebar {...defaultProps} />)
    expect(screen.getByText('Total')).toBeInTheDocument()
    const toggle = screen.getByRole('complementary').querySelector('button')!
    fireEvent.click(toggle)
    expect(screen.queryByText('Total')).not.toBeInTheDocument()
  })

  it('shows logo with showText=false when collapsed', () => {
    render(<Sidebar {...defaultProps} />)
    const logo = screen.getByTestId('logo')
    expect(logo).toHaveAttribute('data-show-text', 'true')
    const toggle = screen.getByRole('complementary').querySelector('button')!
    fireEvent.click(toggle)
    expect(logo).toHaveAttribute('data-show-text', 'false')
  })

  // ── Action callbacks ───────────────────────────────────────────────────────

  it('calls onAddNode when Add Node is clicked', () => {
    render(<Sidebar {...defaultProps} />)
    fireEvent.click(screen.getByText('Add Node'))
    expect(defaultProps.onAddNode).toHaveBeenCalledOnce()
  })

  it('calls onAddGroupRect when Add Zone is clicked', () => {
    render(<Sidebar {...defaultProps} />)
    fireEvent.click(screen.getByText('Add Zone'))
    expect(defaultProps.onAddGroupRect).toHaveBeenCalledOnce()
  })

  it('calls onSave when Save Canvas is clicked', () => {
    render(<Sidebar {...defaultProps} />)
    fireEvent.click(screen.getByText('Save Canvas'))
    expect(defaultProps.onSave).toHaveBeenCalledOnce()
  })

  it('calls toggleHideIp when Hide IPs is clicked', () => {
    render(<Sidebar {...defaultProps} />)
    fireEvent.click(screen.getByText('Hide IPs'))
    expect(mockToggleHideIp).toHaveBeenCalledOnce()
  })

  it('shows Show IPs label when hideIp is true', () => {
    mockStore({ hideIp: true })
    render(<Sidebar {...defaultProps} />)
    expect(screen.getByText('Show IPs')).toBeInTheDocument()
  })

  // ── Unsaved changes badge ──────────────────────────────────────────────────

  it('shows unsaved badge dot on Save Canvas when hasUnsavedChanges', () => {
    mockStore({ hasUnsavedChanges: true })
    render(<Sidebar {...defaultProps} />)
    // The badge is a span sibling of the Save Canvas button icon
    const saveBtn = screen.getByText('Save Canvas').closest('button')!
    const badge = saveBtn.querySelector('span.rounded-full')
    expect(badge).toBeInTheDocument()
  })

  it('does not show unsaved badge when no changes', () => {
    mockStore({ hasUnsavedChanges: false })
    render(<Sidebar {...defaultProps} />)
    const saveBtn = screen.getByText('Save Canvas').closest('button')!
    const badge = saveBtn.querySelector('span.rounded-full')
    expect(badge).not.toBeInTheDocument()
  })

  // ── Scan action ────────────────────────────────────────────────────────────

  it('calls onScan prop when Scan Network is clicked (scan trigger moved to ScanConfigModal)', () => {
    render(<Sidebar {...defaultProps} />)
    fireEvent.click(screen.getByText('Scan Network'))
    expect(defaultProps.onScan).toHaveBeenCalledOnce()
  })

  // ── Navigation ─────────────────────────────────────────────────────────────

  it('opens PendingDevicesModal with status=pending when Device Inventory nav item is clicked', async () => {
    render(<Sidebar {...defaultProps} />)
    fireEvent.click(screen.getByText('Device Inventory'))
    await waitFor(() => {
      const modal = screen.getByTestId('pending-devices-modal')
      expect(modal).toBeInTheDocument()
      expect(modal).toHaveAttribute('data-initial-status', 'pending')
    })
  })

  it('opens PendingDevicesModal with status=hidden when Hidden Devices nav item is clicked', async () => {
    render(<Sidebar {...defaultProps} />)
    fireEvent.click(screen.getByText('Hidden Devices'))
    await waitFor(() => {
      const modal = screen.getByTestId('pending-devices-modal')
      expect(modal).toBeInTheDocument()
      expect(modal).toHaveAttribute('data-initial-status', 'hidden')
    })
  })

  it('shows History panel when Scan History nav item is clicked', async () => {
    render(<Sidebar {...defaultProps} />)
    fireEvent.click(screen.getByText('Scan History'))
    await waitFor(() => expect(screen.getByText('No scans yet')).toBeInTheDocument())
  })

  it('gathers every import behind one Import from… entry', () => {
    render(<Sidebar {...defaultProps} />)
    expect(screen.getByText('Import from…')).toBeInTheDocument()
    for (const old of ['Import Zigbee', 'Import Z-Wave', 'Import Proxmox']) {
      expect(screen.queryByText(old)).not.toBeInTheDocument()
    }
  })

  it.each([
    ['Zigbee', 'zigbee-import-modal'],
    ['Z-Wave JS', 'zwave-import-modal'],
    ['Proxmox VE', 'proxmox-import-modal'],
    ['UniFi', 'unifi-import-modal'],
  ])('opens the %s import from the picker', async (label, testId) => {
    render(<Sidebar {...defaultProps} />)
    fireEvent.click(screen.getByText('Import from…'))
    fireEvent.click(await screen.findByLabelText(`Import from ${label}`))
    await waitFor(() => expect(screen.getByTestId(testId)).toBeInTheDocument())
    // The picker closes once a source is chosen.
    expect(screen.queryByText('Import from…', { selector: 'h2' })).not.toBeInTheDocument()
  })

})

// ── Canvas order ──────────────────────────────────────────────────────

describe('Sidebar — canvas order', () => {
  const d = (id: string, name: string): Design => ({
    id, name, design_type: 'network', icon: null,
    created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z',
  })

  beforeEach(async () => {
    mockStore()
    vi.clearAllMocks()
    const { useDesignStore } = await import('@/stores/designStore')
    useDesignStore.setState({
      designs: [d('a', 'Alpha'), d('b', 'Bravo'), d('c', 'Charlie')],
      activeDesignId: 'a',
      loaded: true,
    })
  })

  const order = async () => {
    const { useDesignStore } = await import('@/stores/designStore')
    return useDesignStore.getState().designs.map((x) => x.id)
  }

  it('disables Move up on the first canvas and Move down on the last', () => {
    render(<Sidebar {...defaultProps} />)
    fireEvent.click(screen.getByText('Alpha'))
    expect(screen.getByLabelText('Move Alpha up')).toBeDisabled()
    expect(screen.getByLabelText('Move Alpha down')).toBeEnabled()
    expect(screen.getByLabelText('Move Charlie up')).toBeEnabled()
    expect(screen.getByLabelText('Move Charlie down')).toBeDisabled()
  })

  it('moves a canvas and saves the whole order, keeping the switcher open', async () => {
    const { designsApi } = await import('@/api/client')
    render(<Sidebar {...defaultProps} />)
    fireEvent.click(screen.getByText('Alpha'))
    fireEvent.click(screen.getByLabelText('Move Alpha down'))
    expect(await order()).toEqual(['b', 'a', 'c'])
    expect(designsApi.reorder).toHaveBeenCalledWith(['b', 'a', 'c'])
    fireEvent.click(screen.getByLabelText('Move Charlie up'))
    expect(await order()).toEqual(['b', 'c', 'a'])
    expect(designsApi.reorder).toHaveBeenLastCalledWith(['b', 'c', 'a'])
  })

  it('rolls the order back and warns when the save fails', async () => {
    const { designsApi } = await import('@/api/client')
    const { toast } = await import('sonner')
    vi.mocked(designsApi.reorder).mockRejectedValueOnce(new Error('boom'))
    render(<Sidebar {...defaultProps} />)
    fireEvent.click(screen.getByText('Alpha'))
    fireEvent.click(screen.getByLabelText('Move Bravo up'))
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Failed to reorder canvases'))
    expect(await order()).toEqual(['a', 'b', 'c'])
  })

  // Regression: in-flow (opacity-0) row actions reserved their width and truncated names.
  it('overlays the row actions so they never take width from the canvas name', () => {
    render(<Sidebar {...defaultProps} />)
    fireEvent.click(screen.getByText('Alpha'))
    const actions = screen.getAllByTestId('design-row-actions')
    expect(actions).toHaveLength(3)
    for (const el of actions) {
      expect(el).toHaveClass('absolute', 'opacity-0', 'pointer-events-none', 'group-hover:opacity-100')
      expect(el.parentElement).toHaveClass('relative')
    }
    expect(screen.getByLabelText('Move Alpha down').closest('[data-testid="design-row-actions"]')).not.toBeNull()
    expect(screen.getByLabelText('Delete Alpha').closest('[data-testid="design-row-actions"]')).not.toBeNull()
  })
})

// PendingDevicesPanel inline view + its live-scan-stream subscription were
// removed in favour of PendingDevicesModal. Coverage for batch select +
// live updates belongs in tests targeting PendingDevicesModal directly
// (tracked as a follow-up, see PR description).

describe('Sidebar — rack canvas', () => {
  const rackDesign: Design = {
    id: 'r1', name: 'Lab rack', icon: 'server', design_type: 'rack',
    created_at: '', updated_at: '',
  }

  beforeEach(() => {
    mockStore()
    vi.clearAllMocks()
    useRackStore.getState().reset()
    useDesignStore.setState({ designs: [rackDesign], activeDesignId: 'r1', activeDesignType: 'rack' })
  })

  afterEach(() => {
    useDesignStore.setState({ designs: [], activeDesignId: null, activeDesignType: null })
    useRackStore.getState().reset()
  })

  it('swaps the canvas actions for the rack ones', () => {
    render(<Sidebar {...defaultProps} />)
    expect(screen.getByText('Add Device')).toBeInTheDocument()
    expect(screen.getByText('Save Rack')).toBeInTheDocument()
    expect(screen.getByText('Rack view')).toBeInTheDocument()
    expect(screen.queryByText('Add Node')).not.toBeInTheDocument()
    expect(screen.queryByText('Scan Network')).not.toBeInTheDocument()
    expect(screen.queryByText('Add Floorplan')).not.toBeInTheDocument()
  })

  it('opens the rack device editor from Add Device', () => {
    render(<Sidebar {...defaultProps} />)
    fireEvent.click(screen.getByText('Add Device'))
    expect(useRackStore.getState().deviceEditor).toEqual({ deviceId: null })
  })

  it('shows the accessory tray and rack capacity', () => {
    useRackStore.getState().addRack({ uHeight: 12 })
    render(<Sidebar {...defaultProps} />)
    expect(screen.getByText('Accessories')).toBeInTheDocument()
    expect(screen.getByText('12U / 12U')).toBeInTheDocument()
  })

  it('badges Save from the rack store, not the logical canvas', () => {
    mockStore({ hasUnsavedChanges: true })
    const { rerender } = render(<Sidebar {...defaultProps} />)
    expect(screen.getByText('Save Rack').closest('button')?.querySelector('.rounded-full')).toBeNull()
    useRackStore.setState({ hasUnsavedChanges: true })
    rerender(<Sidebar {...defaultProps} />)
    expect(screen.getByText('Save Rack').closest('button')?.querySelector('.rounded-full')).not.toBeNull()
  })
})

describe('Sidebar — Documentation (homelable #418)', () => {
  beforeEach(() => {
    mockStore()
    vi.clearAllMocks()
    useUiStore.setState({ view: 'canvas' })
  })

  it('switches the panel to Documentation and back', () => {
    render(<Sidebar {...defaultProps} />)
    fireEvent.click(screen.getByText('Documentation'))
    expect(useUiStore.getState().view).toBe('documentation')
    fireEvent.click(screen.getByText('Canvas'))
    expect(useUiStore.getState().view).toBe('canvas')
  })

  it('hides the canvas actions while Documentation is showing', () => {
    useUiStore.setState({ view: 'documentation' })
    render(<Sidebar {...defaultProps} />)
    expect(screen.queryByText('Add Node')).not.toBeInTheDocument()
    expect(screen.queryByText('Save Canvas')).not.toBeInTheDocument()
    // The inventory is still one click away.
    expect(screen.getByText('Device Inventory')).toBeInTheDocument()
  })
})
