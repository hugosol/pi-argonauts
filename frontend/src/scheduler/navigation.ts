import type { MapTextInputs } from '../controllers/workflowController'

export type SchedulerNavigation =
  | { kind: 'behavior'; id: string }
  | { kind: 'map'; id: string; parameters?: MapTextInputs }

export function createBehaviorLaunch(type: 'task' | 'map', ref: string): SchedulerNavigation {
  return { kind: 'map', id: 'create-behavior-v2.json', parameters: { target_type: type, target_ref: ref } }
}
