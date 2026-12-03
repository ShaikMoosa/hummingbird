import type { DrcResult, EngineStatus, ErcResult } from '@engine/server/engine'
import type { EngineJob } from '@engine/server/jobs'

export type EditorTab = 'schematic' | 'pcb' | '3d' | 'mech' | 'code'
export type EditorMode = 'agent' | 'plan' | 'ask' | 'comment'
export type InspectorTab = 'objects' | 'setup' | 'files' | 'make'
export type EditorTool =
  | 'select'
  | 'hand'
  | 'wire'
  | 'bus'
  | 'power'
  | 'label'
  | 'no-connect'
  | 'text'
  | 'symbol'
  | 'part'
  | 'route'
  | 'via'
  | 'pour'
  | 'keepout'
  | 'outline'
  | 'shape'
  | 'measure'

export type EditorDialog = 'commands' | 'share' | 'download' | 'history' | 'shortcuts' | null

export interface EditorMessage {
  id: string
  role: 'user' | 'imaan' | 'tool'
  text: string
  tool?: string
  status?: 'running' | 'done' | 'error' | 'awaiting_approval'
}

export interface AsyncState<T> {
  status: 'idle' | 'loading' | 'success' | 'error'
  result?: T
  error?: string
}

export type EngineOperation = 'erc' | 'drc' | 'schematic' | 'build' | null

export interface EditorState {
  projectId: string
  activeTab: EditorTab
  activeTool: EditorTool
  selectedRef: string | null
  zoom: number
  gridVisible: boolean
  markersVisible: boolean
  crosshair: 'small' | 'full' | 'off'
  units: 'mil' | 'mm' | 'in'
  imaanVisible: boolean
  inspectorVisible: boolean
  inspectorTab: InspectorTab
  mode: EditorMode
  effort: 'Low' | 'High' | 'Max' | 'Ultra'
  mechMode: boolean
  messages: EditorMessage[]
  composer: string
  dialog: EditorDialog
  canUndo: boolean
  canRedo: boolean
  saved: boolean
  engineStatus: AsyncState<EngineStatus>
  checks: {
    erc: AsyncState<ErcResult>
    drc: AsyncState<DrcResult>
  }
  operation: EngineOperation
  previewRevision: number
  job: EngineJob | null
}
