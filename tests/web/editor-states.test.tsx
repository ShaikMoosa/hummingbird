import { render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { EditorShell } from '../../apps/web/src/components/editor/editor-shell'

const originalOnLine = Object.getOwnPropertyDescriptor(window.navigator, 'onLine')

afterEach(() => {
  if (originalOnLine) Object.defineProperty(window.navigator, 'onLine', originalOnLine)
})

describe('editor states', () => {
  it('renders a designed unknown-project state', () => {
    render(<EditorShell projectId="missing" />)
    expect(screen.getByRole('heading', { name: /Project not found/ })).toBeInTheDocument()
  })

  it('shows an offline notice when the browser is offline', () => {
    Object.defineProperty(window.navigator, 'onLine', { configurable: true, value: false })
    window.dispatchEvent(new Event('offline'))
    render(<EditorShell projectId="reference" />)
    expect(screen.getByRole('status')).toHaveTextContent(/offline/i)
  })
})
