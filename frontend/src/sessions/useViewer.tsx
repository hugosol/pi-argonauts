import { useState } from 'react'
import { NierButton } from '../app/NierButton'
import type { SessionTarget } from '../controllers/agentController'

type Selection = { sessions: SessionTarget[]; selected: SessionTarget | null }

export function findSession<T extends { harness?: string; sessionId: string }>(sessions: T[], target: SessionTarget) {
  return sessions.find(item => item.harness === target.harness && item.sessionId === target.sessionId)
}

export function useViewer() {
  const [view, setView] = useState<Selection>({ sessions: [], selected: null })

  function open(target: SessionTarget) {
    setView(({ sessions }) => {
      const existing = findSession(sessions, target)
      return existing ? { sessions, selected: existing } : { sessions: [target, ...sessions], selected: target }
    })
  }

  function remove(target: SessionTarget) {
    setView(({ sessions, selected }) => {
      const index = sessions.indexOf(target)
      return {
        sessions: sessions.filter(item => item !== target),
        selected: selected === target ? sessions[index + 1] ?? sessions[index - 1] ?? null : selected,
      }
    })
  }

  return { ...view, open, remove }
}

export type Viewer = Selection & {
  open: (target: SessionTarget) => void
  remove: (target: SessionTarget) => void
}
export type ViewActions = { viewer: Viewer; onView: () => void }

export function ViewButton({ view, target }: { view: ViewActions; target: SessionTarget }) {
  const viewed = !!findSession(view.viewer.sessions, target)
  return <NierButton aria-pressed={viewed} variant={viewed ? 'primary' : 'secondary'} onClick={() => {
    view.viewer.open(target)
    view.onView()
  }}>view</NierButton>
}
