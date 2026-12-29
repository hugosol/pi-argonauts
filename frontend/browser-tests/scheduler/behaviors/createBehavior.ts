import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import type { E2EServer } from '../../support/support'

export const release = fileURLToPath(new URL('../../../../meta-data/', import.meta.url))
export const mapFile = 'create-behavior-v2.json'
export const stages = [
  { node: 'align_requirements', file: 'bot-1794846408546638600-12332-0.json', behavior: 'align-bot-requirements-v2', task: 'task-18e892cb6456b0d0-0' },
  { node: 'design_and_create', file: 'bot-1794850150349270100-12332-3.json', behavior: 'bot-task-18e89651aa593290-1', task: 'task-18e89651aa593290-1' },
] as const

export function installCreateBehavior(server: E2EServer) {
  const maps = path.join(server.cwd, 'meta-data/workflow-maps')
  const behaviors = path.join(server.cwd, 'meta-data/behaviors')
  fs.mkdirSync(maps, { recursive: true })
  fs.mkdirSync(behaviors, { recursive: true })
  fs.copyFileSync(path.join(release, 'workflow-maps', mapFile), path.join(maps, mapFile))
  for (const { file } of stages) fs.copyFileSync(path.join(release, 'behaviors', file), path.join(behaviors, file))
  return maps
}
