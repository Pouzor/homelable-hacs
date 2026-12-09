import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { UnifiImportModal } from '../UnifiImportModal'

vi.mock('@/api/ha', () => ({
  unifiApi: {
    getConfig: vi.fn(),
    testConnection: vi.fn(),
    importToPending: vi.fn(),
  },
}))
vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
}))

import { unifiApi } from '@/api/ha'
import { toast } from 'sonner'

const defaultProps = {
  open: true,
  onClose: vi.fn(),
}

const started = { data: { run_id: 'r1', status: 'running', devices_found: 0 } }

function typeHost(value = 'unifi.local') {
  fireEvent.change(screen.getByPlaceholderText('192.168.1.x or unifi.local'), {
    target: { value },
  })
}

describe('UnifiImportModal', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(unifiApi.getConfig).mockRejectedValue(new Error('not configured'))
    vi.mocked(unifiApi.importToPending).mockResolvedValue(started as never)
  })

  it('imports infrastructure only by default', async () => {
    render(<UnifiImportModal {...defaultProps} />)
    typeHost()
    fireEvent.click(screen.getByRole('button', { name: /import to inventory/i }))

    await waitFor(() => expect(unifiApi.importToPending).toHaveBeenCalled())
    const payload = vi.mocked(unifiApi.importToPending).mock.calls[0][0]
    expect(payload.modes).toEqual({
      infrastructure: true,
      known_clients: false,
      active_clients: false,
    })
    expect(payload.site).toBe('default')
    expect(payload.port).toBe(443)
  })

  it('prefills the controller and sources from the integration options', async () => {
    vi.mocked(unifiApi.getConfig).mockResolvedValue({
      data: {
        host: '10.0.0.1',
        port: 8443,
        site: 'lab',
        verify_tls: false,
        sync_enabled: false,
        sync_interval: 3600,
        credentials_configured: true,
        api_key_configured: false,
        modes: { infrastructure: true, known_clients: false, active_clients: true },
      },
    } as never)
    render(<UnifiImportModal {...defaultProps} />)

    await waitFor(() =>
      expect(screen.getByPlaceholderText('192.168.1.x or unifi.local')).toHaveValue('10.0.0.1'),
    )
    expect(screen.getByLabelText('Port')).toHaveValue(8443)
    expect(screen.getByLabelText('Site')).toHaveValue('lab')
    expect(screen.getByLabelText('Active clients')).toBeChecked()
    // The stored secret is never echoed; the placeholder says one is there.
    expect(screen.getByLabelText(/api key/i)).toHaveValue('')
    expect(screen.getByLabelText(/api key/i)).toHaveAttribute(
      'placeholder',
      'stored in the integration options',
    )
  })

  it('sends the sources the user ticked', async () => {
    render(<UnifiImportModal {...defaultProps} />)
    typeHost()
    fireEvent.click(screen.getByLabelText('Known clients'))
    fireEvent.click(screen.getByLabelText('Active clients'))
    fireEvent.click(screen.getByRole('button', { name: /import to inventory/i }))

    await waitFor(() => expect(unifiApi.importToPending).toHaveBeenCalled())
    expect(vi.mocked(unifiApi.importToPending).mock.calls[0][0].modes).toEqual({
      infrastructure: true,
      known_clients: true,
      active_clients: true,
    })
  })

  it('blocks the import when every source is unticked', () => {
    render(<UnifiImportModal {...defaultProps} />)
    typeHost()
    fireEvent.click(screen.getByLabelText('Infrastructure'))

    expect(screen.getByRole('button', { name: /import to inventory/i })).toBeDisabled()
    expect(screen.getByText(/select at least one source/i)).toBeInTheDocument()
    expect(unifiApi.importToPending).not.toHaveBeenCalled()
  })

  it('shows the per-source row counts a test returned', async () => {
    vi.mocked(unifiApi.testConnection).mockResolvedValue({
      data: {
        connected: true,
        message: "Connected — 4 device(s) found in site 'default'",
        counts: { infrastructure: 4, known_clients: 412 },
      },
    } as never)

    render(<UnifiImportModal {...defaultProps} />)
    typeHost()
    fireEvent.click(screen.getByLabelText('Known clients'))
    fireEvent.click(screen.getByRole('button', { name: /test connection/i }))

    await waitFor(() => expect(screen.getByText('412 found')).toBeInTheDocument())
    expect(screen.getByText('4 found')).toBeInTheDocument()
    // The untested source stays blank rather than showing a stale zero.
    expect(screen.queryByText('0 found')).not.toBeInTheDocument()
  })

  it('reports the connection failure instead of a success', async () => {
    vi.mocked(unifiApi.testConnection).mockResolvedValue({
      data: {
        connected: false,
        message: 'UniFi device endpoint unavailable (/api/s/nope/stat/device → HTTP 401)',
        counts: {},
      },
    } as never)

    render(<UnifiImportModal {...defaultProps} />)
    typeHost()
    fireEvent.click(screen.getByRole('button', { name: /test connection/i }))

    await waitFor(() => expect(screen.getByText(/endpoint unavailable/i)).toBeInTheDocument())
  })

  it('shows a rejected request (stored credentials, other host) as a failure', async () => {
    vi.mocked(unifiApi.testConnection).mockRejectedValue(
      new Error('The stored UniFi credentials are only sent to the configured controller'),
    )
    render(<UnifiImportModal {...defaultProps} />)
    typeHost('10.6.6.6')
    fireEvent.click(screen.getByRole('button', { name: /test connection/i }))

    await waitFor(() => expect(screen.getByText(/only sent to the configured/i)).toBeInTheDocument())
  })

  it('starts a background import, points at Scan History and closes', async () => {
    const onClose = vi.fn()
    const onImported = vi.fn()
    render(<UnifiImportModal open onClose={onClose} onImported={onImported} />)
    typeHost()
    fireEvent.click(screen.getByRole('button', { name: /import to inventory/i }))

    await waitFor(() => expect(onImported).toHaveBeenCalled())
    expect(toast.success).toHaveBeenCalledWith(expect.stringContaining('Scan History'))
    expect(onClose).toHaveBeenCalled()
  })

  it('refuses to call the API without a host', () => {
    render(<UnifiImportModal {...defaultProps} />)
    fireEvent.click(screen.getByRole('button', { name: /import to inventory/i }))

    expect(unifiApi.importToPending).not.toHaveBeenCalled()
    expect(toast.error).toHaveBeenCalledWith('Enter a controller host')
  })

  it('falls back to 443 when the port is cleared', async () => {
    render(<UnifiImportModal {...defaultProps} />)
    typeHost()
    fireEvent.change(screen.getByPlaceholderText('443'), { target: { value: '' } })
    fireEvent.click(screen.getByRole('button', { name: /import to inventory/i }))

    await waitFor(() => expect(unifiApi.importToPending).toHaveBeenCalled())
    expect(vi.mocked(unifiApi.importToPending).mock.calls[0][0].port).toBe(443)
  })

  // standalone #612 — a Fabric console holds no local users; a key is its only way in.
  it('sends the API key typed in the form, trimmed', async () => {
    vi.mocked(unifiApi.testConnection).mockResolvedValue({
      data: { connected: true, message: 'ok', counts: {} },
    } as never)
    render(<UnifiImportModal {...defaultProps} />)
    typeHost()
    fireEvent.change(screen.getByLabelText(/api key/i), { target: { value: '  k3y  ' } })
    fireEvent.click(screen.getByRole('button', { name: /test connection/i }))

    await waitFor(() => expect(unifiApi.testConnection).toHaveBeenCalled())
    const payload = vi.mocked(unifiApi.testConnection).mock.calls[0][0]
    expect(payload.api_key).toBe('k3y')
    expect(payload.username).toBeUndefined()
    expect(payload.password).toBeUndefined()
  })

  it('leaves blank credentials out so the stored ones apply', async () => {
    render(<UnifiImportModal {...defaultProps} />)
    typeHost()
    fireEvent.click(screen.getByRole('button', { name: /import to inventory/i }))

    await waitFor(() => expect(unifiApi.importToPending).toHaveBeenCalled())
    const payload = vi.mocked(unifiApi.importToPending).mock.calls[0][0]
    expect(payload.api_key).toBeUndefined()
    expect(payload.password).toBeUndefined()
  })

  it('masks the API key and explains which accounts work', () => {
    render(<UnifiImportModal {...defaultProps} />)
    expect(screen.getByLabelText(/api key/i)).toHaveAttribute('type', 'password')
    expect(screen.getByText(/only option on a UniFi Fabric console/i)).toBeInTheDocument()
    expect(screen.getByText(/443 for UniFi OS/i)).toBeInTheDocument()
  })
})
