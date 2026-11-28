import { CircuitBoard, MessageSquare, PanelRight } from 'lucide-react'
import { Button } from '@/components/ui/button'

export function EditorShell() {
  return (
    <div className="grid h-dvh grid-rows-[64px_1fr_28px] overflow-hidden bg-background text-foreground">
      <header role="banner" className="flex items-center gap-4 border-b border-border bg-panel px-4">
        <div className="flex items-center gap-2 text-sm font-semibold">
          <CircuitBoard className="size-4 text-inky" />
          HummingPCB
        </div>
        <div className="text-xs text-muted-foreground">Reference / ATtiny85 USB-C RGB LED Bar</div>
        <Button variant="ghost" size="icon" aria-label="Toggle inspector">
          <PanelRight className="size-4" />
        </Button>
      </header>

      <div className="grid min-h-0 grid-cols-[360px_1fr_280px]">
        <aside role="complementary" aria-label="Inky panel" className="border-r border-border bg-panel">
          <div className="flex h-10 items-center gap-2 border-b border-border px-3 text-xs font-medium">
            <MessageSquare className="size-3.5 text-inky" />
            Inky
          </div>
        </aside>
        <main className="min-h-0 bg-stage-schematic" aria-label="Design canvas" />
        <aside role="complementary" aria-label="Inspector" className="border-l border-border bg-panel" />
      </div>

      <footer role="contentinfo" className="flex items-center justify-between border-t border-border bg-panel px-3 font-mono text-[10px] text-muted-foreground">
        <span>19 components · 17 nets</span>
        <span>ERC 0 · DRC 0 · Saved</span>
      </footer>
    </div>
  )
}
