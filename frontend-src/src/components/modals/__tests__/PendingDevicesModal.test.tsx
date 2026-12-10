import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react'
import { PendingDevicesModal } from '../PendingDevicesModal'

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), message: vi.fn(), info: vi.fn() } }))

const { mockSetSelectedNode, mockAddNode } = vi.hoisted(() => ({
  mockSetSelectedNode: vi.fn(),
  mockAddNode: vi.fn(),
}))
vi.mock('@/stores/canvasStore', () => {
  const state = { addNode: mockAddNode, scanEventTs: 0, setSelectedNode: mockSetSelectedNode }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const useCanvasStore: any = (sel?: any) => (sel ? sel(state) : state)
  useCanvasStore.setState = vi.fn()
  useCanvasStore.getState = () => state
  return { useCanvasStore }
})
vi.mock('@/stores/designStore', () => ({
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  useDesignStore: (sel: any) => sel({ activeDesignId: 'd1' }),
}))
vi.mock('@/utils/zigbeeProperties', () => ({
  buildZigbeeProperties: () => [],
  isZigbeeType: (t: string) => t.startsWith('zigbee'),
}))
vi.mock('@/utils/zwaveProperties', () => ({
  buildZwaveProperties: () => [],
  isZwaveType: (t: string) => t.startsWith('zwave'),
}))
vi.mock('@/utils/macProperty', () => ({ buildMacProperty: () => [] }))

vi.mock('@/api/ha', () => ({
  scanApi: {
    pending: vi.fn(),
    hidden: vi.fn(),
    restore: vi.fn(),
    bulkRestore: vi.fn(),
    ignore: vi.fn(),
    clearPending: vi.fn(),
    approve: vi.fn(),
    hide: vi.fn(),
    bulkApprove: vi.fn(),
    bulkHide: vi.fn(),
  },
}))

import { scanApi } from '@/api/ha'
import { toast } from 'sonner'
const toastInfo = toast.info

const DEVICE_IP = {
  id: 'dev-a', ip: '10.0.0.5', mac: null, hostname: 'host-a', os: null,
  services: [{ port: 80, protocol: 'tcp', service_name: 'HTTP', category: 'web' }],
  suggested_type: 'server', status: 'pending', discovery_source: 'tcp',
  discovered_at: '2020-01-01T00:00:00Z',
}
const DEVICE_NOSVC = {
  id: 'dev-b', ip: '10.0.0.6', mac: null, hostname: 'host-b', os: null,
  services: [], suggested_type: 'iot', status: 'pending', discovery_source: 'tcp',
  discovered_at: '2020-01-01T00:00:00Z',
}

const DEVICE_ZWAVE = {
  id: 'dev-z', ip: null, mac: null, hostname: 'Z Sensor', os: null,
  ieee_address: 'zwave-0x1-3', vendor: 'Aeotec', model: 'MultiSensor',
  services: [], suggested_type: 'zwave_enddevice', status: 'pending',
  source: 'zwave', discovery_source: 'zwavejs2mqtt',
  discovered_at: '2020-01-01T00:00:00Z',
}

const DEVICE_RACK = {
  id: 'dev-rack', ip: null, mac: null, hostname: 'patch-house', os: null,
  services: [], suggested_type: 'patch_panel', status: 'pending',
  discovery_source: 'rack', discovery_sources: ['rack'],
  discovered_at: '2020-01-01T00:00:00Z',
}

const DEVICE_VM = {
  id: 'dev-vm', ip: '10.0.0.55', mac: null, hostname: 'web-vm', os: null,
  services: [], suggested_type: 'vm', status: 'pending', discovery_source: 'proxmox',
  discovered_at: '2020-01-01T00:00:00Z',
}

const baseProps = { open: true, onClose: vi.fn() }
const mockPending = vi.mocked(scanApi.pending)
const mockHidden = vi.mocked(scanApi.hidden)
const mockBulkApprove = vi.mocked(scanApi.bulkApprove)
const mockApprove = vi.mocked(scanApi.approve)
const mockToastInfo = vi.mocked(toastInfo)

describe('PendingDevicesModal — Device Inventory', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockPending.mockResolvedValue({ data: [DEVICE_IP, DEVICE_NOSVC] } as never)
    mockHidden.mockResolvedValue({ data: [] } as never)
  })

  it('titles the pending view "Device Inventory"', async () => {
    render(<PendingDevicesModal {...baseProps} />)
    await waitFor(() => expect(screen.getByTestId('pending-card-dev-a')).toBeInTheDocument())
    expect(screen.getByText('Device Inventory')).toBeInTheDocument()
  })

  it('shows "Hidden Devices" title in hidden mode', async () => {
    mockHidden.mockResolvedValue({ data: [{ ...DEVICE_IP, status: 'hidden' }] } as never)
    render(<PendingDevicesModal {...baseProps} initialStatus="hidden" />)
    await waitFor(() => expect(screen.getByTestId('pending-card-dev-a')).toBeInTheDocument())
    expect(screen.getByText('Hidden Devices')).toBeInTheDocument()
  })

  it('renders a corner canvas-count when canvas_count > 0 (plural)', async () => {
    mockPending.mockResolvedValue({ data: [{ ...DEVICE_IP, canvas_count: 2 }] } as never)
    render(<PendingDevicesModal {...baseProps} />)
    await waitFor(() => expect(screen.getByTestId('pending-card-dev-a')).toBeInTheDocument())
    expect(screen.getByLabelText('On 2 canvases')).toHaveTextContent('2')
  })

  it('uses singular "canvas" for a single canvas', async () => {
    mockPending.mockResolvedValue({ data: [{ ...DEVICE_IP, canvas_count: 1 }] } as never)
    render(<PendingDevicesModal {...baseProps} />)
    await waitFor(() => expect(screen.getByTestId('pending-card-dev-a')).toBeInTheDocument())
    expect(screen.getByLabelText('On 1 canvas')).toHaveTextContent('1')
  })

  it('does not render the canvas-count corner when canvas_count is 0', async () => {
    mockPending.mockResolvedValue({ data: [{ ...DEVICE_IP, canvas_count: 0 }] } as never)
    render(<PendingDevicesModal {...baseProps} />)
    await waitFor(() => expect(screen.getByTestId('pending-card-dev-a')).toBeInTheDocument())
    expect(screen.queryByLabelText(/On \d+ canvas/)).not.toBeInTheDocument()
  })

  it('colours the role badge with the node-type accent, not flat grey', async () => {
    mockPending.mockResolvedValue({ data: [DEVICE_ZWAVE] } as never)
    render(<PendingDevicesModal {...baseProps} />)
    const card = await waitFor(() => screen.getByTestId('pending-card-dev-z'))
    // zwave_enddevice accent from the default theme = #a855f7 (violet), applied
    // to both the text colour and a translucent background.
    const badge = within(card).getByText('zwave_enddevice')
    // Through badgeStyle(): the accent is mixed toward the interface
    // foreground (a no-op in dark looks, readable text in HA light mode).
    // jsdom may normalise #a855f7 to rgb(168, 85, 247) inside the color-mix().
    expect(badge.style.color).toMatch(/#a855f7|rgb\(168, 85, 247\)/)
    expect(badge.style.color).toContain('--badge-ink-mix')
    expect(badge.style.background).toMatch(/#a855f7|rgb\(168, 85, 247\)/)
    expect(badge.className).not.toContain('text-muted-foreground')
  })

  it('shows a "Discovered" fallback timestamp for a device not on any canvas', async () => {
    mockPending.mockResolvedValue({ data: [{ ...DEVICE_IP, canvas_count: 0 }] } as never)
    render(<PendingDevicesModal {...baseProps} />)
    const card = await waitFor(() => screen.getByTestId('pending-card-dev-a'))
    expect(within(card).getByText('Discovered')).toBeInTheDocument()
    expect(within(card).queryByText('Scan')).not.toBeInTheDocument()
  })

  it('shows linked-node timestamps for a device on a canvas', async () => {
    mockPending.mockResolvedValue({
      data: [{
        ...DEVICE_IP,
        canvas_count: 1,
        node_created_at: '2026-01-02T10:00:00Z',
        node_last_scan: '2026-06-01T08:30:00Z',
        node_last_modified: '2026-06-20T12:00:00Z',
        node_last_seen: '2026-06-25T09:15:00Z',
      }],
    } as never)
    render(<PendingDevicesModal {...baseProps} />)
    const card = await waitFor(() => screen.getByTestId('pending-card-dev-a'))
    expect(within(card).getByText('Created')).toBeInTheDocument()
    expect(within(card).getByText('Scan')).toBeInTheDocument()
    expect(within(card).getByText('Modified')).toBeInTheDocument()
    expect(within(card).getByText('Seen')).toBeInTheDocument()
    // The discovery fallback is not shown once node timestamps exist.
    expect(within(card).queryByText('Discovered')).not.toBeInTheDocument()
  })

  it('filters to devices with detected services when "With services" is on', async () => {
    render(<PendingDevicesModal {...baseProps} />)
    await waitFor(() => expect(screen.getByTestId('pending-card-dev-b')).toBeInTheDocument())
    fireEvent.click(screen.getByRole('button', { name: /With services/ }))
    expect(screen.getByTestId('pending-card-dev-a')).toBeInTheDocument()
    expect(screen.queryByTestId('pending-card-dev-b')).not.toBeInTheDocument()
  })

  it('shows on-canvas devices by default and hides them when toggled off', async () => {
    mockPending.mockResolvedValue({
      data: [DEVICE_IP, { ...DEVICE_NOSVC, canvas_count: 1 }],
    } as never)
    render(<PendingDevicesModal {...baseProps} />)
    await waitFor(() => expect(screen.getByTestId('pending-card-dev-b')).toBeInTheDocument())
    expect(screen.getByTestId('pending-card-dev-a')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /Hide on-canvas/ }))
    expect(screen.queryByTestId('pending-card-dev-b')).not.toBeInTheDocument()
    expect(screen.getByTestId('pending-card-dev-a')).toBeInTheDocument()
  })

  it('filters to Z-Wave devices via the Z-Wave source filter', async () => {
    mockPending.mockResolvedValue({ data: [DEVICE_IP, DEVICE_ZWAVE] } as never)
    render(<PendingDevicesModal {...baseProps} />)
    await waitFor(() => expect(screen.getByTestId('pending-card-dev-z')).toBeInTheDocument())
    fireEvent.click(screen.getByRole('button', { name: 'Z-Wave' }))
    expect(screen.getByTestId('pending-card-dev-z')).toBeInTheDocument()
    expect(screen.queryByTestId('pending-card-dev-a')).not.toBeInTheDocument()
  })

  it('labels a Z-Wave device card with the Z-WAVE source chip', async () => {
    mockPending.mockResolvedValue({ data: [DEVICE_ZWAVE] } as never)
    render(<PendingDevicesModal {...baseProps} />)
    await waitFor(() => expect(screen.getByTestId('pending-card-dev-z')).toBeInTheDocument())
    expect(screen.getByText('Z-WAVE')).toBeInTheDocument()
  })

  it('keeps approved devices listed after bulk approve (reloads, not strips)', async () => {
    // After approve, pending() still returns the rows (now on-canvas w/ badge),
    // so stripping them locally made the inventory go blank until reopen.
    mockPending
      .mockResolvedValueOnce({ data: [DEVICE_IP, DEVICE_NOSVC] } as never)
      .mockResolvedValue({ data: [
        { ...DEVICE_IP, canvas_count: 1 },
        { ...DEVICE_NOSVC, canvas_count: 1 },
      ] } as never)
    mockBulkApprove.mockResolvedValue({ data: {
      approved: 2,
      device_ids: ['dev-a', 'dev-b'],
      node_ids: ['n-a', 'n-b'],
      edges: [],
      edges_created: 0,
    } } as never)
    render(<PendingDevicesModal {...baseProps} />)
    await waitFor(() => expect(screen.getByTestId('pending-card-dev-a')).toBeInTheDocument())
    fireEvent.click(screen.getByRole('button', { name: 'Select mode' }))
    fireEvent.click(screen.getByTestId('pending-card-dev-a'))
    fireEvent.click(screen.getByTestId('pending-card-dev-b'))
    fireEvent.click(screen.getByRole('button', { name: /Approve \(2\)/ }))
    await waitFor(() => expect(mockBulkApprove).toHaveBeenCalled())
    // Reloaded (initial + post-approve), so rows stay visible with a fresh
    // canvas_count instead of the list going empty.
    await waitFor(() => expect(mockPending).toHaveBeenCalledTimes(2))
    expect(screen.getByTestId('pending-card-dev-a')).toBeInTheDocument()
    expect(screen.getByTestId('pending-card-dev-b')).toBeInTheDocument()
  })

  it('bulk approve reports devices skipped as already on the canvas', async () => {
    mockBulkApprove.mockResolvedValue({ data: {
      approved: 1,
      device_ids: ['dev-b'],
      node_ids: ['n-b'],
      edges: [],
      edges_created: 0,
      skipped: ['dev-a'],
      skipped_devices: [
        { device_id: 'dev-a', label: 'host-a', match: 'ip', value: '10.0.0.5', existing_node_id: 'n-a' },
      ],
    } } as never)
    render(<PendingDevicesModal {...baseProps} />)
    await waitFor(() => expect(screen.getByTestId('pending-card-dev-a')).toBeInTheDocument())
    fireEvent.click(screen.getByRole('button', { name: 'Select mode' }))
    fireEvent.click(screen.getByTestId('pending-card-dev-a'))
    fireEvent.click(screen.getByTestId('pending-card-dev-b'))
    fireEvent.click(screen.getByRole('button', { name: /Approve \(2\)/ }))
    await waitFor(() =>
      expect(mockToastInfo).toHaveBeenCalledWith(
        expect.stringContaining('1 already on this canvas, skipped: host-a'),
        expect.anything(),
      ),
    )
  })
})

describe('PendingDevicesModal — duplicate approve prompt', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockPending.mockResolvedValue({ data: [DEVICE_IP] } as never)
    mockHidden.mockResolvedValue({ data: [] } as never)
  })

  const openDetailAndApprove = async () => {
    render(<PendingDevicesModal {...baseProps} />)
    await waitFor(() => expect(screen.getByTestId('pending-card-dev-a')).toBeInTheDocument())
    fireEvent.click(screen.getByTestId('pending-card-dev-a')) // open PendingDeviceModal
    fireEvent.click(await screen.findByRole('button', { name: /^Approve/ }))
  }

  const CONFLICT = {
    duplicate: true as const,
    existing_node_id: 'n-existing',
    existing_label: 'Existing Host',
    match: 'ip' as const,
    value: '10.0.0.5',
  }

  it('prompts instead of duplicating when the host is already on this design', async () => {
    mockApprove.mockResolvedValue({ data: { duplicate: CONFLICT } } as never)
    await openDetailAndApprove()
    await waitFor(() =>
      expect(screen.getByText('Device already on this canvas')).toBeInTheDocument(),
    )
    expect(screen.getByText('Existing Host')).toBeInTheDocument()
  })

  it('"Add duplicate anyway" retries the approve with force=true', async () => {
    mockApprove
      .mockResolvedValueOnce({ data: { duplicate: CONFLICT } } as never)
      .mockResolvedValueOnce({ data: { node_id: 'n-new', edges: [], edges_created: 0 } } as never)
    await openDetailAndApprove()
    fireEvent.click(await screen.findByRole('button', { name: /Add duplicate anyway/ }))
    await waitFor(() =>
      expect(mockApprove).toHaveBeenLastCalledWith(
        'dev-a',
        expect.objectContaining({ force: true }),
        'd1',
      ),
    )
  })

  it('"Go to existing node" selects it and closes', async () => {
    const onClose = vi.fn()
    mockApprove.mockResolvedValue({ data: { duplicate: CONFLICT } } as never)
    render(<PendingDevicesModal open onClose={onClose} />)
    await waitFor(() => expect(screen.getByTestId('pending-card-dev-a')).toBeInTheDocument())
    fireEvent.click(screen.getByTestId('pending-card-dev-a'))
    fireEvent.click(await screen.findByRole('button', { name: /^Approve/ }))
    fireEvent.click(await screen.findByRole('button', { name: /Go to existing node/ }))
    expect(mockSetSelectedNode).toHaveBeenCalledWith('n-existing')
    expect(onClose).toHaveBeenCalled()
  })
})

describe('PendingDevicesModal — preserves backend node properties (Proxmox)', () => {
  // A Proxmox guest carries hidden spec rows on the pending device; approve must
  // put them on the canvas node, not rebuild from scratch (which dropped them).
  const PROXMOX_DEVICE = {
    id: 'dev-px', ip: '192.168.1.112', mac: 'bc:24:11:4f:12:81', hostname: 'glpi',
    os: null, services: [], suggested_type: 'server', status: 'pending',
    discovery_source: 'proxmox', discovery_sources: ['proxmox'], source: 'proxmox',
    discovered_at: '2020-01-01T00:00:00Z',
    properties: [
      { key: 'VMID', value: '102', icon: null, visible: false },
      { key: 'Kind', value: 'LXC', icon: null, visible: false },
      { key: 'Source', value: 'Proxmox VE', icon: null, visible: false },
    ],
  }

  beforeEach(() => {
    vi.clearAllMocks()
    mockPending.mockResolvedValue({ data: [PROXMOX_DEVICE] } as never)
    mockHidden.mockResolvedValue({ data: [] } as never)
  })

  it('single approve carries the Proxmox spec rows onto the node', async () => {
    mockApprove.mockResolvedValue({ data: { node_id: 'n-px', edges: [], edges_created: 0 } } as never)
    render(<PendingDevicesModal {...baseProps} />)
    await waitFor(() => expect(screen.getByTestId('pending-card-dev-px')).toBeInTheDocument())
    fireEvent.click(screen.getByTestId('pending-card-dev-px'))
    fireEvent.click(await screen.findByRole('button', { name: /^Approve/ }))
    await waitFor(() => expect(mockAddNode).toHaveBeenCalled())
    const keys = (mockAddNode.mock.calls[0][0].data.properties as { key: string }[]).map((p) => p.key)
    expect(keys).toEqual(expect.arrayContaining(['VMID', 'Kind', 'Source']))
  })

  it('bulk approve carries the Proxmox spec rows onto each node', async () => {
    mockBulkApprove.mockResolvedValue({ data: {
      approved: 1, device_ids: ['dev-px'], node_ids: ['n-px'],
      edges: [], edges_created: 0, skipped: [], skipped_devices: [],
    } } as never)
    render(<PendingDevicesModal {...baseProps} />)
    await waitFor(() => expect(screen.getByTestId('pending-card-dev-px')).toBeInTheDocument())
    fireEvent.click(screen.getByRole('button', { name: 'Select mode' }))
    fireEvent.click(screen.getByTestId('pending-card-dev-px'))
    fireEvent.click(screen.getByRole('button', { name: /Approve \(1\)/ }))
    await waitFor(() => expect(mockAddNode).toHaveBeenCalled())
    const keys = (mockAddNode.mock.calls[0][0].data.properties as { key: string }[]).map((p) => p.key)
    expect(keys).toEqual(expect.arrayContaining(['VMID', 'Kind', 'Source']))
  })
})

// Gear created from a rack canvas lives in the same inventory (so it gets the
// search / filter / hide / delete tooling) but describes a mount, not a host.
describe('PendingDevicesModal — rack devices', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockPending.mockResolvedValue({ data: [DEVICE_IP, DEVICE_RACK] } as never)
    mockHidden.mockResolvedValue({ data: [] } as never)
  })

  it('filters them into their own section', async () => {
    render(<PendingDevicesModal {...baseProps} />)
    await waitFor(() => expect(screen.getByTestId('pending-card-dev-a')).toBeInTheDocument())
    fireEvent.click(screen.getByRole('button', { name: 'Rack devices' }))
    expect(screen.getByTestId('pending-card-dev-rack')).toBeInTheDocument()
    expect(screen.queryByTestId('pending-card-dev-a')).not.toBeInTheDocument()
  })

  it('offers no Approve on a rack device card', async () => {
    render(<PendingDevicesModal {...baseProps} />)
    await waitFor(() => expect(screen.getByTestId('pending-card-dev-rack')).toBeInTheDocument())
    fireEvent.click(screen.getByTestId('pending-card-dev-rack'))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Hide' })).toBeInTheDocument())
    expect(screen.queryByRole('button', { name: 'Approve' })).not.toBeInTheDocument()
    expect(mockApprove).not.toHaveBeenCalled()
  })

  it('drops them from a bulk approve and says how many', async () => {
    mockBulkApprove.mockResolvedValue({ data: {
      approved: 1, device_ids: ['dev-a'], node_ids: ['n-a'], edges: [], edges_created: 0,
    } } as never)
    render(<PendingDevicesModal {...baseProps} />)
    await waitFor(() => expect(screen.getByTestId('pending-card-dev-a')).toBeInTheDocument())
    fireEvent.click(screen.getByRole('button', { name: 'Select mode' }))
    fireEvent.click(screen.getByTestId('pending-card-dev-a'))
    fireEvent.click(screen.getByTestId('pending-card-dev-rack'))
    fireEvent.click(screen.getByRole('button', { name: /Approve \(2\)/ }))

    await waitFor(() => expect(mockBulkApprove).toHaveBeenCalled())
    expect(mockBulkApprove.mock.calls[0][0]).toEqual(['dev-a'])
    expect(toast.error).toHaveBeenCalledWith(expect.stringContaining('1 rack device'))
  })

  it('approves nothing when the whole selection is rack gear', async () => {
    render(<PendingDevicesModal {...baseProps} />)
    await waitFor(() => expect(screen.getByTestId('pending-card-dev-rack')).toBeInTheDocument())
    fireEvent.click(screen.getByRole('button', { name: 'Select mode' }))
    fireEvent.click(screen.getByTestId('pending-card-dev-rack'))
    fireEvent.click(screen.getByRole('button', { name: /Approve \(1\)/ }))
    await waitFor(() => expect(toast.error).toHaveBeenCalled())
    expect(mockBulkApprove).not.toHaveBeenCalled()
  })

  it('keeps rack gear in the rackable list — it is hardware', async () => {
    render(<PendingDevicesModal {...baseProps} initialRackableOnly />)
    await waitFor(() => expect(screen.getByTestId('pending-card-dev-rack')).toBeInTheDocument())
    expect(screen.getByTestId('pending-card-dev-a')).toBeInTheDocument()
  })
})

// The rack canvas opens this modal to pick a mount, so it needs a hardware
// filter and a way to hand one device back instead of approving it.
describe('PendingDevicesModal — rackable filter and picker mode', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockPending.mockResolvedValue({ data: [DEVICE_IP, DEVICE_VM] } as never)
    mockHidden.mockResolvedValue({ data: [] } as never)
  })

  it('drops virtual and mesh kinds when the filter is on', async () => {
    render(<PendingDevicesModal {...baseProps} />)
    await waitFor(() => expect(screen.getByTestId('pending-card-dev-vm')).toBeInTheDocument())
    fireEvent.click(screen.getByRole('button', { name: 'Rackable' }))
    expect(screen.getByTestId('pending-card-dev-a')).toBeInTheDocument()
    expect(screen.queryByTestId('pending-card-dev-vm')).not.toBeInTheDocument()
  })

  it('starts filtered when the caller asks for it', async () => {
    render(<PendingDevicesModal {...baseProps} initialRackableOnly />)
    await waitFor(() => expect(screen.getByTestId('pending-card-dev-a')).toBeInTheDocument())
    expect(screen.queryByTestId('pending-card-dev-vm')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Rackable' })).toHaveAttribute('aria-pressed', 'true')
  })

  it('re-arms the filter when reopened after the user turned it off', async () => {
    const { rerender } = render(<PendingDevicesModal {...baseProps} initialRackableOnly />)
    await waitFor(() => expect(screen.getByTestId('pending-card-dev-a')).toBeInTheDocument())
    fireEvent.click(screen.getByRole('button', { name: 'Rackable' }))
    expect(screen.getByTestId('pending-card-dev-vm')).toBeInTheDocument()

    rerender(<PendingDevicesModal {...baseProps} open={false} initialRackableOnly />)
    rerender(<PendingDevicesModal {...baseProps} initialRackableOnly />)
    await waitFor(() => expect(screen.getByTestId('pending-card-dev-a')).toBeInTheDocument())
    expect(screen.queryByTestId('pending-card-dev-vm')).not.toBeInTheDocument()
  })

  it('hands the card back instead of opening the approval modal', async () => {
    const onPick = vi.fn()
    render(<PendingDevicesModal {...baseProps} onPick={onPick} />)
    await waitFor(() => expect(screen.getByTestId('pending-card-dev-a')).toBeInTheDocument())
    fireEvent.click(screen.getByTestId('pending-card-dev-a'))
    expect(onPick).toHaveBeenCalledWith(expect.objectContaining({ id: 'dev-a' }))
    expect(screen.queryByRole('button', { name: 'Approve' })).not.toBeInTheDocument()
    expect(screen.getByText('Pick a Device')).toBeInTheDocument()
  })

  it('hides the bulk and clear controls a picker has no business offering', async () => {
    render(<PendingDevicesModal {...baseProps} onPick={vi.fn()} />)
    await waitFor(() => expect(screen.getByTestId('pending-card-dev-a')).toBeInTheDocument())
    expect(screen.queryByRole('button', { name: 'Select mode' })).not.toBeInTheDocument()
    expect(screen.queryByTitle(/Clear all pending/)).not.toBeInTheDocument()
    // …and the keyboard shortcut cannot bring select mode back either.
    fireEvent.keyDown(window, { key: 's' })
    expect(screen.queryByRole('button', { name: /Approve \(/ })).not.toBeInTheDocument()
  })
})

describe('PendingDevicesModal — shortcuts while typing (homelable #546)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockPending.mockResolvedValue({ data: [DEVICE_IP] } as never)
    mockHidden.mockResolvedValue({ data: [] } as never)
  })

  it('toggles select mode on "s" outside a field', async () => {
    render(<PendingDevicesModal {...baseProps} />)
    await screen.findByTestId('pending-card-dev-a')
    fireEvent.keyDown(document.body, { key: 's' })
    expect(screen.getByRole('button', { name: 'Exit select' })).toBeInTheDocument()
  })

  // The HA panel lives in a shadow root: the window listener sees the host as
  // `target`, so a tagName guard let "S" through and swallowed the keystroke.
  it('leaves "s" alone when typed in an input inside a shadow root', async () => {
    render(<PendingDevicesModal {...baseProps} />)
    await screen.findByTestId('pending-card-dev-a')
    const host = document.createElement('div')
    document.body.appendChild(host)
    const input = document.createElement('input')
    host.attachShadow({ mode: 'open' }).appendChild(input)

    const event = new KeyboardEvent('keydown', { key: 'S', bubbles: true, composed: true, cancelable: true })
    input.dispatchEvent(event)

    expect(event.defaultPrevented).toBe(false)
    expect(screen.getByRole('button', { name: 'Select mode' })).toBeInTheDocument()
    host.remove()
  })
})

describe('PendingDevicesModal — the inventory row owns the device (homelable #339)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockHidden.mockResolvedValue({ data: [] } as never)
  })

  it('shows the curated type and label over the discovery guess', async () => {
    mockPending.mockResolvedValue({
      data: [{ ...DEVICE_IP, label: 'Big NAS', type: 'nas', suggested_type: 'server' }],
    } as never)
    render(<PendingDevicesModal {...baseProps} />)
    const card = await screen.findByTestId('pending-card-dev-a')
    expect(within(card).getByText('Big NAS')).toBeInTheDocument()
    expect(within(card).getByText('nas')).toBeInTheDocument()
    expect(within(card).queryByText('server')).toBeNull()
  })

  it('filters on the Canvas source', async () => {
    mockPending.mockResolvedValue({
      data: [DEVICE_IP, { ...DEVICE_NOSVC, discovery_source: 'canvas', discovery_sources: ['canvas'] }],
    } as never)
    render(<PendingDevicesModal {...baseProps} />)
    await screen.findByTestId('pending-card-dev-a')
    fireEvent.click(screen.getByRole('button', { name: 'Canvas' }))
    await waitFor(() => expect(screen.queryByTestId('pending-card-dev-a')).toBeNull())
    expect(screen.getByTestId('pending-card-dev-b')).toBeInTheDocument()
  })

  it('links the approved node to its inventory row', async () => {
    mockPending.mockResolvedValue({ data: [DEVICE_IP] } as never)
    mockApprove.mockResolvedValue({
      data: { node_id: 'n-new', node: { id: 'n-new', type: 'server', data: {}, device_id: 'dev-a' }, edges: [], edges_created: 0 },
    } as never)
    render(<PendingDevicesModal {...baseProps} />)
    fireEvent.click(await screen.findByTestId('pending-card-dev-a'))
    fireEvent.click(await screen.findByRole('button', { name: /^Approve/ }))
    await waitFor(() => expect(mockAddNode).toHaveBeenCalled())
    expect(mockAddNode.mock.calls[0][0].data.device_id).toBe('dev-a')
  })

  it('explains why a device drawn on a canvas cannot be deleted', async () => {
    mockPending.mockResolvedValue({ data: [DEVICE_IP] } as never)
    vi.mocked(scanApi.ignore).mockRejectedValue({ code: 'in_use', message: 'drawn' })
    render(<PendingDevicesModal {...baseProps} />)
    fireEvent.click(await screen.findByTestId('pending-card-dev-a'))
    fireEvent.click(await screen.findByRole('button', { name: 'Delete' }))
    await waitFor(() =>
      expect(vi.mocked(toast.error)).toHaveBeenCalledWith(
        'This device is on a canvas — delete its node or hide it instead',
      ),
    )
  })
})

describe('PendingDevicesModal — table view', () => {
  const rowIds = () =>
    within(screen.getByTestId('inventory-table'))
      .getAllByRole('row')
      .slice(1)
      .map((r) => r.getAttribute('data-testid'))

  beforeEach(() => {
    vi.clearAllMocks()
    localStorage.clear()
    mockPending.mockResolvedValue({
      data: [
        { ...DEVICE_IP, id: 'ip-10', hostname: 'bravo', ip: '10.0.0.10' },
        { ...DEVICE_IP, id: 'ip-9', hostname: 'charlie', ip: '10.0.0.9' },
        { ...DEVICE_NOSVC, id: 'ip-100', hostname: 'alpha', ip: '10.0.0.100' },
      ],
    } as never)
    mockHidden.mockResolvedValue({ data: [] } as never)
  })

  it('switches to a table sorted by name, and remembers the choice', async () => {
    render(<PendingDevicesModal {...baseProps} />)
    await waitFor(() => expect(screen.getByTestId('pending-card-ip-10')).toBeInTheDocument())

    fireEvent.click(screen.getByTitle('Table view (sortable)'))

    expect(rowIds()).toEqual(['inventory-row-ip-100', 'inventory-row-ip-10', 'inventory-row-ip-9'])
    expect(localStorage.getItem('homelable.inventoryView')).toBe('table')
  })

  it('sorts by a column header, numerically for IPs, and flips on a second click', async () => {
    localStorage.setItem('homelable.inventoryView', 'table')
    render(<PendingDevicesModal {...baseProps} />)
    await waitFor(() => expect(screen.getByTestId('inventory-table')).toBeInTheDocument())

    const ipHeader = screen.getByRole('columnheader', { name: /IP/ })
    fireEvent.click(within(ipHeader).getByRole('button'))
    expect(ipHeader).toHaveAttribute('aria-sort', 'ascending')
    expect(rowIds()).toEqual(['inventory-row-ip-9', 'inventory-row-ip-10', 'inventory-row-ip-100'])

    fireEvent.click(within(ipHeader).getByRole('button'))
    expect(ipHeader).toHaveAttribute('aria-sort', 'descending')
    expect(rowIds()).toEqual(['inventory-row-ip-100', 'inventory-row-ip-10', 'inventory-row-ip-9'])
  })

  it('opens the device detail when a row is clicked', async () => {
    localStorage.setItem('homelable.inventoryView', 'table')
    render(<PendingDevicesModal {...baseProps} />)
    await waitFor(() => expect(screen.getByTestId('inventory-row-ip-9')).toBeInTheDocument())

    fireEvent.click(screen.getByTestId('inventory-row-ip-9'))
    await waitFor(() => expect(screen.getAllByText('charlie').length).toBeGreaterThan(1))
  })
})

describe('PendingDevicesModal — search (port of homelable #526)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    // The card/table choice is remembered per browser; an earlier test leaves "table".
    localStorage.clear()
    mockHidden.mockResolvedValue({ data: [] } as never)
  })

  it('finds a device by the curated label shown on its card', async () => {
    // A canvas-drawn device often carries only `label`: no hostname, no friendly_name.
    const named = { ...DEVICE_IP, id: 'dev-named', hostname: null, label: 'Router', discovery_source: 'canvas' }
    mockPending.mockResolvedValue({ data: [DEVICE_IP, named] } as never)
    render(<PendingDevicesModal {...baseProps} />)
    await waitFor(() => expect(screen.getByTestId('pending-card-dev-named')).toBeInTheDocument())
    fireEvent.change(screen.getByPlaceholderText(/Search/), { target: { value: 'router' } })
    expect(screen.getByTestId('pending-card-dev-named')).toBeInTheDocument()
    expect(screen.queryByTestId('pending-card-dev-a')).not.toBeInTheDocument()
  })

  it('finds a device by its type', async () => {
    const nas = { ...DEVICE_IP, id: 'dev-nas', hostname: 'box', type: 'nas' }
    mockPending.mockResolvedValue({ data: [DEVICE_IP, nas] } as never)
    render(<PendingDevicesModal {...baseProps} />)
    await waitFor(() => expect(screen.getByTestId('pending-card-dev-nas')).toBeInTheDocument())
    fireEvent.change(screen.getByPlaceholderText(/Search/), { target: { value: 'nas' } })
    expect(screen.getByTestId('pending-card-dev-nas')).toBeInTheDocument()
    expect(screen.queryByTestId('pending-card-dev-a')).not.toBeInTheDocument()
  })
})
