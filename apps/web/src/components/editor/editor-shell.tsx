'use client'

import { cn } from '@/lib/utils'
import { CanvasStage } from './canvas-stage'
import { CommandPalette } from './command-palette'
import { DownloadDialog } from './dialogs/download-dialog'
import { HistoryDialog } from './dialogs/history-dialog'
import { ShareDialog } from './dialogs/share-dialog'
import { ShortcutsDialog } from './dialogs/shortcuts-dialog'
import { EditorProvider, useEditor } from './editor-provider'
import { InkyPanel } from './inky-panel'
import { InspectorPanel } from './inspector-panel'
import { StatusBar } from './status-bar'
import { TopBar } from './top-bar'

function ShellContent() {
  const { state } = useEditor()
  const columns = state.inkyVisible
    ? state.inspectorVisible
      ? 'grid-cols-[360px_1fr_280px]'
      : 'grid-cols-[360px_1fr]'
    : state.inspectorVisible
      ? 'grid-cols-[1fr_280px]'
      : 'grid-cols-[1fr]'

  return (
    <div className="grid h-dvh grid-rows-[64px_1fr_28px] overflow-hidden bg-background text-foreground">
      <TopBar />
      <div className={cn('grid min-h-0', columns)}>
        {state.inkyVisible && (
          <aside role="complementary" aria-label="Inky panel" className="min-h-0 border-r border-border bg-panel">
            <InkyPanel />
          </aside>
        )}
        <main className="min-h-0" aria-label="Design canvas">
          <CanvasStage />
        </main>
        {state.inspectorVisible && (
          <aside role="complementary" aria-label="Inspector" className="min-h-0 border-l border-border bg-panel">
            <InspectorPanel />
          </aside>
        )}
      </div>
      <StatusBar />
      <CommandPalette />
      <ShareDialog />
      <DownloadDialog />
      <HistoryDialog />
      <ShortcutsDialog />
    </div>
  )
}

export function EditorShell({ projectId = 'reference' }: { projectId?: string }) {
  return (
    <EditorProvider projectId={projectId}>
      <ShellContent />
    </EditorProvider>
  )
}
