'use client'

import { useState } from 'react'
import { Link2, Mail, Share2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { useEditor } from '../editor-provider'

export function ShareDialog() {
  const { state, dispatch } = useEditor()
  const [email, setEmail] = useState('')
  const [linkEnabled, setLinkEnabled] = useState(false)
  const [notice, setNotice] = useState('')

  return (
    <Dialog open={state.dialog === 'share'} onOpenChange={(open) => !open && dispatch({ type: 'CLOSE_DIALOG' })}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Share project</DialogTitle>
          <DialogDescription>Invite collaborators or publish a public snapshot. Engine-backed sharing arrives in a later milestone.</DialogDescription>
        </DialogHeader>
        <div className="flex gap-2">
          <Mail className="mt-2 size-4 text-muted-foreground" />
          <Input aria-label="Invite by email" placeholder="Invite by email" value={email} onChange={(event) => setEmail(event.target.value)} />
          <Button disabled={!email.includes('@')} onClick={() => setNotice('Invite captured locally.')}>Invite</Button>
        </div>
        <div className="rounded-lg border border-border p-3">
          <div className="flex items-center justify-between">
            <div><p className="text-sm font-medium">Invite link</p><p className="text-xs text-muted-foreground">Anyone with the link can view.</p></div>
            <Button variant={linkEnabled ? 'secondary' : 'outline'} size="sm" onClick={() => setLinkEnabled((value) => !value)}><Link2 className="size-3.5" />{linkEnabled ? 'On' : 'Off'}</Button>
          </div>
        </div>
        <div className="rounded-lg border border-border p-3">
          <p className="text-sm font-medium">Circuit World</p>
          <p className="mt-1 text-xs text-muted-foreground">Publish a public copy anyone can open and fork.</p>
          <Button variant="outline" size="sm" className="mt-2" disabled><Share2 className="size-3.5" />Publish…</Button>
        </div>
        <p className="text-xs text-muted-foreground">0 of 5 invited · Reference-only mode</p>
        {notice && <p className="text-xs text-success" role="status">{notice}</p>}
      </DialogContent>
    </Dialog>
  )
}
