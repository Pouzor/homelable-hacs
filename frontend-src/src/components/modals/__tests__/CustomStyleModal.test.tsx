import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { CustomStyleModal } from '../CustomStyleModal'
import { useThemeStore } from '@/stores/themeStore'
import { useCanvasStore } from '@/stores/canvasStore'
import type { EdgeTypeStyle } from '@/types'

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }))

describe('CustomStyleModal', () => {
  beforeEach(() => {
    useThemeStore.setState({ activeTheme: 'default', customStyle: { nodes: {}, edges: {} } })
    useCanvasStore.setState({ markUnsaved: vi.fn() })
  })

  it('renders nothing when closed', () => {
    const { container } = render(<CustomStyleModal open={false} onClose={vi.fn()} />)
    expect(container.querySelector('[role="dialog"]')).toBeNull()
  })

  it('shows a placeholder until a type is selected', () => {
    render(<CustomStyleModal open onClose={vi.fn()} />)
    expect(screen.getByText(/Select a node type/)).toBeDefined()
  })

  it('initialNodeType preselects that type editor on open (NodeModal shortcut)', () => {
    render(<CustomStyleModal open initialNodeType="switch" onClose={vi.fn()} />)
    // Editor for Switch is shown immediately, no manual selection needed.
    expect(screen.getByText(/Apply to existing Switch/)).toBeDefined()
    expect(screen.queryByText(/Select a node type/)).toBeNull()
  })

  it('shows per-side default connection-point inputs in the node editor', () => {
    render(<CustomStyleModal open onClose={vi.fn()} />)
    fireEvent.click(screen.getByRole('button', { name: 'Router' }))
    expect(screen.getByText('Default connection points')).toBeDefined()
    expect(screen.getByLabelText('Top default connection points')).toBeDefined()
    expect(screen.getByLabelText('Left default connection points')).toBeDefined()
  })

  it('defaults per-side inputs to 1 (top/bottom) and 0 (left/right)', () => {
    render(<CustomStyleModal open onClose={vi.fn()} />)
    fireEvent.click(screen.getByRole('button', { name: 'Router' }))
    expect((screen.getByLabelText('Top default connection points') as HTMLInputElement).value).toBe('1')
    expect((screen.getByLabelText('Left default connection points') as HTMLInputElement).value).toBe('0')
  })

  it('editing a per-side default persists via setCustomStyle on Save', () => {
    const onClose = vi.fn()
    const setCustomStyle = vi.spyOn(useThemeStore.getState(), 'setCustomStyle')
    render(<CustomStyleModal open onClose={onClose} />)
    fireEvent.click(screen.getByRole('button', { name: 'Router' }))
    fireEvent.change(screen.getByLabelText('Left default connection points'), { target: { value: '3' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save Custom Style' }))
    expect(setCustomStyle).toHaveBeenCalled()
    const saved = setCustomStyle.mock.calls.at(-1)?.[0]
    expect(saved?.nodes.router?.leftHandles).toBe(3)
  })

  it('edge editor exposes Start/End marker pickers defaulting to none', () => {
    render(<CustomStyleModal open onClose={vi.fn()} />)
    fireEvent.click(screen.getByRole('button', { name: 'Edges' }))
    fireEvent.click(screen.getByRole('button', { name: /Ethernet/ }))
    const startNone = screen.getByRole('button', { name: 'Start marker none' })
    const endNone = screen.getByRole('button', { name: 'End marker none' })
    expect(startNone.getAttribute('aria-pressed')).toBe('true')
    expect(endNone.getAttribute('aria-pressed')).toBe('true')
  })

  it('picking an End shape feeds arrowEnd to applyTypeEdgeStyle', () => {
    const applyTypeEdgeStyle = vi.fn()
    useCanvasStore.setState({ applyTypeEdgeStyle })
    render(<CustomStyleModal open onClose={vi.fn()} />)
    fireEvent.click(screen.getByRole('button', { name: 'Edges' }))
    fireEvent.click(screen.getByRole('button', { name: /Ethernet/ }))
    fireEvent.click(screen.getByRole('button', { name: 'End marker diamond' }))
    fireEvent.click(screen.getByRole('button', { name: /Apply to existing Ethernet/ }))
    expect(applyTypeEdgeStyle.mock.calls[0][1].arrowEnd).toBe('diamond')
    expect(applyTypeEdgeStyle.mock.calls[0][1].arrowStart).toBe('none')
  })

  it('picking a line style + width feeds lineStyle/widthMult to applyTypeEdgeStyle', () => {
    const applyTypeEdgeStyle = vi.fn()
    useCanvasStore.setState({ applyTypeEdgeStyle })
    render(<CustomStyleModal open onClose={vi.fn()} />)
    fireEvent.click(screen.getByRole('button', { name: 'Edges' }))
    fireEvent.click(screen.getByRole('button', { name: /Ethernet/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Dotted' }))
    fireEvent.change(screen.getByRole('slider', { name: 'Line width multiplier' }), { target: { value: '3' } })
    fireEvent.click(screen.getByRole('button', { name: /Apply to existing Ethernet/ }))
    expect(applyTypeEdgeStyle.mock.calls[0][1].lineStyle).toBe('dotted')
    expect(applyTypeEdgeStyle.mock.calls[0][1].widthMult).toBe(3)
  })
})

describe('CustomStyleModal — animation speed / colour (#396)', () => {
  beforeEach(() => {
    useThemeStore.setState({ customStyle: { nodes: {}, edges: {} } })
    useCanvasStore.setState({ markUnsaved: vi.fn() })
  })

  const openWifi = () => {
    render(<CustomStyleModal open onClose={vi.fn()} />)
    fireEvent.click(screen.getByRole('button', { name: 'Edges' }))
    fireEvent.click(screen.getByRole('button', { name: /Wi-Fi/ }))
  }

  it('defaults to 1× and "Same as line"', () => {
    openWifi()
    const slider = screen.getByRole('slider', { name: 'Animation speed multiplier' }) as HTMLInputElement
    expect(slider.value).toBe('1')
    expect(screen.getByText('Same as line')).toBeDefined()
    expect(screen.queryByRole('button', { name: 'Reset' })).toBeNull()
  })

  it('Save Custom Style persists animSpeed and animColor on the type', () => {
    openWifi()
    fireEvent.change(screen.getByRole('slider', { name: 'Animation speed multiplier' }), { target: { value: '2.5' } })
    fireEvent.input(screen.getByLabelText('Animation color'), { target: { value: '#ff8800' } })
    expect(screen.getByText('#ff8800')).toBeDefined()
    fireEvent.click(screen.getByRole('button', { name: 'Save Custom Style' }))
    const wifi = useThemeStore.getState().customStyle.edges.wifi!
    expect(wifi.animSpeed).toBe(2.5)
    expect(wifi.animColor).toBe('#ff8800')
  })

  it('Reset clears animColor back to the line colour', () => {
    openWifi()
    fireEvent.input(screen.getByLabelText('Animation color'), { target: { value: '#ff8800' } })
    fireEvent.click(screen.getByRole('button', { name: 'Reset' }))
    expect(screen.getByText('Same as line')).toBeDefined()
    fireEvent.click(screen.getByRole('button', { name: 'Save Custom Style' }))
    expect(useThemeStore.getState().customStyle.edges.wifi!.animColor).toBeUndefined()
  })

  it('shows the saved values when reopened', () => {
    useThemeStore.setState({
      customStyle: { nodes: {}, edges: { wifi: {
        color: '#58a6ff', opacity: 1, pathStyle: 'bezier', lineStyle: 'dashed', widthMult: 1,
        animated: 'flow', arrowStart: 'none', arrowEnd: 'none', animSpeed: 0.5, animColor: '#123456',
      } satisfies EdgeTypeStyle } },
    })
    openWifi()
    expect((screen.getByRole('slider', { name: 'Animation speed multiplier' }) as HTMLInputElement).value).toBe('0.5')
    expect(screen.getByText('#123456')).toBeDefined()
  })
})
