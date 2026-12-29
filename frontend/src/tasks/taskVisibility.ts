import type { Behavior } from '../controllers/behaviorController'

export function indexBehaviorsByTask(behaviors: readonly Behavior[]): Map<string, Behavior[]> {
  const links = new Map<string, Behavior[]>()
  for (const behavior of behaviors) {
    if (!behavior.task_id) continue
    const linked = links.get(behavior.task_id)
    if (linked) linked.push(behavior)
    else links.set(behavior.task_id, [behavior])
  }
  return links
}

export function isTaskVisible(linked: readonly Behavior[] | undefined): boolean {
  return linked === undefined || linked.length === 0 || linked.some(behavior => behavior.visible)
}
