'use client'

import { FileCode2, FileJson, Folder, FolderOpen } from 'lucide-react'

const files = [
  { name: 'design.kicad_sch', type: 'Schematic' },
  { name: 'routed.kicad_pcb', type: 'PCB' },
  { name: 'design.json', type: 'Design state' },
  { name: 'requirements.json', type: 'Requirements' },
  { name: 'IMAAN.md', type: 'Agent notes' },
  { name: 'board.glb', type: '3D model' },
  { name: 'schematic.svg', type: 'Preview' },
]

export function FilesTab() {
  return (
    <div className="p-3 text-xs">
      <div className="mb-3 flex items-center gap-1.5 font-medium"><FolderOpen className="size-3.5" />PROJECT</div>
      <div className="space-y-1">
        {files.map((file) => (
          <div key={file.name} className="flex items-center gap-2 rounded px-2 py-1.5 hover:bg-accent">
            {file.type === 'Design state' || file.type === 'Requirements' ? <FileJson className="size-3.5 text-muted-foreground" /> : <FileCode2 className="size-3.5 text-muted-foreground" />}
            <span className="min-w-0 flex-1 truncate font-mono text-[10px]">{file.name}</span>
            <span className="text-[9px] text-muted-foreground">{file.type}</span>
          </div>
        ))}
      </div>
      <div className="mt-4 rounded-md border border-dashed border-border p-3 text-[10px] text-muted-foreground">Generated files are read-only in this UI milestone.</div>
    </div>
  )
}
