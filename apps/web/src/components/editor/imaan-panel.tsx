'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { ArrowUp, Bot, Box, ChevronDown, Maximize2, Paperclip, Plus, Square, Wrench } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { cn } from '@/lib/utils'
import { approveAgentProposal, cancelAgentTurn, createAgentSession, fetchAgentEvents, startAgentTurn, AgentSessionGoneError, type AgentEvent } from '@/lib/agent-client'
import { useEditor } from './editor-provider'
import { ChatMessage } from './chat-message'
import { ImaanProposalCard } from './imaan-proposal-card'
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
  const [sessionId, setSessionId] = useState<string | null>(null)
  const [running, setRunning] = useState(false)
  const [busy, setBusy] = useState(false)
  const [pending, setPending] = useState<{ id: string; summary: string; tool: string } | null>(null)
  const afterRef = useRef(0)
  const aliveRef = useRef(true)
  const abortRef = useRef<AbortController | null>(null)
  useEffect(() => {
    aliveRef.current = true
    return () => {
      aliveRef.current = false
      abortRef.current?.abort()
    }
  }, [])
  const canSend = state.composer.trim().length > 0 && !running

  const applyEvent = useCallback((event: AgentEvent) => {
    const id = `ev-${event.seq}`
    switch (event.type) {
      case 'message':
        dispatch({ type: 'ADD_MESSAGE', message: { id, role: 'imaan', text: event.text ?? '' } })
        break
      case 'tool_call':
        dispatch({ type: 'ADD_MESSAGE', message: { id, role: 'tool', tool: event.tool, text: event.tool ?? 'tool', status: 'running' } })
        break
      case 'tool_result':
        dispatch({
          type: 'RESOLVE_TOOL_CALL',
          tool: event.tool ?? 'tool',
          status: event.status === 'error' ? 'error' : 'done',
          text: `${event.tool}: ${event.text ?? ''}`,
        })
        if (event.status === 'done' && (event.tool === 'plan_propose' || event.tool === 'schematic_regenerate')) {
          dispatch({ type: 'REFRESH_PREVIEW' })
        }
        break
      case 'proposal':
        if (event.proposalId) {
          setPending((prev) => ({
            id: event.proposalId!,
            summary: event.summary ?? prev?.summary ?? '',
            tool: event.tool ?? prev?.tool ?? 'plan_propose',
          }))
        }
        break
      case 'approval_required':
        if (event.proposalId) {
          setPending((prev) => ({
            id: event.proposalId!,
            summary: prev?.summary ?? '',
            tool: event.tool ?? prev?.tool ?? 'plan_propose',
          }))
          dispatch({ type: 'RESOLVE_TOOL_CALL', tool: event.tool ?? 'tool', status: 'awaiting_approval', text: `${event.tool}: awaiting approval` })
        }
        break
      case 'error':
        dispatch({ type: 'ADD_MESSAGE', message: { id, role: 'imaan', text: `Agent error: ${event.error ?? 'unknown'}` } })
        break
      case 'done':
        break
    }
  }, [dispatch])

  const resetSession = useCallback(() => {
    abortRef.current?.abort()
    abortRef.current = null
    setSessionId(null)
    setPending(null)
    afterRef.current = 0
  }, [])

  const poll = useCallback(async (sid: string, signal: AbortSignal) => {
    while (aliveRef.current && !signal.aborted) {
      let response
      try {
        response = await fetchAgentEvents(sid, afterRef.current, signal)
      } catch (error) {
        if (!aliveRef.current || signal.aborted) return
        if (error instanceof AgentSessionGoneError) {
          setRunning(false)
          setPending(null)
          dispatch({ type: 'ADD_MESSAGE', message: { id: `${Date.now()}-gone`, role: 'imaan', text: error.message } })
          resetSession()
          return
        }
        await new Promise((resolve) => setTimeout(resolve, 500))
        continue
      }
      afterRef.current = response.nextAfter
      for (const event of response.events) applyEvent(event)
      if (response.status === 'awaiting_approval') { setRunning(false); return }
      if (response.status === 'done' || response.status === 'error') { setRunning(false); setPending(null); return }
      await new Promise((resolve) => setTimeout(resolve, 300))
    }
  }, [applyEvent, resetSession])

  const send = async () => {
    if (!canSend) return
    const text = state.composer.trim()
    dispatch({ type: 'ADD_MESSAGE', message: { id: `${Date.now()}-u`, role: 'user', text } })
    dispatch({ type: 'SET_COMPOSER', value: '' })
    setAttachment(null)
    setRunning(true)
    try {
      let sid = sessionId
      if (!sid) {
        const created = await createAgentSession(state.projectId, state.mode, state.effort)
        sid = created.id
        setSessionId(sid)
        afterRef.current = 0
      }
      await startAgentTurn(sid, text, state.mode)
      const controller = new AbortController()
      abortRef.current = controller
      await poll(sid, controller.signal)
    } catch (error) {
      dispatch({ type: 'ADD_MESSAGE', message: { id: `${Date.now()}-e`, role: 'imaan', text: `Agent error: ${error instanceof Error ? error.message : 'unknown'}` } })
      setRunning(false)
    }
  }

  const decide = async (approve: boolean) => {
    if (!sessionId || !pending) return
    setBusy(true)
    try {
      await approveAgentProposal(sessionId, pending.id, approve)
      setPending(null)
      setRunning(true)
      const controller = new AbortController()
      abortRef.current = controller
      await poll(sessionId, controller.signal)
    } catch {
      setRunning(false)
    } finally {
      setBusy(false)
    }
  }

  const cancel = async () => {
    if (!sessionId) return
    const sid = sessionId
    resetSession()
    await cancelAgentTurn(sid).catch(() => {})
    setRunning(false)
  }

  return (
    <section className="flex h-full min-h-0 flex-col bg-panel" aria-label="Imaan panel">
      <div className="flex h-10 items-center gap-2 border-b border-border px-3">
        <Bot className="size-3.5 text-imaan" />
        <span className="text-xs font-medium">Imaan</span>
        <div className="ml-auto flex items-center gap-1">
          <Button variant="ghost" size="icon" aria-label="New chat" onClick={() => { dispatch({ type: 'CLEAR_CHAT' }); resetSession() }}><Plus className="size-3.5" /></Button>
          <Button variant="ghost" size="icon" aria-label="Full screen" onClick={() => document.documentElement.requestFullscreen?.()}><Maximize2 className="size-3.5" /></Button>
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto p-3" role="log" aria-label="Imaan messages">
        {state.messages.length === 0 ? (
          <div className="rounded-lg border border-dashed border-border bg-card/40 p-4">
            <div className="mb-2 grid size-8 place-items-center rounded-lg bg-imaan/10 text-imaan"><Wrench className="size-4" /></div>
            <h2 className="text-sm font-medium">Click a part, then ask</h2>
            <p className="mt-1 text-xs leading-relaxed text-muted-foreground">Select a component, then ask Imaan to plan, check, or build. Write actions always require your approval.</p>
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
            {pending && (
              <ImaanProposalCard
                summary={pending.summary}
                tool={pending.tool}
                busy={busy}
                onApprove={() => void decide(true)}
                onReject={() => void decide(false)}
              />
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
            <span className="ml-auto font-mono text-[10px] text-muted-foreground">{running ? 'running' : '0%'}</span>
            {running && <Button variant="ghost" size="icon" aria-label="Stop agent" onClick={() => void cancel()}><Square className="size-3.5" /></Button>}
            <Button size="icon" aria-label="Send message" disabled={!canSend} onClick={() => void send()}><ArrowUp className="size-4" /></Button>
          </div>
        </div>
      </div>
    </section>
  )
}
