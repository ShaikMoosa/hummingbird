'use client'

import { useMemo, useState } from 'react'
import { Box, CircuitBoard, Search } from 'lucide-react'
import { Input } from '@/components/ui/input'
import { referencePlan } from '@/data/reference-plan'
import { cn } from '@/lib/utils'
import { useEditor } from '../editor-provider'

const lcsc: Record<string, string> = {
  U1: 'C31540447',
  D1: 'C2761795',
  D2: 'C2761795',
  D3: 'C2761795',
  D4: 'C2761795',
  J1: 'C165948',
  J2: 'C492420',
  SW1: 'C318884',
}

export function ObjectsTab() {
  const { state, dispatch } = useEditor()
  const [query, setQuery] = useState('')
  const components = useMemo(
    () => referencePlan.components.filter((component) => `${component.ref} ${component.value}`.toLowerCase().includes(query.toLowerCase())),
    [query],
  )
  const selected = referencePlan.components.find((component) => component.ref === state.selectedRef)

  return (
    <div className="space-y-3 p-3">
      <div className="relative">
        <Search className="absolute left-2 top-2 size-3.5 text-muted-foreground" />
        <Input aria-label="Filter components" placeholder="Filter by ref, value or net…" value={query} onChange={(event) => setQuery(event.target.value)} className="pl-7" />
      </div>
      <div className="rounded-md border border-border bg-card/40 p-2 text-[11px]">
        <p className="flex items-center gap-1.5 font-medium"><Box className="size-3.5" />Root <span className="ml-auto text-muted-foreground">1</span></p>
        <p className="ml-3 flex items-center gap-1.5"><CircuitBoard className="size-3.5" />Layout <span className="ml-auto text-muted-foreground">{referencePlan.components.length + 1}</span></p>
        <p className="ml-6 text-muted-foreground">Components {referencePlan.components.length}</p>
        <p className="ml-6 text-muted-foreground">Nets {referencePlan.nets.length}</p>
      </div>

      <div className="max-h-56 space-y-0.5 overflow-y-auto">
        {components.map((component) => (
          <button
            key={component.ref}
            className={cn('flex w-full items-center rounded px-2 py-1.5 text-left font-mono text-[11px] text-muted-foreground hover:bg-accent hover:text-foreground', state.selectedRef === component.ref && 'bg-imaan/15 text-imaan')}
            onClick={() => dispatch({ type: 'SELECT_OBJECT', ref: component.ref })}
          >
            {component.ref}
            <span className="ml-auto truncate pl-2 font-sans text-[10px] text-muted-foreground">{component.value}</span>
          </button>
        ))}
        {components.length === 0 && <p className="py-4 text-center text-xs text-muted-foreground">No components found.</p>}
      </div>

      {selected && (
        <div className="rounded-lg border border-border bg-card p-3">
          <div className="flex items-center gap-2">
            <span className="font-mono text-sm font-semibold text-imaan">{selected.ref}</span>
            <span className="rounded bg-success/10 px-1.5 py-0.5 text-[9px] text-success">Placed</span>
          </div>
          <p className="mt-2 text-sm font-medium">{selected.value}</p>
          <p className="mt-1 truncate font-mono text-[10px] text-muted-foreground">{selected.footprint}</p>
          <dl className="mt-3 space-y-1.5 text-[11px]">
            <div className="flex justify-between"><dt className="text-muted-foreground">LCSC</dt><dd className="font-mono">{lcsc[selected.ref] ?? '—'}</dd></div>
            <div className="flex justify-between"><dt className="text-muted-foreground">X</dt><dd className="font-mono">{selected.x} mm</dd></div>
            <div className="flex justify-between"><dt className="text-muted-foreground">Y</dt><dd className="font-mono">{selected.y} mm</dd></div>
            <div className="flex justify-between"><dt className="text-muted-foreground">Rotation</dt><dd className="font-mono">{selected.rotation}°</dd></div>
            <div className="flex justify-between"><dt className="text-muted-foreground">Pads</dt><dd className="font-mono">{selected.pads.length}</dd></div>
          </dl>
        </div>
      )}
    </div>
  )
}
