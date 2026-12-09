import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup } from '@testing-library/react'
import { ImportSourceModal, type ImportSourceKey } from '../ImportSourceModal'

afterEach(() => cleanup())

function setup(
  overrides: Partial<{
    open: boolean
    onClose: () => void
    onPick: (s: ImportSourceKey) => void
    sources: ImportSourceKey[]
  }> = {},
) {
  const props = {
    open: true,
    onClose: vi.fn(),
    onPick: vi.fn(),
    ...overrides,
  }
  render(<ImportSourceModal {...props} />)
  return props
}

describe('ImportSourceModal', () => {
  it('renders nothing when closed', () => {
    setup({ open: false })
    expect(screen.queryByText('Import from…')).not.toBeInTheDocument()
  })

  it('lists every import source', () => {
    setup()
    for (const label of ['Zigbee', 'Z-Wave JS', 'Proxmox VE', 'UniFi']) {
      expect(screen.getByText(label)).toBeInTheDocument()
    }
  })

  it('shows only the sources it is given', () => {
    setup({ sources: ['zigbee', 'zwave'] })
    expect(screen.getByLabelText('Import from Zigbee')).toBeInTheDocument()
    expect(screen.queryByLabelText('Import from Proxmox VE')).not.toBeInTheDocument()
    expect(screen.queryByLabelText('Import from UniFi')).not.toBeInTheDocument()
  })

  it('shows the expected duration and the data each source brings in', () => {
    setup()
    expect(screen.getByText('~10 s')).toBeInTheDocument()
    // A mesh walk is not a fixed cost, so the tile says what the range tracks.
    expect(screen.getAllByText('30 s – a few min')).toHaveLength(2)
    expect(screen.getAllByText('· with the mesh size')).toHaveLength(2)
    expect(screen.getByText('Mesh links')).toBeInTheDocument()
    expect(screen.getByText('LXC')).toBeInTheDocument()
    expect(screen.getByText('APs')).toBeInTheDocument()
  })

  it.each([
    ['Zigbee', 'zigbee'],
    ['Z-Wave JS', 'zwave'],
    ['Proxmox VE', 'proxmox'],
    ['UniFi', 'unifi'],
  ])('reports %s as the picked source', (label, key) => {
    const { onPick } = setup()
    fireEvent.click(screen.getByLabelText(`Import from ${label}`))
    expect(onPick).toHaveBeenCalledExactlyOnceWith(key)
  })

  it('falls back to a lucide glyph when the brand logo fails to load', () => {
    setup()
    const tile = screen.getByLabelText('Import from UniFi')
    const img = tile.querySelector('img')!
    expect(img.nextElementSibling).toHaveAttribute('hidden')
    fireEvent.error(img)
    expect(img.style.display).toBe('none')
    expect(img.nextElementSibling).not.toHaveAttribute('hidden')
  })
})
