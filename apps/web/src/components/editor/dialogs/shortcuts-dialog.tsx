'use client'

import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { useEditor } from '../editor-provider'

const shortcuts = [
  ['Command palette', 'Ctrl / ⌘ K'],
  ['Undo', 'Ctrl / ⌘ Z'],
  ['Redo', 'Ctrl / ⌘ ⇧ Z'],
  ['Select tool', 'Esc'],
  ['Pan', 'H'],
  ['Wire / route', 'W / X'],
  ['Add symbol / part', 'A'],
  ['Zoom to fit', 'F'],
  ['Toggle grid', '⇧ G'],
]

export function ShortcutsDialog() {
  const { state, dispatch } = useEditor()
  return (
    <Dialog open={state.dialog === 'shortcuts'} onOpenChange={(open) => !open && dispatch({ type: 'CLOSE_DIALOG' })}>
      <DialogContent>
        <DialogHeader><DialogTitle>Keyboard shortcuts</DialogTitle><DialogDescription>Editor shortcuts for the first UI milestone.</DialogDescription></DialogHeader>
        <div className="space-y-1">
          {shortcuts.map(([label, keys]) => <div key={label} className="flex items-center justify-between rounded px-2 py-1.5 text-sm"><span>{label}</span><kbd className="rounded border border-border px-2 py-0.5 font-mono text-[10px] text-muted-foreground">{keys}</kbd></div>)}
        </div>
      </DialogContent>
    </Dialog>
  )
}
