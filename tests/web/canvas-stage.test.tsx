import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'
import { EditorShell } from '../../apps/web/src/components/editor/editor-shell'

describe('canvas stages', () => {
  it('renders the real schematic preview and changes zoom', async () => {
    const user = userEvent.setup()
    render(<EditorShell projectId="reference" />)
    expect(screen.getByAltText(/ATtiny85.*schematic/i)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: /Zoom in/ }))
    expect(screen.getByText('125%')).toBeInTheDocument()
  })

  it('switches to the PCB stage', async () => {
    const user = userEvent.setup()
    render(<EditorShell projectId="reference" />)
    await user.click(screen.getByRole('tab', { name: /PCB/ }))
    expect(screen.getByAltText(/PCB front/i)).toBeInTheDocument()
  })

  it('renders the model and code stages', async () => {
    const user = userEvent.setup()
    render(<EditorShell projectId="reference" />)
    await user.click(screen.getByRole('tab', { name: '3D' }))
    expect(screen.getByRole('heading', { name: /3D board/i })).toBeInTheDocument()
    await user.click(screen.getByRole('tab', { name: 'Mech' }))
    expect(screen.getByRole('heading', { name: /Product assembly/i })).toBeInTheDocument()
    await user.click(screen.getByRole('tab', { name: 'Code' }))
    expect(screen.getByText('main.cpp')).toBeInTheDocument()
  })
})
