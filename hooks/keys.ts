import type { Pool, Status, Task } from '../types'

/** In the order the pane shows them */
export const inOrder = (p: Pool): Task[] => {
  const by = (...s: Status[]) => p.tasks.filter(t => s.includes(t.status))
  return [...by('running', 'background'), ...by('waiting'), ...by('queued'), ...by('done').sort((a, b) => b.at - a.at)]
}
export const canRemove = (t: Task) => t.status !== 'running'
export const canTop = (p: Pool, t: Task) => t.status === 'queued' && p.tasks.find(x => x.status === 'queued')?.id !== t.id
export const isWaiting = (t: Task) => t.status === 'waiting'

/** The same keys while the keyboard is in Hebrew */
const LATIN: Record<string, string> = { מ: 'n', ג: 'd', א: 't', ר: 'r', כ: 'f', ז: 'z', פ: 'p', ב: 'c' }

/** `to` = the element the keyboard goes to; `do` = what is done, to the task `id` where it is about one */
export type Act = { to?: string; do?: 'pause' | 'undo' | 'clear' | 'remove' | 'top' | 'again' | 'finish'; id?: string }

/** What a key means while the element `ring` has the keyboard; null = not ours, the engine goes on with it. */
export function keyAct(pressed: string, ring: string, p: Pool): Act | null {
  if (!ring || ring === 'new') return null // the text field: every key is typing
  const key = LATIN[pressed] ?? pressed
  if (key === 'n') return { to: 'new' }
  if (key === 'p') return { do: 'pause' }
  if (key === 'z') return { do: 'undo' }
  if (key === 'c') return { do: 'clear', to: 'new' }
  const list = inOrder(p)
  // a task, or one of its small buttons: t-<id>, x-<id>, up-<id>...
  const at = list.findIndex(t => ring.endsWith(`-${t.id}`))
  const t = list[at]
  if (!t) return null
  const go = (x: Task | undefined) => (x ? `t-${x.id}` : 'new')
  switch (key) {
    case 'down':
      return list[at + 1] ? { to: go(list[at + 1]) } : {}
    case 'up':
      return { to: go(list[at - 1]) }
    case 'd':
    case 'delete':
    case 'backspace':
      return canRemove(t) ? { do: 'remove', id: t.id, to: go(list[at + 1] ?? list[at - 1]) } : {}
    case 't':
      return canTop(p, t) ? { do: 'top', id: t.id, to: go(t) } : {}
    case 'r':
      return isWaiting(t) ? { do: 'again', id: t.id, to: go(t) } : {}
    case 'f':
      return isWaiting(t) ? { do: 'finish', id: t.id, to: go(t) } : {}
  }
  return null
}
