'use client'

import { Crosshair, Eye, Grid3X3 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { useEditor } from './editor-provider'
import { PcbStage } from './stages/pcb-stage'
import { SchematicStage } from './stages/schematic-stage'
import { ModelStage } from './stages/model-stage'
import { CodeStage } from './stages/code-stage'
import { ToolPalette } from './tools/tool-palette'
import { ZoomControls } from './zoom-controls'

export function CanvasStage() {
  const { state, dispatch } = useEditor()
  const is2d = state.activeTab === 'schematic' || state.activeTab === 'pcb'

  return (
    <section className="relative h-full min-h-0 overflow-hidden" aria-label={`${state.activeTab} stage`}>
      {state.activeTab === 'schematic' && <SchematicStage />}
      {state.activeTab === 'pcb' && <PcbStage />}
      {state.activeTab === '3d' && <ModelStage mode="3d" />}
      {state.activeTab === 'mech' && <ModelStage mode="mech" />}
      {state.activeTab === 'code' && <CodeStage />}

      {is2d && (
        <>
          <div className="absolute left-3 top-3 z-10 flex flex-col gap-1 rounded-lg border border-border bg-panel/95 p-1 shadow-md backdrop-blur">
            <Button variant="ghost" size="icon" aria-label="Grid" className={cn(state.gridVisible && 'bg-imaan/15 text-imaan')} onClick={() => dispatch({ type: 'TOGGLE_GRID' })}><Grid3X3 className="size-4" /></Button>
            <Button variant="ghost" size="icon" aria-label="Crosshair" className={cn(state.crosshair !== 'off' && 'bg-imaan/15 text-imaan')} onClick={() => dispatch({ type: 'SET_CROSSHAIR', crosshair: state.crosshair === 'off' ? 'small' : 'off' })}><Crosshair className="size-4" /></Button>
            <Button variant="ghost" size="icon" aria-label="Markers" className={cn(state.markersVisible && 'bg-imaan/15 text-imaan')} onClick={() => dispatch({ type: 'TOGGLE_MARKERS' })}><Eye className="size-4" /></Button>
          </div>
          <ToolPalette />
          <ZoomControls />
        </>
      )}
    </section>
  )
}
