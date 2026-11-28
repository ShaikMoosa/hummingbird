import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'
import { EditorShell } from '../../apps/web/src/components/editor/editor-shell'

describe('editor navigation', () => {
  it('switches tabs through editor state', async () => {
    const user = userEvent.setup()
    render(<EditorShell projectId="reference" />)
    await user.click(screen.getByRole('tab', { name: /PCB/ }))
    expect(screen.getByRole('tab', { name: /PCB/ })).toHaveAttribute('aria-selected', 'true')
  })

  it('opens the command palette with the keyboard', async () => {
    const user = userEvent.setup()
    render(<EditorShell projectId="reference" />)
    await user.keyboard('{Control>}k{/Control}')
    expect(screen.getByRole('dialog', { name: /Commands/ })).toBeInTheDocument()
  })
})
