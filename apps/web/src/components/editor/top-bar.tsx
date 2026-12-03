'use client'

import {
  ChevronDown,
  Download,
  History,
  MessageSquare,
  PanelRight,
  Redo2,
  RefreshCw,
  Share2,
  Undo2,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { referenceProject } from '@/data/reference-plan'
import { useEditor } from './editor-provider'
import { WorkspaceTabs } from './workspace-tabs'

function Menu({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="sm" className="px-2 text-muted-foreground">
          {label}
          <ChevronDown className="size-3" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent>{children}</DropdownMenuContent>
    </DropdownMenu>
  )
}

export function TopBar() {
  const { state, dispatch, runErc, runDrc, regenerateSchematic, startBuild } = useEditor()
  const open = (dialog: 'commands' | 'share' | 'download' | 'history' | 'shortcuts') => dispatch({ type: 'OPEN_DIALOG', dialog })

  return (
    <header role="banner" className="flex h-16 items-center gap-3 border-b border-border bg-panel px-3">
      <div className="mr-1 flex items-center gap-2 text-xs font-semibold md:hidden">HummingPCB</div>
      <div className="hidden min-w-0 items-center gap-2 text-xs md:flex">
        <span className="font-semibold text-foreground">HummingPCB</span>
        <span className="text-text-dim">/</span>
        <span className="text-muted-foreground">Reference</span>
        <span className="text-text-dim">/</span>
        <span className="truncate font-medium text-foreground">{referenceProject.name}</span>
      </div>

      <div className="hidden items-center gap-0.5 xl:flex">
        <Menu label="File">
          <DropdownMenuItem onSelect={() => open('download')}>Download files…</DropdownMenuItem>
          <DropdownMenuItem onSelect={() => open('download')}>Bill of materials…</DropdownMenuItem>
          <DropdownMenuItem disabled>Import board outline from DXF…</DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={() => open('share')}>Share…</DropdownMenuItem>
          <DropdownMenuItem disabled>Publish to Circuit World…</DropdownMenuItem>
          <DropdownMenuItem onSelect={() => dispatch({ type: 'SET_SAVED', saved: true })}>Save now</DropdownMenuItem>
        </Menu>
        <Menu label="Edit">
          <DropdownMenuItem onSelect={() => dispatch({ type: 'UNDO' })} disabled={!state.canUndo}>Undo</DropdownMenuItem>
          <DropdownMenuItem onSelect={() => dispatch({ type: 'REDO' })} disabled={!state.canRedo}>Redo</DropdownMenuItem>
          <DropdownMenuItem onSelect={() => open('history')}>History…</DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem disabled>Use KiCad schematic appearance</DropdownMenuItem>
          <DropdownMenuItem disabled>Use Altium schematic appearance</DropdownMenuItem>
          <DropdownMenuItem disabled>Use Dark schematic appearance</DropdownMenuItem>
        </Menu>
        <Menu label="View">
          <DropdownMenuItem onSelect={() => dispatch({ type: 'SET_TAB', tab: 'schematic' })}>Go to schematic</DropdownMenuItem>
          <DropdownMenuItem onSelect={() => dispatch({ type: 'SET_TAB', tab: 'pcb' })}>Go to PCB</DropdownMenuItem>
          <DropdownMenuItem onSelect={() => dispatch({ type: 'SET_TAB', tab: '3d' })}>Go to 3D</DropdownMenuItem>
          <DropdownMenuItem onSelect={() => dispatch({ type: 'SET_TAB', tab: 'mech' })}>Go to product view</DropdownMenuItem>
          <DropdownMenuItem onSelect={() => dispatch({ type: 'SET_TAB', tab: 'code' })}>Go to code</DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={() => dispatch({ type: 'TOGGLE_GRID' })}>Toggle grid</DropdownMenuItem>
          <DropdownMenuItem onSelect={() => dispatch({ type: 'TOGGLE_MARKERS' })}>Toggle ERC/DRC markers</DropdownMenuItem>
          <DropdownMenuItem onSelect={() => dispatch({ type: 'SET_ZOOM', zoom: 100 })}>Zoom to fit</DropdownMenuItem>
          <DropdownMenuItem onSelect={() => dispatch({ type: 'TOGGLE_IMAAN' })}>Toggle Imaan panel</DropdownMenuItem>
          <DropdownMenuItem onSelect={() => dispatch({ type: 'TOGGLE_INSPECTOR' })}>Toggle inspector</DropdownMenuItem>
        </Menu>
        <Menu label="Place">
          <DropdownMenuItem onSelect={() => dispatch({ type: 'SET_TOOL', tool: 'symbol' })}>Add symbol</DropdownMenuItem>
          <DropdownMenuItem onSelect={() => dispatch({ type: 'SET_TOOL', tool: 'power' })}>Add power port</DropdownMenuItem>
          <DropdownMenuItem onSelect={() => dispatch({ type: 'SET_TOOL', tool: 'wire' })}>Wire tool</DropdownMenuItem>
          <DropdownMenuItem onSelect={() => dispatch({ type: 'SET_TOOL', tool: 'bus' })}>Bus wire</DropdownMenuItem>
          <DropdownMenuItem onSelect={() => dispatch({ type: 'SET_TOOL', tool: 'label' })}>Net label</DropdownMenuItem>
          <DropdownMenuItem onSelect={() => dispatch({ type: 'SET_TOOL', tool: 'no-connect' })}>No-connect flag</DropdownMenuItem>
          <DropdownMenuItem onSelect={() => dispatch({ type: 'SET_TOOL', tool: 'text' })}>Text note</DropdownMenuItem>
          <DropdownMenuItem onSelect={() => dispatch({ type: 'SET_TOOL', tool: 'part' })}>Add footprint</DropdownMenuItem>
          <DropdownMenuItem onSelect={() => dispatch({ type: 'SET_TOOL', tool: 'route' })}>Route tool</DropdownMenuItem>
          <DropdownMenuItem onSelect={() => dispatch({ type: 'SET_TOOL', tool: 'via' })}>Via tool</DropdownMenuItem>
          <DropdownMenuItem onSelect={() => dispatch({ type: 'SET_TOOL', tool: 'pour' })}>Copper pour</DropdownMenuItem>
        </Menu>
        <Menu label="Tools">
          <DropdownMenuItem onSelect={() => void runDrc()} disabled={state.operation !== null}>Run DRC</DropdownMenuItem>
          <DropdownMenuItem onSelect={() => void runErc()} disabled={state.operation !== null}>Run ERC</DropdownMenuItem>
          <DropdownMenuItem onSelect={() => void startBuild()} disabled={state.operation !== null}>Auto-route remaining</DropdownMenuItem>
          <DropdownMenuItem onSelect={() => void regenerateSchematic()} disabled={state.operation !== null}>Regenerate schematic</DropdownMenuItem>
          <DropdownMenuItem disabled>Schematic-only mode</DropdownMenuItem>
          <DropdownMenuItem disabled>Re-place every footprint</DropdownMenuItem>
          <DropdownMenuItem disabled>Fix shorts</DropdownMenuItem>
        </Menu>
        <Menu label="Help">
          <DropdownMenuItem onSelect={() => open('shortcuts')}>Keyboard shortcuts</DropdownMenuItem>
          <DropdownMenuItem disabled>Ask Imaan about selection</DropdownMenuItem>
          <DropdownMenuItem onSelect={() => open('commands')}>All commands…</DropdownMenuItem>
        </Menu>
      </div>

      <div className="ml-auto flex items-center gap-1">
        <Button variant="ghost" size="sm" className="hidden text-muted-foreground md:inline-flex" onClick={() => open('commands')}>
          <span>Commands</span>
          <kbd className="rounded border border-border px-1 font-mono text-[10px]">Ctrl K</kbd>
        </Button>
        <WorkspaceTabs />
        <Button variant="ghost" size="icon" aria-label="Undo" className="hidden md:inline-flex" disabled={!state.canUndo} onClick={() => dispatch({ type: 'UNDO' })}><Undo2 className="size-4" /></Button>
        <Button variant="ghost" size="icon" aria-label="Redo" className="hidden md:inline-flex" disabled={!state.canRedo} onClick={() => dispatch({ type: 'REDO' })}><Redo2 className="size-4" /></Button>
        <Button variant="ghost" size="icon" aria-label="History" className="hidden md:inline-flex" onClick={() => open('history')}><History className="size-4" /></Button>
        <Button variant="ghost" size="icon" aria-label="Refresh" className="hidden md:inline-flex" onClick={() => dispatch({ type: 'SET_SAVED', saved: true })}><RefreshCw className="size-4" /></Button>
        <Button variant="ghost" size="icon" aria-label="Download" className="hidden md:inline-flex" onClick={() => open('download')}><Download className="size-4" /></Button>
        <Button variant="ghost" size="icon" aria-label="Toggle Imaan panel" className="lg:hidden" onClick={() => dispatch({ type: 'TOGGLE_IMAAN' })}><MessageSquare className="size-4" /></Button>
        <Button variant="outline" size="sm" onClick={() => open('share')}><Share2 className="size-3.5" /><span className="hidden sm:inline">Share</span></Button>
        <Button variant="ghost" size="icon" aria-label="Toggle inspector" onClick={() => dispatch({ type: 'TOGGLE_INSPECTOR' })}><PanelRight className="size-4" /></Button>
        <div className="hidden size-7 place-items-center rounded-full bg-imaan/20 text-[10px] font-semibold text-imaan ring-1 ring-imaan/40 sm:grid">SM</div>
      </div>
    </header>
  )
}
