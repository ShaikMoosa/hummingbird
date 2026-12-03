'use client'

import { ArrowLeft, FileQuestion } from 'lucide-react'
import { Button } from '@/components/ui/button'

export function ErrorState({ title = 'Project not found', message = 'This project is not available in the reference workspace.' }: { title?: string; message?: string }) {
  return (
    <main className="grid h-dvh place-items-center bg-background p-6 text-foreground">
      <div className="max-w-md rounded-xl border border-border bg-panel p-6 text-center shadow-lg">
        <FileQuestion className="mx-auto size-8 text-imaan" />
        <h1 className="mt-4 font-serif text-2xl">{title}</h1>
        <p className="mt-2 text-sm text-muted-foreground">{message}</p>
        <Button className="mt-5" onClick={() => { window.location.href = '/editor/reference' }}><ArrowLeft className="size-4" />Back to reference board</Button>
      </div>
    </main>
  )
}
