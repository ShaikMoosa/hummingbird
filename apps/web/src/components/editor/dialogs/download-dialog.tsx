'use client'

import { useState } from 'react'
import { Download, FileArchive, FileCode2, FileSpreadsheet, Loader2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { downloadFile } from '@/lib/download'
import { useEditor } from '../editor-provider'

interface DownloadFormat {
  key: string
  name: string
  detail: string
  filename: string
  icon: typeof FileArchive
  available?: boolean
}

const formats: DownloadFormat[] = [
  { key: 'kicad', name: 'KiCad project', detail: '.zip · schematic, board, project and plan', filename: 'reference-kicad.zip', icon: FileArchive },
  { key: 'gerbers', name: 'Gerbers and drill', detail: '.zip · fabrication, Excellon, BOM and CPL', filename: 'reference-manufacturing.zip', icon: FileArchive },
  { key: 'bom', name: 'Bill of materials', detail: '.csv · LCSC part numbers', filename: 'reference-bom.csv', icon: FileSpreadsheet },
  { key: 'cpl', name: 'Pick-and-place', detail: '.csv · component coordinates', filename: 'reference-cpl.csv', icon: FileSpreadsheet },
  { key: 'schematic-pdf', name: 'Schematic PDF', detail: '.pdf · every page', filename: 'reference-schematic.pdf', icon: FileCode2 },
  { key: 'step', name: '3D model', detail: '.step · not available in this milestone', filename: '', icon: FileCode2, available: false },
]

export function DownloadDialog() {
  const { state, dispatch } = useEditor()
  const [pending, setPending] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  const download = async (format: DownloadFormat) => {
    if (format.available === false) return
    setPending(format.key)
    setError(null)
    try {
      await downloadFile(`/api/exports/${format.key}?project=${encodeURIComponent(state.projectId)}`, format.filename)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Export failed')
    } finally {
      setPending(null)
    }
  }

  return (
    <Dialog open={state.dialog === 'download'} onOpenChange={(open) => !open && dispatch({ type: 'CLOSE_DIALOG' })}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Download files</DialogTitle>
          <DialogDescription>Download real KiCad and manufacturing files generated locally by the Rust engine.</DialogDescription>
        </DialogHeader>
        <div className="space-y-1">
          {formats.map((format) => {
            const Icon = format.icon
            const available = format.available !== false
            return (
              <div key={format.key} className="flex items-center gap-3 rounded-lg border border-border p-3">
                <Icon className="size-4 text-imaan" />
                <div className="min-w-0 flex-1"><p className="text-sm font-medium">{format.name}</p><p className="text-xs text-muted-foreground">{format.detail}</p></div>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={!available || pending !== null}
                  onClick={() => void download(format)}
                >
                  {pending === format.key ? <Loader2 className="size-3.5 animate-spin" /> : <Download className="size-3.5" />}
                  {pending === format.key ? 'Preparing…' : 'Download'}
                </Button>
              </div>
            )
          })}
        </div>
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      </DialogContent>
    </Dialog>
  )
}
