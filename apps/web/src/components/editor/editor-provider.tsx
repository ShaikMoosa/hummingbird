'use client'

import { createContext, useCallback, useContext, useEffect, useMemo, useReducer, useRef, type ReactNode } from 'react'
import type { DrcResult, EngineStatus, ErcResult } from '@engine/server/engine'
import type { EngineJob } from '@engine/server/jobs'
import { fetchEngineStatus, fetchJob, regenerateSchematic as regenerateSchematicRequest, RequestError, runCheck, startBuild as startBuildRequest } from '@/lib/engine-client'
import type {
  AsyncState,
  EditorDialog,
  EditorMessage,
  EditorMode,
  EditorState,
  EditorTab,
  EditorTool,
  EngineOperation,
  InspectorTab,
} from '@/types/editor'

type Action =
  | { type: 'SET_TAB'; tab: EditorTab }
  | { type: 'SET_TOOL'; tool: EditorTool }
  | { type: 'SELECT_OBJECT'; ref: string | null }
  | { type: 'SET_ZOOM'; zoom: number }
  | { type: 'TOGGLE_GRID' }
  | { type: 'TOGGLE_MARKERS' }
  | { type: 'SET_CROSSHAIR'; crosshair: EditorState['crosshair'] }
  | { type: 'SET_UNITS'; units: EditorState['units'] }
  | { type: 'TOGGLE_IMAAN' }
  | { type: 'TOGGLE_INSPECTOR' }
  | { type: 'SET_PANELS'; imaanVisible: boolean; inspectorVisible: boolean }
  | { type: 'SET_INSPECTOR_TAB'; tab: InspectorTab }
  | { type: 'SET_MODE'; mode: EditorMode }
  | { type: 'SET_EFFORT'; effort: EditorState['effort'] }
  | { type: 'TOGGLE_MECH' }
  | { type: 'SET_COMPOSER'; value: string }
  | { type: 'ADD_MESSAGE'; message: EditorMessage }
  | { type: 'RESOLVE_TOOL_CALL'; tool: string; status: NonNullable<EditorMessage['status']>; text: string }
  | { type: 'CLEAR_CHAT' }
  | { type: 'OPEN_DIALOG'; dialog: Exclude<EditorDialog, null> }
  | { type: 'CLOSE_DIALOG' }
  | { type: 'UNDO' }
  | { type: 'REDO' }
  | { type: 'SET_SAVED'; saved: boolean }
  | { type: 'SET_ENGINE_STATUS'; status: AsyncState<EngineStatus> }
  | { type: 'CHECK_STARTED'; kind: 'erc' | 'drc' }
  | { type: 'CHECK_SUCCEEDED'; kind: 'erc' | 'drc'; result: ErcResult | DrcResult }
  | { type: 'CHECK_FAILED'; kind: 'erc' | 'drc'; error: string }
  | { type: 'SET_OPERATION'; operation: EngineOperation }
  | { type: 'SCHEMATIC_STARTED' }
  | { type: 'SCHEMATIC_REGENERATED'; erc: ErcResult }
  | { type: 'REFRESH_PREVIEW' }
  | { type: 'JOB_UPDATED'; job: EngineJob }
  | { type: 'JOB_FAILED'; error: string }

function initialState(projectId: string): EditorState {
  return {
    projectId,
    activeTab: 'schematic',
    activeTool: 'select',
    selectedRef: null,
    zoom: 100,
    gridVisible: true,
    markersVisible: true,
    crosshair: 'small',
    units: 'mil',
    imaanVisible: true,
    inspectorVisible: true,
    inspectorTab: 'objects',
    mode: 'agent',
    effort: 'Low',
    mechMode: false,
    messages: [],
    composer: '',
    dialog: null,
    canUndo: false,
    canRedo: false,
    saved: true,
    engineStatus: { status: 'idle' },
    checks: {
      erc: { status: 'idle' },
      drc: { status: 'idle' },
    },
    operation: null,
    previewRevision: 0,
    job: null,
  }
}

function reducer(state: EditorState, action: Action): EditorState {
  switch (action.type) {
    case 'SET_TAB':
      return { ...state, activeTab: action.tab, activeTool: 'select', dialog: null }
    case 'SET_TOOL':
      return { ...state, activeTool: action.tool }
    case 'SELECT_OBJECT':
      return { ...state, selectedRef: action.ref, inspectorVisible: true, inspectorTab: 'objects' }
    case 'SET_ZOOM':
      return { ...state, zoom: Math.min(800, Math.max(25, action.zoom)) }
    case 'TOGGLE_GRID':
      return { ...state, gridVisible: !state.gridVisible }
    case 'TOGGLE_MARKERS':
      return { ...state, markersVisible: !state.markersVisible }
    case 'SET_CROSSHAIR':
      return { ...state, crosshair: action.crosshair }
    case 'SET_UNITS':
      return { ...state, units: action.units }
    case 'TOGGLE_IMAAN':
      return { ...state, imaanVisible: !state.imaanVisible }
    case 'TOGGLE_INSPECTOR':
      return { ...state, inspectorVisible: !state.inspectorVisible }
    case 'SET_PANELS':
      return { ...state, imaanVisible: action.imaanVisible, inspectorVisible: action.inspectorVisible }
    case 'SET_INSPECTOR_TAB':
      return { ...state, inspectorTab: action.tab, inspectorVisible: true }
    case 'SET_MODE':
      return { ...state, mode: action.mode }
    case 'SET_EFFORT':
      return { ...state, effort: action.effort }
    case 'TOGGLE_MECH':
      return { ...state, mechMode: !state.mechMode }
    case 'SET_COMPOSER':
      return { ...state, composer: action.value }
    case 'ADD_MESSAGE':
      return { ...state, messages: [...state.messages, action.message] }
    case 'RESOLVE_TOOL_CALL': {
      for (let i = state.messages.length - 1; i >= 0; i -= 1) {
        const message = state.messages[i]
        if (message.role === 'tool' && message.tool === action.tool && message.status !== 'done' && message.status !== 'error') {
          const messages = [...state.messages]
          messages[i] = { ...message, status: action.status, text: action.text }
          return { ...state, messages }
        }
      }
      return { ...state, messages: [...state.messages, { id: `tool-${action.tool}-${state.messages.length}`, role: 'tool', tool: action.tool, text: action.text, status: action.status }] }
    }
    case 'CLEAR_CHAT':
      return { ...state, messages: [], composer: '' }
    case 'OPEN_DIALOG':
      return { ...state, dialog: action.dialog }
    case 'CLOSE_DIALOG':
      return { ...state, dialog: null }
    case 'UNDO':
      return { ...state, canUndo: false, canRedo: true, saved: false }
    case 'REDO':
      return { ...state, canUndo: true, canRedo: false, saved: false }
    case 'SET_SAVED':
      return { ...state, saved: action.saved }
    case 'SET_ENGINE_STATUS':
      return { ...state, engineStatus: action.status }
    case 'CHECK_STARTED':
      return {
        ...state,
        operation: action.kind,
        checks: {
          ...state.checks,
          [action.kind]: { status: 'loading' },
        },
      }
    case 'CHECK_SUCCEEDED':
      return {
        ...state,
        operation: null,
        checks: {
          ...state.checks,
          [action.kind]: action.kind === 'erc'
            ? { status: 'success', result: action.result as ErcResult }
            : { status: 'success', result: action.result as DrcResult },
        },
      }
    case 'CHECK_FAILED':
      return {
        ...state,
        operation: null,
        checks: {
          ...state.checks,
          [action.kind]: { status: 'error', error: action.error },
        },
      }
    case 'SET_OPERATION':
      return { ...state, operation: action.operation }
    case 'SCHEMATIC_STARTED':
      return {
        ...state,
        operation: 'schematic',
        checks: { ...state.checks, erc: { status: 'loading' } },
      }
    case 'SCHEMATIC_REGENERATED':
      return {
        ...state,
        operation: null,
        previewRevision: state.previewRevision + 1,
        checks: {
          ...state.checks,
          erc: { status: 'success', result: action.erc },
        },
      }
    case 'REFRESH_PREVIEW':
      return { ...state, previewRevision: state.previewRevision + 1 }
    case 'JOB_UPDATED':
      return {
        ...state,
        job: action.job,
        previewRevision: state.previewRevision + (action.job.stage === 'completed' && state.job?.stage !== 'completed' ? 1 : 0),
      }
    case 'JOB_FAILED':
      return {
        ...state,
        job: {
          id: 'local-error',
          project: state.projectId as EngineJob['project'],
          stage: 'failed',
          startedAt: new Date().toISOString(),
          finishedAt: new Date().toISOString(),
          error: action.error,
        },
      }
    default:
      return state
  }
}

interface EditorContextValue {
  state: EditorState
  dispatch: React.Dispatch<Action>
  runErc: () => Promise<void>
  runDrc: () => Promise<void>
  regenerateSchematic: () => Promise<void>
  startBuild: () => Promise<void>
}

const EditorContext = createContext<EditorContextValue | null>(null)

/** Consecutive failed polls after which the editor stops waiting on a build job (about 20 s of backoff). */
export const MAX_JOB_POLL_FAILURES = 6

export function EditorProvider({ children, projectId }: { children: ReactNode; projectId: string }) {
  const [state, dispatch] = useReducer(reducer, projectId, initialState)
  const busy = useRef(false)
  const mounted = useRef(true)

  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])

  useEffect(() => {
    if (window.innerWidth < 1024) {
      dispatch({ type: 'SET_PANELS', imaanVisible: false, inspectorVisible: false })
    }
  }, [])

  useEffect(() => {
    let active = true
    dispatch({ type: 'SET_ENGINE_STATUS', status: { status: 'loading' } })
    fetchEngineStatus(projectId)
      .then((result) => {
        if (active) dispatch({ type: 'SET_ENGINE_STATUS', status: { status: 'success', result } })
      })
      .catch((error: unknown) => {
        if (active) dispatch({
          type: 'SET_ENGINE_STATUS',
          status: { status: 'error', error: error instanceof Error ? error.message : 'Engine status failed' },
        })
      })
    return () => { active = false }
  }, [projectId])

  const executeCheck = useCallback(async (kind: 'erc' | 'drc') => {
    if (busy.current) return
    busy.current = true
    dispatch({ type: 'CHECK_STARTED', kind })
    try {
      const result = await runCheck(kind, projectId)
      dispatch({ type: 'CHECK_SUCCEEDED', kind, result })
    } catch (error) {
      dispatch({
        type: 'CHECK_FAILED',
        kind,
        error: error instanceof Error ? error.message : `${kind.toUpperCase()} failed`,
      })
    } finally {
      busy.current = false
    }
  }, [projectId])

  const runErc = useCallback(() => executeCheck('erc'), [executeCheck])
  const runDrc = useCallback(() => executeCheck('drc'), [executeCheck])
  const regenerateSchematic = useCallback(async () => {
    if (busy.current) return
    busy.current = true
    dispatch({ type: 'SCHEMATIC_STARTED' })
    try {
      const result = await regenerateSchematicRequest(projectId)
      dispatch({ type: 'SCHEMATIC_REGENERATED', erc: result.erc })
    } catch (error) {
      dispatch({
        type: 'CHECK_FAILED',
        kind: 'erc',
        error: error instanceof Error ? error.message : 'Schematic regeneration failed',
      })
    } finally {
      busy.current = false
    }
  }, [projectId])
  const startBuild = useCallback(async () => {
    if (busy.current) return
    busy.current = true
    dispatch({ type: 'SET_OPERATION', operation: 'build' })
    try {
      let job = await startBuildRequest(projectId)
      dispatch({ type: 'JOB_UPDATED', job })
      let pollFailures = 0
      while (job.stage !== 'completed' && job.stage !== 'failed') {
        const delay = pollFailures === 0 ? 1000 : Math.min(1000 * 2 ** pollFailures, 5000)
        await new Promise((resolve) => setTimeout(resolve, delay))
        // The editor was closed: stop polling; the server job carries on without us.
        if (!mounted.current) return
        try {
          job = await fetchJob(job.id)
          pollFailures = 0
          dispatch({ type: 'JOB_UPDATED', job })
        } catch (error) {
          // Jobs live in server memory, so a 404 means the server restarted and the job is gone for good.
          if (error instanceof RequestError && error.status === 404) {
            throw new Error('The server no longer knows this build job (it may have restarted). Start the build again.')
          }
          pollFailures += 1
          if (pollFailures >= MAX_JOB_POLL_FAILURES) {
            throw new Error(`Lost contact with the build job after ${pollFailures} failed checks: ${error instanceof Error ? error.message : 'unknown error'}`)
          }
        }
      }
      if (job.stage === 'completed' && job.result) {
        dispatch({ type: 'CHECK_SUCCEEDED', kind: 'drc', result: job.result.drc })
      }
    } catch (error) {
      dispatch({
        type: 'JOB_FAILED',
        error: error instanceof Error ? error.message : 'Build job failed',
      })
    } finally {
      busy.current = false
      dispatch({ type: 'SET_OPERATION', operation: null })
    }
  }, [projectId])
  const value = useMemo(() => ({ state, dispatch, runErc, runDrc, regenerateSchematic, startBuild }), [state, runErc, runDrc, regenerateSchematic, startBuild])
  return <EditorContext.Provider value={value}>{children}</EditorContext.Provider>
}

export function useEditor() {
  const context = useContext(EditorContext)
  if (!context) throw new Error('useEditor must be used inside EditorProvider')
  return context
}
