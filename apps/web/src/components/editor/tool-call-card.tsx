'use client'

import { Check, Loader2, Wrench, X } from 'lucide-react'
import { cn } from '@/lib/utils'

export function ToolCallCard({ label, status = 'done' }: { label: string; status?: 'running' | 'done' | 'error' | 'awaiting_approval' }) {
  return (
    <div className="flex items-center gap-2 rounded-md border border-border bg-card px-2.5 py-2 text-[11px] text-muted-foreground">
      <Wrench className="size-3 text-imaan" />
      <span className="flex-1 truncate">{label}</span>
      {status === 'running' || status === 'awaiting_approval' ? <Loader2 className="size-3 animate-spin text-imaan" /> : status === 'error' ? <X className="size-3 text-destructive" /> : <Check className="size-3 text-success" />}
    </div>
  )
}
