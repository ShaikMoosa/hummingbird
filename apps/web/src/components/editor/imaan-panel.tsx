'use client'

import { useRef, useState } from 'react'
import { ArrowUp, Bot, Box, ChevronDown, Maximize2, Paperclip, Plus, Wrench } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { cn } from '@/lib/utils'
import { useEditor } from './editor-provider'
import { ChatMessage } from './chat-message'
import { ToolCallCard } from './tool-call-card'
import type { EditorMode } from '@/types/editor'

const modeLabels: Record<EditorMode, string> = {
  agent: 'Agent',
  plan: 'Plan',
  ask: 'Ask',
  comment: 'Comment',
}

const modeColors: Record<EditorMode, string> = {
  agent: 'text-foreground',
  plan: 'text-plan',
  ask: 'text-ask',
  comment: 'text-comment',
}

export function ImaanPanel() {
  const { state, dispatch } = useEditor()
  const fileRef = useRef<HTMLInputElement>(null)
  const [attachment, setAttachment] = useState<string | null>(null)
  const canSend = state.composer.trim().length > 0

  const send = () => {
    if (!canSend) return
    const text = state.composer.trim()
    const id = `${Date.now()}`
    dispatch({ type: 'ADD_MESSAGE', message: { id: `${id}-u`, role: 'user', text } })
    dispatch({ type: 'ADD_MESSAGE', message: { id: `${id}-t`, role: 'tool', text: 'Reference design loaded', status: 'done' } })
    dispatch({ type: 'ADD_MESSAGE', message: { id: `${id}-i`, role: 'imaan', text: 'Reference-only mode: this UI milestone does not execute engine work. Your message was captured locally.' } })
    dispatch({ type: 'SET_COMPOSER', value: '' })
    setAttachment(null)
  }

  return (
    <section className="flex h-full min-h-0 flex-col bg-panel" aria-label="Imaan panel">
      <div className="flex h-10 items-center gap-2 border-b border-border px-3">
        <Bot className="size-3.5 text-imaan" />
        <span className="text-xs font-medium">Imaan</span>
        <div className="ml-auto flex items-center gap-1">
          <Button variant="ghost" size="icon" aria-label="New chat" onClick={() => dispatch({ type: 'CLEAR_CHAT' })}><Plus className="size-3.5" /></Button>
          <Button variant="ghost" size="icon" aria-label="Full screen" onClick={() => document.documentElement.requestFullscreen?.()}><Maximize2 className="size-3.5" /></Button>
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto p-3" role="log" aria-label="Imaan messages">
        {state.messages.length === 0 ? (
          <div className="rounded-lg border border-dashed border-border bg-card/40 p-4">
            <div className="mb-2 grid size-8 place-items-center rounded-lg bg-imaan/10 text-imaan"><Wrench className="size-4" /></div>
            <h2 className="text-sm font-medium">Click a part, then ask</h2>
            <p className="mt-1 text-xs leading-relaxed text-muted-foreground">Select a component on the Schematic or PCB stage. This first UI milestone keeps chat local and does not run the Rust engine.</p>
            <Button variant="outline" size="sm" className="mt-3" onClick={() => dispatch({ type: 'SET_MODE', mode: 'comment' })}>Pin a question to a spot</Button>
          </div>
        ) : (
          <div className="space-y-3">
            {state.messages.map((message) =>
              message.role === 'tool' ? (
                <ToolCallCard key={message.id} label={message.text} status={message.status} />
              ) : (
                <ChatMessage key={message.id} message={message} />
              ),
            )}
          </div>
        )}
      </div>

      <div className="border-t border-border p-3">
        <div className="rounded-xl border border-border bg-composer p-2 shadow-sm focus-within:border-border-strong">
          <textarea
            aria-label="Tell Imaan what to do"
            value={state.composer}
            onChange={(event) => dispatch({ type: 'SET_COMPOSER', value: event.target.value })}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.shiftKey) {
                event.preventDefault()
                send()
              }
            }}
            placeholder="Tell Imaan what to do…"
            rows={3}
            className="w-full resize-none bg-transparent text-xs leading-relaxed text-foreground outline-none placeholder:text-muted-foreground"
          />
          {attachment && <p className="truncate px-1 pb-1 text-[10px] text-muted-foreground">Attached: {attachment}</p>}
          <div className="flex items-center gap-1">
            <input
              ref={fileRef}
              type="file"
              className="hidden"
              onChange={(event) => setAttachment(event.target.files?.[0]?.name ?? null)}
            />
            <Button variant="ghost" size="icon" aria-label="Attach photos or files" onClick={() => fileRef.current?.click()}><Paperclip className="size-3.5" /></Button>

            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="ghost" size="sm" className={cn('px-2', modeColors[state.mode])}><Bot className="size-3.5" />{modeLabels[state.mode]}<ChevronDown className="size-3" /></Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent>
                {(Object.keys(modeLabels) as EditorMode[]).map((mode) => (
                  <DropdownMenuItem key={mode} onSelect={() => dispatch({ type: 'SET_MODE', mode })}>{modeLabels[mode]}</DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>

            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="ghost" size="sm" className="px-2 text-muted-foreground">Effort: {state.effort}<ChevronDown className="size-3" /></Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent>
                {(['Low', 'High', 'Max', 'Ultra'] as const).map((effort) => (
                  <DropdownMenuItem key={effort} disabled={effort === 'Max' || effort === 'Ultra'} onSelect={() => dispatch({ type: 'SET_EFFORT', effort })}>{effort}</DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>

            <Button variant="ghost" size="icon" aria-label="Mech mode" className={state.mechMode ? 'bg-imaan/15 text-imaan' : 'text-muted-foreground'} onClick={() => dispatch({ type: 'TOGGLE_MECH' })}><Box className="size-3.5" /></Button>
            <span className="ml-auto font-mono text-[10px] text-muted-foreground">0%</span>
            <Button size="icon" aria-label="Send message" disabled={!canSend} onClick={send}><ArrowUp className="size-4" /></Button>
          </div>
        </div>
      </div>
    </section>
  )
}
