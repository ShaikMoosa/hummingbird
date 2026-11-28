'use client'

import { Download, FileArchive, FileCode2, FileSpreadsheet } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { useEditor } from '../editor-provider'

const formats = [
  { name: 'KiCad project', detail: '.zip · schematic, board and libraries', icon: FileArchive },
  { name: 'Gerbers and drill', detail: '.zip · fabrication files', icon: FileArchive },
  { name: 'Bill of materials', detail: '.csv · LCSC part numbers', icon: FileSpreadsheet },
  { name: 'Pick-and-place', detail: '.csv · CPL', icon: FileSpreadsheet },
  { name: 'Schematic PDF', detail: '.pdf · every page', icon: FileCode2 },
  { name: '3D model', detail: '.step · populated board', icon: FileCode2 },
]

export function DownloadDialog() {
  const { state, dispatch } = useEditor()
  return (
    <Dialog open={state.dialog === 'download'} onOpenChange={(open) => !open && dispatch({ type: 'CLOSE_DIALOG' })}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Download files</DialogTitle>
          <DialogDescription>This UI milestone previews the available formats. Rust-engine downloads are not connected yet.</DialogDescription>
        </DialogHeader>
        <div className="space-y-1">
          {formats.map(({ name, detail, icon: Icon }) => (
            <div key={name} className="flex items-center gap-3 rounded-lg border border-border p-3">
              <Icon className="size-4 text-inky" />
              <div className="min-w-0 flex-1"><p className="text-sm font-medium">{name}</p><p className="text-xs text-muted-foreground">{detail}</p></div>
              <Button variant="outline" size="sm" disabled><Download className="size-3.5" />Download</Button>
            </div>
          ))}
        </div>
      </DialogContent>
    </Dialog>
  )
}
