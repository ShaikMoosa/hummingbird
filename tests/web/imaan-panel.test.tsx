import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'
import { EditorShell } from '../../apps/web/src/components/editor/editor-shell'

describe('Imaan panel', () => {
  it('disables send for whitespace and appends valid local messages', async () => {
    const user = userEvent.setup()
    render(<EditorShell projectId="reference" />)
    const send = screen.getByRole('button', { name: /Send message/ })
    expect(send).toBeDisabled()

    await user.type(screen.getByRole('textbox', { name: /Tell Imaan/ }), 'Explain U1')
    expect(send).toBeEnabled()
    await user.click(send)

    expect(screen.getByText('Explain U1')).toBeInTheDocument()
    expect(screen.getByText(/reference-only/i)).toBeInTheDocument()
  })
})
