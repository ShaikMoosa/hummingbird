'use client'

import { History } from 'lucide-react'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { useEditor } from '../editor-provider'

const versions = [
  { label: 'Current reference design', detail: '19 components · 17 nets · 0 DRC errors' },
  { label: 'Routed board', detail: '0 unconnected · ground pour added' },
  { label: 'Placed components', detail: '19 footprints on 40 × 20 mm outline' },
  { label: 'Empty board', detail: '2-layer KiCad project' },
]

export function HistoryDialog() {
  const { state, dispatch } = useEditor()
  return (
    <Dialog open={state.dialog === 'history'} onOpenChange={(open) => !open && dispatch({ type: 'CLOSE_DIALOG' })}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>History</DialogTitle>
          <DialogDescription>Reference versions for the first UI milestone.</DialogDescription>
        </DialogHeader>
        <div className="space-y-2">
          {versions.map((version, index) => (
            <div key={version.label} className="flex items-center gap-3 rounded-lg border border-border p-3">
              <History className="size-4 text-imaan" />
              <div><p className="text-sm font-medium">{version.label}</p><p className="text-xs text-muted-foreground">{version.detail}</p></div>
              <span className="ml-auto font-mono text-[10px] text-muted-foreground">v{versions.length - index}</span>
            </div>
          ))}
        </div>
      </DialogContent>
    </Dialog>
  )
}
