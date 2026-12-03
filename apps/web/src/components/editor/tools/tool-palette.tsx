'use client'

import {
  Cable,
  CirclePlus,
  Hand,
  MousePointer2,
  Move,
  Pentagon,
  Ruler,
  Tag,
  Type,
  Zap,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { useEditor } from '../editor-provider'
import type { EditorTool } from '@/types/editor'

const schematicTools: Array<{ tool: EditorTool; label: string; icon: typeof MousePointer2 }> = [
  { tool: 'select', label: 'Select', icon: MousePointer2 },
  { tool: 'hand', label: 'Hand', icon: Hand },
  { tool: 'wire', label: 'Wire', icon: Cable },
  { tool: 'bus', label: 'Bus', icon: Move },
  { tool: 'power', label: 'Power', icon: Zap },
  { tool: 'label', label: 'Label', icon: Tag },
  { tool: 'no-connect', label: 'No connect', icon: CirclePlus },
  { tool: 'text', label: 'Text', icon: Type },
  { tool: 'symbol', label: 'Symbol', icon: Pentagon },
  { tool: 'measure', label: 'Measure', icon: Ruler },
]

const pcbTools: Array<{ tool: EditorTool; label: string; icon: typeof MousePointer2 }> = [
  { tool: 'select', label: 'Select', icon: MousePointer2 },
  { tool: 'hand', label: 'Hand', icon: Hand },
  { tool: 'part', label: 'Part', icon: Pentagon },
  { tool: 'route', label: 'Route', icon: Cable },
  { tool: 'via', label: 'Via', icon: CirclePlus },
  { tool: 'pour', label: 'Pour', icon: Zap },
  { tool: 'keepout', label: 'Keepout', icon: Move },
  { tool: 'outline', label: 'Outline', icon: Pentagon },
  { tool: 'text', label: 'Text', icon: Type },
  { tool: 'measure', label: 'Measure', icon: Ruler },
]

export function ToolPalette() {
  const { state, dispatch } = useEditor()
  const tools = state.activeTab === 'pcb' ? pcbTools : schematicTools
  return (
    <div className="absolute right-3 top-3 z-10 flex flex-col gap-1 rounded-lg border border-border bg-panel/95 p-1 shadow-md backdrop-blur">
      {tools.map(({ tool, label, icon: Icon }) => (
        <Button
          key={tool}
          variant="ghost"
          size="icon"
          aria-label={label}
          title={label}
          className={cn('size-8 text-muted-foreground', state.activeTool === tool && 'bg-imaan/15 text-imaan')}
          onClick={() => dispatch({ type: 'SET_TOOL', tool })}
        >
          <Icon className="size-4" />
        </Button>
      ))}
    </div>
  )
}
