'use client'

import { useState } from 'react'
import { Layers3, Package, Settings2 } from 'lucide-react'
import { Input } from '@/components/ui/input'
import { Button } from '@/components/ui/button'

export function SetupTab() {
  const [assembly, setAssembly] = useState('Factory')
  const [makers, setMakers] = useState('Any')
  const [layers, setLayers] = useState('2')
  const [thickness, setThickness] = useState('63')

  return (
    <div className="space-y-4 p-3 text-xs">
      <section>
        <h3 className="mb-2 flex items-center gap-1.5 font-medium"><Package className="size-3.5" />Parts</h3>
        <label className="mb-1 block text-muted-foreground">Assembly</label>
        <div className="flex gap-1">
          {['Factory', 'By hand'].map((value) => <Button key={value} variant={assembly === value ? 'secondary' : 'outline'} size="sm" onClick={() => setAssembly(value)}>{value}</Button>)}
        </div>
        <label className="mb-1 mt-3 block text-muted-foreground">Chip makers</label>
        <div className="flex gap-1">
          {['Any', 'Prefer'].map((value) => <Button key={value} variant={makers === value ? 'secondary' : 'outline'} size="sm" onClick={() => setMakers(value)}>{value}</Button>)}
        </div>
      </section>
      <section>
        <h3 className="mb-2 flex items-center gap-1.5 font-medium"><Layers3 className="size-3.5" />Layers & net classes</h3>
        <div className="flex gap-1">
          {['2', '4', '6', '8'].map((value) => <Button key={value} variant={layers === value ? 'secondary' : 'outline'} size="sm" onClick={() => setLayers(value)}>{value}</Button>)}
        </div>
        <label className="mb-1 mt-3 block text-muted-foreground">Thickness (mil)</label>
        <Input value={thickness} onChange={(event) => setThickness(event.target.value)} />
        <Button variant="outline" size="sm" className="mt-2 w-full" disabled>Apply stackup</Button>
      </section>
      <section>
        <h3 className="mb-2 flex items-center gap-1.5 font-medium"><Settings2 className="size-3.5" />Net classes</h3>
        {['PWR', 'VBUS'].map((name) => (
          <div key={name} className="mb-2 rounded-md border border-border p-2">
            <p className="font-mono font-medium">{name}</p>
            <div className="mt-2 grid grid-cols-2 gap-2 text-[10px] text-muted-foreground"><span>trace 11.8 mil</span><span>clr 6.0 mil</span><span>pair —</span><span>current —</span></div>
          </div>
        ))}
      </section>
    </div>
  )
}
