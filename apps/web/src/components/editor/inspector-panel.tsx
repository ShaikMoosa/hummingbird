'use client'

import { SlidersHorizontal } from 'lucide-react'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { useEditor } from './editor-provider'
import type { InspectorTab } from '@/types/editor'
import { FilesTab } from './inspector/files-tab'
import { MakeTab } from './inspector/make-tab'
import { ObjectsTab } from './inspector/objects-tab'
import { SetupTab } from './inspector/setup-tab'

const tabs: Array<{ value: InspectorTab; label: string }> = [
  { value: 'objects', label: 'Objects' },
  { value: 'setup', label: 'Setup' },
  { value: 'files', label: 'Files' },
  { value: 'make', label: 'Make' },
]

export function InspectorPanel() {
  const { state, dispatch } = useEditor()
  return (
    <section className="flex h-full min-h-0 flex-col bg-panel" aria-label="Inspector">
      <div className="flex h-10 items-center gap-2 border-b border-border px-3 text-xs font-medium"><SlidersHorizontal className="size-3.5" />Inspector</div>
      <Tabs value={state.inspectorTab} onValueChange={(value) => dispatch({ type: 'SET_INSPECTOR_TAB', tab: value as InspectorTab })} className="flex min-h-0 flex-1 flex-col">
        <TabsList className="grid grid-cols-4 border-b border-border px-1 py-1">
          {tabs.map((tab) => <TabsTrigger key={tab.value} value={tab.value}>{tab.label}</TabsTrigger>)}
        </TabsList>
        <div className="min-h-0 flex-1 overflow-y-auto">
          <TabsContent value="objects"><ObjectsTab /></TabsContent>
          <TabsContent value="setup"><SetupTab /></TabsContent>
          <TabsContent value="files"><FilesTab /></TabsContent>
          <TabsContent value="make"><MakeTab /></TabsContent>
        </div>
      </Tabs>
    </section>
  )
}
