'use client'

import { Check, Grid3X3 } from 'lucide-react'
import { referenceProject } from '@/data/reference-plan'
import { useEditor } from './editor-provider'

export function StatusBar() {
  const { state, dispatch } = useEditor()
  const units = ['mil', 'mm', 'in'] as const

  return (
    <footer role="contentinfo" className="flex h-7 items-center justify-between border-t border-border bg-panel px-3 font-mono text-[10px] text-muted-foreground">
      <div className="flex items-center gap-3">
        <button className="hover:text-foreground" onClick={() => dispatch({ type: 'TOGGLE_GRID' })} aria-label="Toggle grid">
          <Grid3X3 className={`size-3 ${state.gridVisible ? 'text-foreground' : 'text-text-dim'}`} />
        </button>
        <span>grid 50.0</span>
        <span>zoom {state.zoom}%</span>
        <span>{state.selectedRef ?? 'nothing selected'}</span>
      </div>
      <div className="flex items-center gap-3">
        <span className="text-success">ERC {referenceProject.ercErrors}</span>
        <span className="text-success">DRC {referenceProject.drcErrors}</span>
        <span>{referenceProject.components} parts · {referenceProject.nets} nets</span>
        <div className="flex items-center gap-1">
          {units.map((unit) => (
            <button
              key={unit}
              className={`rounded px-1 ${state.units === unit ? 'bg-accent text-foreground' : 'hover:text-foreground'}`}
              onClick={() => dispatch({ type: 'SET_UNITS', units: unit })}
            >
              {unit}
            </button>
          ))}
        </div>
        <span className="flex items-center gap-1"><Check className="size-3 text-success" />{state.saved ? 'Saved' : 'Unsaved'}</span>
      </div>
    </footer>
  )
}
