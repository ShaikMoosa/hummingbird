'use client'

import { createContext, useContext, useEffect, useMemo, useReducer, type ReactNode } from 'react'
import type {
  EditorDialog,
  EditorMessage,
  EditorMode,
  EditorState,
  EditorTab,
  EditorTool,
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
  | { type: 'TOGGLE_INKY' }
  | { type: 'TOGGLE_INSPECTOR' }
  | { type: 'SET_PANELS'; inkyVisible: boolean; inspectorVisible: boolean }
  | { type: 'SET_INSPECTOR_TAB'; tab: InspectorTab }
  | { type: 'SET_MODE'; mode: EditorMode }
  | { type: 'SET_EFFORT'; effort: EditorState['effort'] }
  | { type: 'TOGGLE_MECH' }
  | { type: 'SET_COMPOSER'; value: string }
  | { type: 'ADD_MESSAGE'; message: EditorMessage }
  | { type: 'CLEAR_CHAT' }
  | { type: 'OPEN_DIALOG'; dialog: Exclude<EditorDialog, null> }
  | { type: 'CLOSE_DIALOG' }
  | { type: 'UNDO' }
  | { type: 'REDO' }
  | { type: 'SET_SAVED'; saved: boolean }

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
    inkyVisible: true,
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
    case 'TOGGLE_INKY':
      return { ...state, inkyVisible: !state.inkyVisible }
    case 'TOGGLE_INSPECTOR':
      return { ...state, inspectorVisible: !state.inspectorVisible }
    case 'SET_PANELS':
      return { ...state, inkyVisible: action.inkyVisible, inspectorVisible: action.inspectorVisible }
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
    default:
      return state
  }
}

interface EditorContextValue {
  state: EditorState
  dispatch: React.Dispatch<Action>
}

const EditorContext = createContext<EditorContextValue | null>(null)

export function EditorProvider({ children, projectId }: { children: ReactNode; projectId: string }) {
  const [state, dispatch] = useReducer(reducer, projectId, initialState)
  useEffect(() => {
    if (window.innerWidth < 1024) {
      dispatch({ type: 'SET_PANELS', inkyVisible: false, inspectorVisible: false })
    }
  }, [])
  const value = useMemo(() => ({ state, dispatch }), [state])
  return <EditorContext.Provider value={value}>{children}</EditorContext.Provider>
}

export function useEditor() {
  const context = useContext(EditorContext)
  if (!context) throw new Error('useEditor must be used inside EditorProvider')
  return context
}
