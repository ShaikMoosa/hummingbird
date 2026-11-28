import { renderHook, waitFor } from '@testing-library/react'
import { renderToString } from 'react-dom/server'
import { afterEach, describe, expect, it } from 'vitest'
import { useOnlineStatus } from '../../apps/web/src/hooks/use-online-status'

const originalOnLine = Object.getOwnPropertyDescriptor(window.navigator, 'onLine')

afterEach(() => {
  if (originalOnLine) Object.defineProperty(window.navigator, 'onLine', originalOnLine)
})

function Probe() {
  const online = useOnlineStatus()
  return <span>{online ? 'online' : 'offline'}</span>
}

describe('useOnlineStatus', () => {
  it('starts with deterministic online state before syncing browser status', async () => {
    Object.defineProperty(window.navigator, 'onLine', { configurable: true, value: false })
    expect(renderToString(<Probe />)).toContain('online')

    const { result } = renderHook(() => useOnlineStatus())
    await waitFor(() => expect(result.current).toBe(false))
  })
})
