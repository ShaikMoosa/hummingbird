'use client'

import { Check, X } from 'lucide-react'
import { Button } from '@/components/ui/button'

export function ImaanProposalCard({
  summary,
  tool,
  busy,
  onApprove,
  onReject,
}: {
  summary: string
  tool: string
  busy: boolean
  onApprove: () => void
  onReject: () => void
}) {
  return (
    <div className="rounded-lg border border-plan/40 bg-card p-3" role="group" aria-label="Plan proposal">
      <p className="text-[10px] font-medium text-plan">Approval required · {tool}</p>
      <p className="mt-1 text-xs leading-relaxed">{summary}</p>
      <div className="mt-2 flex gap-2">
        <Button size="sm" disabled={busy} onClick={onApprove}><Check className="size-3.5" />Approve</Button>
        <Button size="sm" variant="outline" disabled={busy} onClick={onReject}><X className="size-3.5" />Reject</Button>
      </div>
    </div>
  )
}