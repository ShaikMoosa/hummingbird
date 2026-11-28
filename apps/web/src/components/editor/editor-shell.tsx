'use client'

import { cn } from '@/lib/utils'
import { CommandPalette } from './command-palette'
import { EditorProvider, useEditor } from './editor-provider'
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
            <div className="flex h-10 items-center gap-2 border-b border-border px-3 text-xs font-medium">
              <span className="size-1.5 rounded-full bg-inky" />
              Inky
            </div>
          </aside>
        )}
        <main className="min-h-0 bg-stage-schematic" aria-label="Design canvas">
          <div className="grid h-full place-items-center">
            <div className="rounded-lg border border-sheet-ink/10 bg-stage-schematic px-6 py-4 text-center shadow-sm">
              <p className="font-serif text-2xl text-sheet-ink">{state.activeTab}</p>
              <p className="mt-1 text-xs text-sheet-ink/60">Reference design stage</p>
            </div>
          </div>
        </main>
        {state.inspectorVisible && (
          <aside role="complementary" aria-label="Inspector" className="min-h-0 border-l border-border bg-panel" />
        )}
      </div>
      <StatusBar />
      <CommandPalette />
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
