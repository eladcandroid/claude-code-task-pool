import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register, RenderChildren } from 'claude-code'

import type { Draft, Pics, Pool, Status, Task, View } from '../types'
import { cellsFor, keep, mapPaths, mark, marked, named, pathsIn, sweep, thumb, unnamed } from './images'
import { BLANK_L, rtlRows } from './rtl'
import { WORDS } from './words'

const PANE = 'task-pool'
let isRtl = false
let W = WORDS.en
const title = () => `${BLANK_L}${W.title}${BLANK_L}`
const TICK = 3_000
const QUIET = 6_000 // idle this long before a task is taken: the person may still be answering
const LOST = 60_000 // a task still "running" while the session is idle this long ended without a report
const BEAT = 20_000
const DEAD = 90_000 // a worker session silent this long is gone
const KEEP_DONE = 20
const FIELD = 2 // rows of the text box

const EMPTY: Pool = { tasks: [], isPaused: false, worker: null }
const view = atom({ plugin: 'task-pool', key: 'view' } as const, { ...EMPTY, isMine: false } as View, { shape: 'view-1' })
const NO_DRAFT: Draft = { text: '', last: 0, images: {}, shown: [] }
const pics = atom({ plugin: 'task-pool', key: 'pics' } as const, { by: {}, draft: NO_DRAFT } as Pics, { shape: 'pics-2' })

type $$ = EngineInterface
let turn: { id: string; task: string } | null = null
let idleSince = 0
let isTicking = false
const making = new Set<string>()

const keyOf = async ($: $$) => `pool:${(await $.session.repo())?.root ?? (await $.session.cwd())}`
const patch = (p: Pool, id: string, set: Partial<Task>): Pool => ({ ...p, tasks: p.tasks.map(t => (t.id === id ? { ...t, ...set } : t)) })
const trim = (p: Pool): Pool => {
  const old = p.tasks.filter(t => t.status === 'done').sort((a, b) => b.at - a.at).slice(KEEP_DONE)
  return old.length ? { ...p, tasks: p.tasks.filter(t => !old.includes(t)) } : p
}

async function show($: $$, p: Pool): Promise<void> {
  const isMine = p.worker?.id === (await $.session.id())
  const now: View = { ...p, isMine }
  if (JSON.stringify(now) !== JSON.stringify(await read($, view))) await update($, view, () => now)
  const n = p.tasks.filter(t => t.status === 'queued').length
  const w = p.tasks.filter(t => t.status === 'waiting').length
  $.ui.status(n || w ? `${n} queued${w ? `, ${w} need you` : ''}${p.isPaused ? ' (paused)' : ''}` : undefined)
}
const load = async ($: $$): Promise<Pool> => ((await $.store.get(await keyOf($))) as Pool | undefined) ?? EMPTY

/** Every write goes through here: two sessions of one project share the pool, so a write that lost a race is done again. */
async function change($: $$, fn: (p: Pool) => Pool): Promise<Pool> {
  const key = await keyOf($)
  for (let i = 0; i < 8; i++) {
    const { value, version } = await $.store.get(key, { isVersioned: true })
    const was = (value as Pool | undefined) ?? EMPTY
    const now = trim(fn(was))
    if (now === was) return was
    if ((await $.store.set(key, now, { ifVersion: version })).isSet) {
      await show($, now)
      return now
    }
  }
  throw new Error('the pool is busy')
}

/** Makes the small pictures that are still missing, once each. */
async function picture($: $$, paths: string[]): Promise<void> {
  const { by } = await read($, pics)
  for (const path of paths) {
    if (path in by || making.has(path)) continue
    making.add(path)
    try {
      const pic = await thumb($, path)
      await update($, pics, p => ({ ...p, by: { ...p.by, [path]: pic } }))
    } finally {
      making.delete(path)
    }
  }
}
const picturesOf = (p: Pool) => p.tasks.filter(t => t.status !== 'done').flatMap(t => pathsIn(t.text))

async function typed($: $$, text: string): Promise<void> {
  const { draft: was } = await read($, pics)
  let now = NO_DRAFT
  if (text) {
    // a number is never given twice in one draft: the field takes a drawn text only when it differs from the one drawn before
    let last = was.last
    const images = { ...was.images }
    const clean = mapPaths(text, path => {
      images[++last] = path
      return mark(last)
    })
    now = { text: clean === text ? was.text : clean, last, images, shown: marked(clean, images) }
  }
  if (JSON.stringify(now) !== JSON.stringify(was)) await update($, pics, p => ({ ...p, draft: now }))
  await picture($, now.shown)
}

async function add($: $$, text: string): Promise<void> {
  let clean = unnamed(text.trim(), (await read($, pics)).draft.images)
  if (!clean) return
  await typed($, '')
  const kept = new Map<string, string>()
  for (const path of pathsIn(clean)) kept.set(path, await keep($, path))
  clean = mapPaths(clean, path => kept.get(path) ?? path)
  await picture($, pathsIn(clean))
  const at = await $.clock.now()
  const id = Math.random().toString(36).slice(2, 6).padEnd(4, '0')
  await change($, p => ({ ...p, tasks: [...p.tasks, { id, text: clean, status: 'queued', note: '', at }] }))
}

const ask = (t: Task) => W.prompt(t.id, named(t.text), pathsIn(t.text).map((path, i) => `${mark(i + 1)}: ${path}\n`).join(''))

async function tick($: $$): Promise<void> {
  if (isTicking) return
  isTicking = true
  try {
    const me = await $.session.id()
    const now = await $.clock.now()
    let p = await load($)
    const isLive = !!p.worker && now - p.worker.beat < DEAD
    if (isLive && p.worker!.id !== me) return await show($, p)
    if (p.worker?.id !== me || now - p.worker.beat >= BEAT) {
      const left = p.worker?.id !== me
      p = await change($, q => {
        if (q.worker && q.worker.id !== me && now - q.worker.beat < DEAD) return q
        // what a session that is gone was doing may be half done: a person looks first
        const tasks = left ? q.tasks.map(t => (t.status === 'running' || t.status === 'background' ? { ...t, status: 'waiting' as const, note: W.closed } : t)) : q.tasks
        return { ...q, tasks, worker: { id: me, beat: now } }
      })
      if (p.worker?.id !== me) return
    }
    await show($, p)

    if (((await $.session.info()).state?.status ?? 'idle') !== 'idle') {
      idleSince = 0
      return
    }
    idleSince ||= now
    const running = p.tasks.find(t => t.status === 'running')
    if (running) {
      if (now - idleSince >= LOST) await change($, q => patch(q, running.id, { status: 'waiting', note: W.unreported, at: now }))
      return
    }
    if (p.isPaused || now - idleSince < QUIET || p.tasks.some(t => t.status === 'background')) return
    const next = p.tasks.find(t => t.status === 'queued')
    if (!next || (await $.prompt.read()).text.trim()) return
    let isTaken = false
    await change($, q => {
      isTaken = !q.isPaused && q.worker?.id === me && q.tasks.some(t => t.id === next.id && t.status === 'queued')
      return isTaken ? patch(q, next.id, { status: 'running', at: now }) : q
    })
    if (!isTaken) return
    idleSince = 0
    const back = async () => {
      await change($, q => ({ ...patch(q, next.id, { status: 'queued' }), isPaused: true }))
      $.ui.toast(W.refused)
    }
    // not awaited: the tick must go on while the turn starts
    void $.prompt.submit({ text: ask(next), asUser: true }).then(r => (r.drop === undefined ? undefined : back()), back)
  } finally {
    isTicking = false
  }
}

/** Hebrew comes back wrapped and in screen order; other text is wrapped here. */
function rowsOf(text: string, width: number): string[] {
  const rows = rtlRows(text, width).map(r => r.map(c => c.c).join(''))
  return rows.flatMap(row => {
    if ([...row].length <= width) return [row]
    const out = ['']
    for (const word of row.split(' ')) {
      const line = out.at(-1)!
      if (line && line.length + 1 + word.length > width) out.push(word)
      else out[out.length - 1] = line ? `${line} ${word}` : word
    }
    return out
  })
}

export const register: Register = (on, options) => {
  isRtl = options.language === 'he'
  W = isRtl ? WORDS.he : WORDS.en
  on('session.start', async ($, e, next) => {
    if (!e.isInteractive) return next(e)
    await $.command.register({ name: 'pool', description: 'Add a task to the pool, or open it', argumentHint: '[task]', immediate: true })
    await $.tool.register({
      name: 'report',
      description:
        "Reports on a task of the person's task pool, one that came as a prompt starting with [pool:<id>]. Call it before ending that turn: `done` = finished and checked; `waiting` = you need a decision, an approval or something else from the person (say what in `note`), and the pool goes on with the next task meanwhile; `background` = you wait on work that runs by itself, and the pool holds until you report again. A task that was waiting and is finished later in the chat is also reported `done`. `note` = what was done, or what you need, in one to three short plain sentences in the person's language; it is shown under the task. `left` = only when something is still open after it (not checked on screen, a step the person must take, a decision): what, in one short sentence; leave it out when nothing is.",
      inputSchema: {
        type: 'object',
        properties: { id: { type: 'string' }, status: { type: 'string', enum: ['done', 'waiting', 'background'] }, note: { type: 'string' }, left: { type: 'string' } },
        required: ['id', 'status', 'note'],
      },
      isDeferred: false,
    })
    await $.tool.register({ name: 'list', description: "Lists the person's task pool: id, status, text and note of every task. Read-only; only the person adds tasks.", isReadOnly: true })
    const p = await load($)
    await show($, p)
    void sweep($).catch(() => undefined)
    if (p.tasks.some(t => t.status !== 'done') || !(await $.store.get('seen'))) {
      await $.store.set('seen', true)
      void $.ui.open({ id: PANE, title: title() })
    }
    $.clock.every(TICK, () => {
      void tick($).catch(() => undefined)
      void load($).then(q => picture($, picturesOf(q))).catch(() => undefined)
    })
    return next(e)
  })

  on('command.run', { command: 'pool' }, async ($, e) => {
    if (e.args.trim()) {
      await add($, e.args)
      return { text: W.added }
    }
    await $.ui.open({ id: PANE, title: title(), focus: true })
    return { text: W.open }
  })

  on('tool.run', { tool: 'mcp__task-pool__report' }, async ($, e) => {
    const { id, status, note, left } = e as unknown as { id: string; status: Status; note?: string; left?: string }
    if (!['done', 'waiting', 'background'].includes(status)) return { deny: 'status is done, waiting or background' }
    if (!(await load($)).tasks.some(t => t.id === id)) return { deny: `no task ${id} in the pool` }
    const at = await $.clock.now()
    const p = await change($, q => patch(q, id, { status, note: String(note ?? '').slice(0, 600), left: String(left ?? '').slice(0, 300), at }))
    if (status === 'waiting') $.ui.toast(W.needs(note || id))
    return { result: `saved; ${p.tasks.filter(t => t.status === 'queued').length} still queued` }
  })
  on('tool.run', { tool: 'mcp__task-pool__list' }, async $ => ({ result: JSON.stringify((await load($)).tasks.map(({ id, status, text, note, left }) => ({ id, status, text, note, ...(left ? { left } : {}) }))) }))

  on('turn.start', ($, e, next) => {
    if (e.agentId === undefined) {
      const task = /^\[pool:(\w+)\]/.exec(e.text)?.[1]
      turn = task ? { id: e.turnId, task } : null
    }
    return next(e)
  })

  on('turn.complete', async ($, e, next) => {
    const out = await next(e)
    if (e.agentId !== undefined) return out
    const mine = turn?.id === e.turnId ? turn.task : ''
    turn = null
    const p = await load($)
    if (p.worker?.id !== (await $.session.id())) return out
    const isOpen = p.tasks.some(t => t.id === mine && t.status === 'running')
    const at = await $.clock.now()
    if (e.reason === 'answer') {
      if (isOpen) await change($, q => patch(q, mine, { status: 'waiting', note: W.unreported, at }))
    } else if (isOpen || p.tasks.some(t => t.status === 'queued')) {
      // stopped by the person, or by an error: no next task until the person says so
      const set: Partial<Task> = e.reason === 'aborted' ? { status: 'waiting', note: W.stopped, at } : { status: 'queued', note: W.failed, at }
      await change($, q => ({ ...(isOpen ? patch(q, mine, set) : q), isPaused: true }))
      $.ui.toast(W.paused)
    }
    return out
  })

  on('session.end', async ($, e, next) => {
    const me = await $.session.id()
    // what was running stays as it is: the next session marks it
    await change($, q => (q.worker?.id === me ? { ...q, worker: { id: me, beat: 0 } } : q)).catch(() => undefined)
    return next(e)
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const ui = $.ui.resolve(e)
    const { Box, Text, Button, Input } = ui
    const p = await read($, view)
    const { by: small, draft } = await read($, pics)
    const width = Math.max(16, e.props.bodyColumns)
    const isTerminal = e.surface === 'terminal'
    const by = (...s: Status[]) => p.tasks.filter(t => s.includes(t.status))
    // The terminal reorders Hebrew over its whole row: a strong left-to-right blank on both sides of every row keeps the chat's text and ours apart
    const bar = () => (isTerminal ? <Text>{BLANK_L}</Text> : null)
    const edges = (rows: number) => <Text>{Array.from({ length: rows }, () => BLANK_L).join('\n')}</Text>
    const line = (text: string, w: number, look: { bold?: boolean; dimColor?: boolean; color?: string }, max = 3) => {
      if (!isTerminal) return [<Text {...look}>{text}</Text>]
      const all = rowsOf(text, w - 2)
      return all.slice(0, max).map((r, i) => (
        <Text {...look} wrap="truncate-end">
          {BLANK_L}
          {i === max - 1 && all.length > max ? '…' : ''}
          {r}
          {BLANK_L}
        </Text>
      ))
    }
    /** Text at the side the language is read from, buttons at the other */
    const row = (rows: RenderChildren[], buttons?: RenderChildren) => {
      const text = (
        <Box flexDirection="column" alignItems={isRtl ? 'flex-end' : 'flex-start'} flexGrow={1}>
          {rows}
        </Box>
      )
      const side = (
        <Box flexShrink={0}>
          {bar()}
          {buttons}
          {bar()}
        </Box>
      )
      return (
        <Box width="100%" justifyContent="space-between">
          {isRtl ? side : text}
          {isRtl ? text : side}
        </Box>
      )
    }
    /** Small pictures under the text, each terminal row closed on both sides like the text rows */
    const photos = (paths: string[], w: number, rows: number, key: string) => {
      const list = paths.flatMap(path => (small[path] ? [small[path]!] : [])).slice(0, 4)
      if (e.surface !== 'terminal' || !list.length) return null
      const { Image } = $.ui.resolve(e)
      const each = Math.min(32, Math.floor((w - 2 - (list.length - 1)) / list.length))
      if (each < 4) return null
      const boxes = list.map(pic => cellsFor(pic, each, rows))
      const edge = edges(Math.max(...boxes.map(b => b.rows)))
      return (
        <Box flexDirection="row" justifyContent={isRtl ? 'flex-end' : 'flex-start'}>
          {edge}
          <Box flexDirection="row" gap={1}>
            {list.map((pic, i) => (
              <Image key={`${key}-${i}`} source={{ file: pic.file, format: 'png' }} columns={boxes[i]!.columns} rows={boxes[i]!.rows} alt={W.picture} />
            ))}
          </Box>
          {edge}
        </Box>
      )
    }
    const LOOK: Record<Status, { color?: string; dimColor?: boolean }> = { running: { color: 'success' }, background: { color: 'success' }, waiting: { color: 'warning' }, queued: {}, done: { dimColor: true } }
    const task = (t: Task) => {
      const canMove = t.status === 'queued'
      const w = width - (t.status === 'running' ? 4 : 10)
      const paths = pathsIn(t.text)
      const photo = t.status === 'done' ? null : photos(paths, w, 6, `p-${t.id}`)
      const words = named(t.text).replace(/\s+/g, ' ').trim()
      return row(
        [...(words ? line(words, w, LOOK[t.status], t.status === 'done' ? 1 : 3) : []), photo, ...(t.note && t.status !== 'queued' ? line(t.note, w, { color: 'suggestion' }, 6) : []), ...(t.left && t.status !== 'queued' ? line(W.left(t.left), w, { color: 'warning' }, 4) : [])],
        t.status === 'running' ? undefined : (
          <Box gap={1}>
            <Button key={`x-${t.id}`} label="✕" plain dimColor onPress={() => void change($, q => ({ ...q, tasks: q.tasks.filter(x => x.id !== t.id) }))} />
            {canMove && by('queued')[0]?.id !== t.id && (
              <Button key={`up-${t.id}`} label="↑" plain dimColor onPress={() => void change($, q => ({ ...q, tasks: [...q.tasks.filter(x => x.id === t.id), ...q.tasks.filter(x => x.id !== t.id)] }))} />
            )}
            {t.status === 'waiting' && <Button key={`re-${t.id}`} label="↻" plain dimColor onPress={() => void change($, q => patch(q, t.id, { status: 'queued', note: '', left: '' }))} />}
            {t.status === 'waiting' && <Button key={`ok-${t.id}`} label="✓" plain dimColor onPress={() => void change($, q => patch(q, t.id, { status: 'done' }))} />}
          </Box>
        ),
      )
    }
    const section = (title: string, list: Task[]) =>
      list.length > 0 && (
        <Box flexDirection="column" width="100%">
          {row(line(title, width, { bold: true }))}
          {list.map(task)}
        </Box>
      )
    const isBusy = by('running', 'background').length > 0
    const state = !p.isMine && p.worker ? W.state.other : p.isPaused ? W.state.paused : isBusy ? W.state.busy : W.state.idle
    const done = by('done').sort((a, b) => b.at - a.at)
    const field = <Input key="new" placeholder={W.field} submitLabel="add" rows={FIELD} autoFocus value={draft.text} onInput={text => typed($, text)} onSubmit={text => add($, text)} />
    return (
      <Box flexDirection="column" width="100%" gap={1}>
        {row(
          line(state, width - 14, { color: p.isPaused ? 'warning' : 'success' }),
          !p.isMine && p.worker ? (
            <Button
              key="here"
              label={W.here}
              onPress={async () => {
                const worker = { id: await $.session.id(), beat: await $.clock.now() }
                await change($, q => ({ ...q, worker }))
              }}
            />
          ) : (
            <Button key="pause" label={p.isPaused ? W.resume : W.pause} onPress={() => void change($, q => ({ ...q, isPaused: !q.isPaused }))} />
          ),
        )}
        {done.length > 0 && row(
          [],
          <Button key="clear" label={W.clear(done.length)} onPress={() => void change($, q => ({ ...q, tasks: q.tasks.filter(t => t.status !== 'done') }))} />,
        )}
        {isTerminal ? (
          <Box flexDirection="row" width="100%">
            {edges(FIELD)}
            <Box width={width - 2}>{field}</Box>
            {edges(FIELD)}
          </Box>
        ) : field}
        {photos(draft.shown, width, 8, 'draft')}
        {section(W.running, by('running', 'background'))}
        {section(W.waiting(by('waiting').length), by('waiting'))}
        {section(W.queued(by('queued').length), by('queued'))}
        {section(W.done, done)}
        {p.tasks.length === 0 && row(line(W.empty, width, { dimColor: true }))}
      </Box>
    )
  })
}
