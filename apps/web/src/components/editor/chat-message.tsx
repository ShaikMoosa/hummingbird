'use client'

import { Bot, User } from 'lucide-react'
import { cn } from '@/lib/utils'
import type { EditorMessage } from '@/types/editor'

export function ChatMessage({ message }: { message: EditorMessage }) {
  const isUser = message.role === 'user'
  return (
    <article className={cn('flex gap-2.5', isUser && 'flex-row-reverse')}>
      <div className={cn('mt-0.5 grid size-6 shrink-0 place-items-center rounded-full', isUser ? 'bg-accent text-accent-foreground' : 'bg-imaan/15 text-imaan')}>
        {isUser ? <User className="size-3" /> : <Bot className="size-3" />}
      </div>
      <div className={cn('min-w-0 flex-1 rounded-lg border px-3 py-2 text-xs leading-relaxed', isUser ? 'border-border bg-secondary' : 'border-border bg-card text-chat-prose')}>
        <p className="mb-1 text-[10px] font-medium text-muted-foreground">{isUser ? 'You' : 'Imaan'}</p>
        <p className="whitespace-pre-wrap">{message.text}</p>
      </div>
    </article>
  )
}
