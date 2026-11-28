'use client'

import { Minus, Plus, Scan } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useEditor } from './editor-provider'

export function ZoomControls() {
  const { state, dispatch } = useEditor()
  return (
    <div className="absolute bottom-4 left-1/2 z-10 flex -translate-x-1/2 items-center gap-1 rounded-lg border border-border bg-panel/95 px-1 py-1 shadow-md backdrop-blur">
      <Button variant="ghost" size="icon" aria-label="Zoom out" onClick={() => dispatch({ type: 'SET_ZOOM', zoom: state.zoom - 25 })}><Minus className="size-3.5" /></Button>
      <span className="min-w-12 text-center font-mono text-[10px] text-muted-foreground">{state.zoom}%</span>
      <Button variant="ghost" size="icon" aria-label="Zoom in" onClick={() => dispatch({ type: 'SET_ZOOM', zoom: state.zoom + 25 })}><Plus className="size-3.5" /></Button>
      <Button variant="ghost" size="sm" aria-label="Fit" onClick={() => dispatch({ type: 'SET_ZOOM', zoom: 100 })}><Scan className="size-3.5" />Fit</Button>
    </div>
  )
}
