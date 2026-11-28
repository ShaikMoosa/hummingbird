import { existsSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

describe('reference assets', () => {
  it('ships real KiCad previews', () => {
    expect(existsSync('apps/web/public/reference/schematic.svg')).toBe(true)
    expect(existsSync('apps/web/public/reference/pcb-front.svg')).toBe(true)
    expect(existsSync('apps/web/public/reference/pcb-back.svg')).toBe(true)
    expect(existsSync('apps/web/public/reference/board.glb')).toBe(true)
  })
})
