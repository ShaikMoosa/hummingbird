'use client'

import { Box, CircuitBoard, Code2, Layers3, Wrench } from 'lucide-react'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { useEditor } from './editor-provider'
import type { EditorTab } from '@/types/editor'

const tabs: Array<{ value: EditorTab; label: string; icon: typeof CircuitBoard }> = [
  { value: 'schematic', label: 'Schematic', icon: CircuitBoard },
  { value: 'pcb', label: 'PCB', icon: Layers3 },
  { value: '3d', label: '3D', icon: Box },
  { value: 'mech', label: 'Mech', icon: Wrench },
  { value: 'code', label: 'Code', icon: Code2 },
]

export function WorkspaceTabs() {
  const { state, dispatch } = useEditor()
  return (
    <Tabs value={state.activeTab} onValueChange={(value) => dispatch({ type: 'SET_TAB', tab: value as EditorTab })}>
      <TabsList aria-label="Workspace views" className="h-9">
        {tabs.map(({ value, label, icon: Icon }) => (
          <TabsTrigger key={value} value={value} aria-label={label}>
            <Icon className="size-3.5" />
            <span className="hidden md:inline">{label}</span>
          </TabsTrigger>
        ))}
      </TabsList>
    </Tabs>
  )
}
