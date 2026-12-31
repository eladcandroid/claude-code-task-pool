import { expect, test } from 'claude-code/testing'

import { keyAct } from '../hooks/keys'
import type { Pool, Task } from '../types'

const t = (id: string, status: Task['status']): Task => ({ id, text: id, status, note: '', at: 1 })
const pool: Pool = { tasks: [t('q1', 'queued'), t('q2', 'queued'), t('d1', 'done'), t('w1', 'waiting'), t('r1', 'running')], isPaused: false, worker: null }

test('typing in the text field is never taken', () => {
  for (const key of ['d', 'c', 'up', 'down', 'backspace']) expect(keyAct(key, 'new', pool)).toBe(null)
  expect(keyAct('d', '', pool)).toBe(null)
})

test('up and down go over the tasks in the order they are shown, from any button of a task', () => {
  let ring = 't-r1'
  const seen = [ring]
  for (let i = 0; i < 4; i++) seen.push((ring = keyAct('down', ring, pool)!.to!))
  expect(seen).toEqual(['t-r1', 't-w1', 't-q1', 't-q2', 't-d1'])
  expect(keyAct('down', 't-d1', pool)).toEqual({})
  expect(keyAct('up', 'x-q1', pool)).toEqual({ to: 't-w1' })
  expect(keyAct('up', 't-r1', pool)).toEqual({ to: 'new' })
  expect(keyAct('return', 't-r1', pool)).toBe(null) // Enter opens it: the engine presses the button
  expect(keyAct('down', 'pause', pool)).toBe(null)
})

test('a letter does what the button does, only where the button is, also on a Hebrew layout', () => {
  expect(keyAct('d', 't-q1', pool)).toEqual({ do: 'remove', id: 'q1', to: 't-q2' })
  expect(keyAct('ג', 't-d1', pool)).toEqual({ do: 'remove', id: 'd1', to: 't-q2' })
  expect(keyAct('d', 't-r1', pool)).toEqual({}) // Claude is on it
  expect(keyAct('t', 't-q2', pool)).toMatchObject({ do: 'top', id: 'q2' })
  expect(keyAct('t', 't-q1', pool)).toEqual({}) // it is first already
  expect(keyAct('r', 't-w1', pool)).toMatchObject({ do: 'again', id: 'w1' })
  expect(keyAct('f', 't-w1', pool)).toMatchObject({ do: 'finish', id: 'w1' })
  expect(keyAct('f', 't-q1', pool)).toEqual({})
  expect(keyAct('p', 'pause', pool)).toEqual({ do: 'pause' })
  expect(keyAct('n', 't-q1', pool)).toEqual({ to: 'new' })
})
