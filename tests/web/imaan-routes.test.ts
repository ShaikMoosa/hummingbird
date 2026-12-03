import { describe, expect, it } from 'vitest'
import { POST as createSession } from '../../apps/web/src/app/api/agent/session/route'
import { POST as startTurnRoute } from '../../apps/web/src/app/api/agent/turn/route'
import { GET as eventsRoute } from '../../apps/web/src/app/api/agent/events/route'
import { POST as cancelRoute } from '../../apps/web/src/app/api/agent/cancel/route'
import { createSession as newSession, getSession } from '@engine/server/agent/orchestrator'

function post(path: string, body: unknown) {
  return new Request(`http://localhost${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
}

describe('agent API routes', () => {
  it('rejects an unknown mode and effort with 400 instead of leaking a 500', async () => {
    const mode = await createSession(post('/api/agent/session', { project: 'reference', mode: 'yolo', effort: 'Low' }))
    expect(mode.status).toBe(400)
    const effort = await createSession(post('/api/agent/session', { project: 'reference', mode: 'plan', effort: 'Max' }))
    expect(effort.status).toBe(400)
    const ok = await createSession(post('/api/agent/session', { project: 'reference', mode: 'plan', effort: 'Low' }))
    expect(ok.status).toBe(201)
    expect((await ok.json()).id).toMatch(/[0-9a-f-]{20,}/)
  })

  it('guards a turn: unknown session, empty text, bad mode, and an in-flight turn', async () => {
    expect((await startTurnRoute(post('/api/agent/turn', { sessionId: 'nope', text: 'hi' }))).status).toBe(404)
    const session = newSession('reference', 'plan', 'Low')
    expect((await startTurnRoute(post('/api/agent/turn', { sessionId: session.id, text: '   ' }))).status).toBe(400)
    expect((await startTurnRoute(post('/api/agent/turn', { sessionId: session.id, text: 'hi', mode: 'yolo' }))).status).toBe(400)
    session.status = 'running'
    expect((await startTurnRoute(post('/api/agent/turn', { sessionId: session.id, text: 'hi' }))).status).toBe(409)
    session.status = 'awaiting_approval'
    expect((await startTurnRoute(post('/api/agent/turn', { sessionId: session.id, text: 'hi' }))).status).toBe(409)
    expect(getSession(session.id)!.steps).toBe(0)
  })

  it('streams events from a numeric offset and survives a junk offset', async () => {
    const session = newSession('reference', 'plan', 'Low')
    session.events.push({ seq: 0, type: 'message', text: 'hello' }, { seq: 1, type: 'done' })
    session.nextSeq = 2
    const good = await eventsRoute(new Request(`http://localhost/api/agent/events?sessionId=${session.id}&after=1`))
    expect((await good.json()).events).toHaveLength(1)
    const junk = await eventsRoute(new Request(`http://localhost/api/agent/events?sessionId=${session.id}&after=abc`))
    expect(junk.status).toBe(200)
    expect((await junk.json()).events).toHaveLength(2)
    expect((await eventsRoute(new Request('http://localhost/api/agent/events?sessionId=nope'))).status).toBe(404)
  })

  it('keeps the model transcript server-side', async () => {
    const session = newSession('reference', 'plan', 'Low')
    session.transcript.push({ role: 'user', text: 'internal transcript text' })
    session.events.push({ seq: 0, type: 'message', text: 'public text' }, { seq: 1, type: 'done' })
    session.nextSeq = 2
    const response = await eventsRoute(new Request(`http://localhost/api/agent/events?sessionId=${session.id}&after=0`))
    const body = await response.json()
    expect(Object.keys(body).sort()).toEqual(['events', 'nextAfter', 'status'])
    expect(JSON.stringify(body)).not.toContain('internal transcript text')
  })

  it('cancels a live turn so the same session can run again', async () => {
    const session = newSession('reference', 'plan', 'Low')
    expect((await cancelRoute(post('/api/agent/cancel', { sessionId: session.id }))).status).toBe(200)
    expect(session.status).toBe('error')
    expect(session.turn).toBe(1)
    expect((await cancelRoute(post('/api/agent/cancel', { sessionId: 'nope' }))).status).toBe(404)
  })
})
