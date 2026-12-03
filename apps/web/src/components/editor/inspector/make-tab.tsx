'use client'

import { useState } from 'react'
import { Wrench } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'

export function MakeTab() {
  const [part, setPart] = useState('')
  return (
    <div className="space-y-3 p-3">
      <div className="grid size-9 place-items-center rounded-lg bg-imaan/10 text-imaan"><Wrench className="size-4" /></div>
      <h3 className="text-sm font-medium">Make a part from its datasheet</h3>
      <p className="text-xs leading-relaxed text-muted-foreground">Enter a part number, LCSC number, or datasheet link. The Rust engine will generate a symbol and footprint in a later milestone.</p>
      <Input aria-label="Part number or link" placeholder="Part number or link" value={part} onChange={(event) => setPart(event.target.value)} />
      <Button className="w-full" disabled={!part.trim()}>Make part</Button>
    </div>
  )
}
