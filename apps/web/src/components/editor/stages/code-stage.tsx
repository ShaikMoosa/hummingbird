'use client'

import { FileCode2, Folder, Play } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { referenceFirmware } from '@/data/reference-firmware'

export function CodeStage() {
  return (
    <section className="flex h-full min-h-0 bg-panel" aria-label="Code stage">
      <aside className="w-52 shrink-0 border-r border-border bg-panel">
        <div className="flex h-10 items-center gap-2 border-b border-border px-3 text-xs font-medium"><FileCode2 className="size-3.5 text-imaan" />Files</div>
        <div className="p-2 text-xs text-muted-foreground">
          <p className="flex items-center gap-1.5 px-1 py-1"><Folder className="size-3.5" />firmware</p>
          <p className="ml-5 flex items-center gap-1.5 px-1 py-1"><Folder className="size-3.5" />include</p>
          <p className="ml-5 flex items-center gap-1.5 px-1 py-1"><Folder className="size-3.5" />src</p>
          <p className="ml-9 rounded bg-accent px-2 py-1 text-foreground">main.cpp</p>
          <p className="ml-5 px-1 py-1">platformio.ini</p>
        </div>
      </aside>
      <div className="flex min-h-0 flex-1 flex-col">
        <div className="flex h-10 items-center gap-2 border-b border-border px-3 text-xs">
          <span className="font-mono">firmware/src/main.cpp</span>
          <span className="ml-auto rounded bg-success/10 px-2 py-0.5 text-[10px] text-success">Reference firmware</span>
          <Button variant="ghost" size="sm" disabled><Play className="size-3.5" />Simulate</Button>
        </div>
        <pre className="min-h-0 flex-1 overflow-auto bg-stage-pcb p-4 font-mono text-[11px] leading-relaxed text-muted-foreground"><code>{referenceFirmware}</code></pre>
      </div>
    </section>
  )
}
