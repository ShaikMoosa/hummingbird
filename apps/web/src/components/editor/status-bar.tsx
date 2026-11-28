'use client'

import { Check, Grid3X3 } from 'lucide-react'
import type { ErcResult } from '@engine/server/engine'
import type { AsyncState } from '@/types/editor'
import { referenceProject } from '@/data/reference-plan'
import { useEditor } from './editor-provider'

function CheckIndicator({ label, check, running }: { label: 'ERC' | 'DRC'; check: AsyncState<ErcResult>; running: boolean }) {
  if (running) return <span className="text-warning" role="status">Checking {label}…</span>
  if (check.status === 'error') return <span className="text-destructive" title={check.error}>{label} error</span>
  if (check.status === 'success' && check.result) {
    const { errors, warnings } = check.result
    const unconnected = 'unconnected' in check.result && typeof check.result.unconnected === 'number'
      ? check.result.unconnected
      : null
    return (
      <span className="flex items-center gap-1" title={check.result.violations.map((violation) => violation.description).join('\n') || 'No violations'}>
        <span className={errors > 0 ? 'text-destructive' : 'text-success'}>{label} {errors}</span>
        {warnings > 0 && <span className="text-warning">{warnings}w</span>}
        {unconnected !== null && unconnected > 0 && <span className="text-destructive">{unconnected} unconnected</span>}
      </span>
    )
  }
  return <span>{label} —</span>
}

export function StatusBar() {
  const { state, dispatch } = useEditor()
  const units = ['mil', 'mm', 'in'] as const
  const engineOffline = state.engineStatus.status === 'error'
    || (state.engineStatus.status === 'success' && (!state.engineStatus.result?.engine.available || !state.engineStatus.result.kicad.available))

  return (
    <footer role="contentinfo" className="flex h-7 items-center justify-between gap-3 overflow-hidden border-t border-border bg-panel px-3 font-mono text-[10px] text-muted-foreground">
      <div className="flex min-w-0 items-center gap-3">
        <button className="hover:text-foreground" onClick={() => dispatch({ type: 'TOGGLE_GRID' })} aria-label="Toggle grid">
          <Grid3X3 className={`size-3 ${state.gridVisible ? 'text-foreground' : 'text-text-dim'}`} />
        </button>
        <span className="hidden sm:inline">grid 50.0</span>
        <span>zoom {state.zoom}%</span>
        <span className="hidden truncate md:inline">{state.selectedRef ?? 'nothing selected'}</span>
      </div>
      <div className="flex shrink-0 items-center gap-3" aria-live="polite">
        {engineOffline && <span className="text-destructive" title={state.engineStatus.error ?? 'Rust engine or KiCad is unavailable'}>Engine offline</span>}
        {state.operation === 'build' && <span className="text-warning" role="status">Build {state.job?.stage ?? 'queued'}…</span>}
        {state.operation !== 'build' && state.job?.stage === 'failed' && <span className="text-destructive" title={state.job.error}>Build failed</span>}
        {state.operation === 'schematic'
          ? <span className="text-warning" role="status">Regenerating schematic…</span>
          : <CheckIndicator label="ERC" check={state.checks.erc} running={state.operation === 'erc'} />}
        <CheckIndicator label="DRC" check={state.checks.drc} running={state.operation === 'drc'} />
        <span className="hidden lg:inline">{referenceProject.components} parts · {referenceProject.nets} nets</span>
        <div className="hidden items-center gap-1 sm:flex">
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
