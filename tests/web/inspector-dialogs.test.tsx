import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'
import { EditorShell } from '../../apps/web/src/components/editor/editor-shell'

describe('inspector and dialogs', () => {
  it('shows selected component properties', async () => {
    const user = userEvent.setup()
    render(<EditorShell projectId="reference" />)
    await user.click(screen.getByRole('button', { name: /U1/ }))
    expect(screen.getAllByText('ATtiny85-20SU').length).toBeGreaterThan(0)
    expect(screen.getByText('C31540447')).toBeInTheDocument()
  })

  it('opens and closes the share dialog with Escape', async () => {
    const user = userEvent.setup()
    render(<EditorShell projectId="reference" />)
    await user.click(screen.getByRole('button', { name: /Share/ }))
    expect(screen.getByRole('dialog', { name: /Share project/ })).toBeInTheDocument()
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('dialog', { name: /Share project/ })).not.toBeInTheDocument()
  })
})
