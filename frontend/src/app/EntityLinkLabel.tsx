import { AppIcon } from './AppIcon'

export function EntityLinkLabel({ kind, name }: { kind: 'task' | 'behavior' | 'map'; name: string }) {
  return <span className="entity-link-label">
    <AppIcon name={kind} />
    <span className="entity-link-label__name">{name}</span>
  </span>
}
