'use client'

import { WifiOff } from 'lucide-react'
import { cn } from '@/lib/utils'
import { useOnlineStatus } from '@/hooks/use-online-status'
import { CanvasStage } from './canvas-stage'
import { CommandPalette } from './command-palette'
import { DownloadDialog } from './dialogs/download-dialog'
import { ErrorState } from './error-state'
import { HistoryDialog } from './dialogs/history-dialog'
import { ShareDialog } from './dialogs/share-dialog'
import { ShortcutsDialog } from './dialogs/shortcuts-dialog'
import { EditorProvider, useEditor } from './editor-provider'
import { ImaanPanel } from './imaan-panel'
import { InspectorPanel } from './inspector-panel'
import { StatusBar } from './status-bar'
import { TopBar } from './top-bar'

function ShellContent() {
  const { state, dispatch } = useEditor()
  const online = useOnlineStatus()
  const columns = state.imaanVisible
    ? state.inspectorVisible
      ? 'grid-cols-[360px_1fr_280px]'
      : 'grid-cols-[360px_1fr]'
    : state.inspectorVisible
      ? 'grid-cols-[1fr_280px]'
      : 'grid-cols-1'

  return (
    <div className="grid h-dvh grid-rows-[64px_1fr_28px] overflow-hidden bg-background text-foreground">
      <TopBar />
      <div className={cn('grid min-h-0 max-lg:grid-cols-1', columns)}>
        {state.imaanVisible && (
          <aside role="complementary" aria-label="Imaan panel" className="min-h-0 border-r border-border bg-panel max-lg:fixed max-lg:inset-y-16 max-lg:left-0 max-lg:z-40 max-lg:w-[360px] max-lg:shadow-xl">
            <ImaanPanel />
          </aside>
        )}
        <main className="min-h-0" aria-label="Design canvas">
          <CanvasStage />
        </main>
        {state.inspectorVisible && (
          <aside role="complementary" aria-label="Inspector" className="min-h-0 border-l border-border bg-panel max-lg:fixed max-lg:inset-y-16 max-lg:right-0 max-lg:z-40 max-lg:w-[280px] max-lg:shadow-xl">
            <InspectorPanel />
          </aside>
        )}
      </div>
      {(state.imaanVisible || state.inspectorVisible) && (
        <button className="fixed inset-0 z-30 bg-background/60 lg:hidden" aria-label="Close panels" onClick={() => { dispatch({ type: 'TOGGLE_IMAAN' }); dispatch({ type: 'TOGGLE_INSPECTOR' }) }} />
      )}
      {!online && (
        <div role="status" className="fixed left-1/2 top-20 z-50 flex -translate-x-1/2 items-center gap-2 rounded-full border border-warning/30 bg-panel px-3 py-1.5 text-xs text-warning shadow-lg">
          <WifiOff className="size-3.5" />Offline — reference assets remain available.
        </div>
      )}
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
  if (projectId !== 'reference') {
    return <ErrorState />
  }
  return (
    <EditorProvider projectId={projectId}>
      <ShellContent />
    </EditorProvider>
  )
}
