import planJson from './reference-plan.json'
import type { ReferencePlan } from '@/types/plan'

export const referencePlan = planJson as ReferencePlan
export const referenceProject = {
  id: 'reference',
  name: referencePlan.name,
  components: referencePlan.components.length,
  nets: referencePlan.nets.length,
  width: referencePlan.board.width,
  height: referencePlan.board.height,
  layers: referencePlan.board.layers,
  ercErrors: 0,
  drcErrors: 0,
  unconnected: 0,
}
