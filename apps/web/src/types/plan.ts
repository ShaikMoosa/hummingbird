export interface PlanPad {
  number: string
  x: number
  y: number
  w: number
  h: number
  shape: 'rect' | 'circle'
  net: string
  drill?: number
}

export interface PlanComponent {
  ref: string
  value: string
  footprint: string
  x: number
  y: number
  rotation: number
  type: 'smd' | 'pth'
  pads: PlanPad[]
}

export interface ReferencePlan {
  name: string
  board: { width: number; height: number; layers: number }
  nets: string[]
  components: PlanComponent[]
}
