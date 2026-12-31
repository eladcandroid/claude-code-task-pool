import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register, RenderChildren, RenderInput } from 'claude-code'

import type { Draft, Nav, Pics, Pool, Status, Task, View } from '../types'
import { cellsFor, keep, mapPaths, mark, marked, named, pathsIn, sweep, thumb, unnamed } from './images'
import { canRemove, canTop, inOrder, isWaiting, keyAct, type Act } from './keys'
import { BLANK_L, rtlRows } from './rtl'
import { WORDS } from './words'

const PANE = 'task-pool'
const POPUP = 'task-pool-task'
let isRtl = false
let W = WORDS.en
const title = () => `${BLANK_L}${W.title}${BLANK_L}`
const TICK = 3_000
const QUIET = 6_000 // idle this long before a task is taken: the person may still be answering
const LOST = 60_000 // a task still "running" while the session is idle this long ended without a report
const BEAT = 20_000
const DEAD = 90_000 // a worker session silent this long is gone
const KEEP_DONE = 20
const REDRAW = 60
const FIELD = 2 // rows of the text box

const EMPTY: Pool = { tasks: [], isPaused: false, worker: null }
const view = atom({ plugin: 'task-pool', key: 'view' } as const, { ...EMPTY, isMine: false } as View, { shape: 'view-1' })
const NO_DRAFT: Draft = { text: '', last: 0, images: {}, shown: [] }
const pics = atom({ plugin: 'task-pool', key: 'pics' } as const, { by: {}, draft: NO_DRAFT } as Pics, { shape: 'pics-2' })
const nav = atom({ plugin: 'task-pool', key: 'nav' } as const, { ring: '', open: '', isInline: false } as Nav, { shape: 'nav-2' })

type $$ = EngineInterface
let turn: { id: string; task: string } | null = null
let idleSince = 0
let isTicking = false
const making = new Set<string>()
let removed: { task: Task; at: number }[] = [] // the last ones removed and their places, for undo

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

/* ---- what a person does to a task: the same from a button, a key and the popup */

async function remove($: $$, which: (t: Task) => boolean): Promise<void> {
  let out: typeof removed = []
  await change($, q => {
    out = q.tasks.flatMap((task, at) => (which(task) && canRemove(task) ? [{ task, at }] : []))
    return out.length ? { ...q, tasks: q.tasks.filter(t => !out.some(x => x.task === t)) } : q
  })
  if (!out.length) return
  removed = out
  $.ui.toast(W.removed(out.length))
}
async function undo($: $$): Promise<void> {
  const back = removed
  removed = []
  await change($, q => {
    const tasks = [...q.tasks]
    for (const { task, at } of back) if (!tasks.some(t => t.id === task.id)) tasks.splice(at, 0, task)
    return tasks.length > q.tasks.length ? { ...q, tasks } : q
  })
}
const toTop = ($: $$, id: string) => change($, q => {
  const t = q.tasks.find(x => x.id === id)
  return t && canTop(q, t) ? { ...q, tasks: [t, ...q.tasks.filter(x => x !== t)] } : q
})
const settle = ($: $$, id: string, set: Partial<Task>) => change($, q => (q.tasks.some(t => t.id === id && isWaiting(t)) ? patch(q, id, set) : q))
const again = ($: $$, id: string) => settle($, id, { status: 'queued', note: '', left: '' })
const finish = ($: $$, id: string) => settle($, id, { status: 'done' })
const pause = ($: $$) => change($, q => ({ ...q, isPaused: !q.isPaused }))

const ringAt = ($: $$, key: string) => update($, nav, n => (n.ring === key ? n : { ...n, ring: key }))
/** Not waited for: a press or a key ends before it */
function ringTo($: $$, key: string): void {
  const go = async () => {
    await $.clock.sleep(REDRAW) // the ring is kept by place: asked before the new order is drawn, it lands on the neighbour
    const out = await $.ui.focus({ requestId: PANE, key })
    if (!('deny' in out)) await ringAt($, key) // our own hook does not hear a move that we make
  }
  void go().catch(() => undefined)
}
/** Over the whole window; in the pane itself where it sits above the prompt: a narrow terminal does not let a mod open a pane again by itself. */
async function popup($: $$, id: string, isInline: boolean): Promise<void> {
  await update($, nav, n => ({ ...n, open: id, isInline }))
  if (isInline) return ringTo($, 'close')
  await $.ui.close({ id: PANE }) // a pane that has the keyboard does not give it to another; closing the popup opens this one again
  await $.ui.open({ id: POPUP, title: `${BLANK_L}${W.task}${BLANK_L}`, focus: true, closeOnEscape: true, placement: 'full' })
}
/** The task is closed: the keyboard goes back to it in the list. Heard from Esc and from our own buttons, done once. */
async function back($: $$): Promise<void> {
  const { open, isInline } = await read($, nav)
  if (!open) return
  await update($, nav, n => ({ ...n, open: '' }))
  if (!isInline) await $.ui.open({ id: PANE, title: title(), focus: true }).catch(() => undefined)
  ringTo($, (await load($)).tasks.some(t => t.id === open) ? `t-${open}` : 'new')
}
const closePopup = async ($: $$) => {
  if (!(await read($, nav)).isInline) await $.ui.close({ id: POPUP })
  await back($)
}
const act = async ($: $$, a: Act): Promise<void> => {
  if (a.do === 'pause') await pause($)
  if (a.do === 'undo') await undo($)
  if (a.do === 'clear') await remove($, t => t.status === 'done')
  if (a.do === 'remove') await remove($, t => t.id === a.id)
  if (a.do === 'top') await toTop($, a.id!)
  if (a.do === 'again') await again($, a.id!)
  if (a.do === 'finish') await finish($, a.id!)
  if (a.to) ringTo($, a.to)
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

/** One task, whole */
const details = async ($: $$, e: RenderInput<'Pane'>) => {
  const ui = $.ui.resolve(e)
  const { Box, Text, Button } = ui
  const { open } = await read($, nav)
  const p = await read($, view)
  const { by: small } = await read($, pics)
  const list = inOrder(p)
  const at = list.findIndex(t => t.id === open)
  const t = list[at]
  const isTerminal = e.surface === 'terminal'
  const width = Math.min(100, Math.max(20, e.props.bodyColumns - 2))
  const inner = width - 4 // the frame and one blank at each side
  const bar = () => (isTerminal ? <Text>{BLANK_L}</Text> : null)
  const side = isRtl ? 'flex-end' : 'flex-start'
  const words = (text: string, look: { bold?: boolean; dimColor?: boolean; color?: string } = {}) =>
    isTerminal
      ? rowsOf(text, inner - 2).map(r => (
          <Text {...look} wrap="truncate-end">
            {BLANK_L}
            {r}
            {BLANK_L}
          </Text>
        ))
      : [<Text {...look}>{text}</Text>]
  const part = (head: string, body: RenderChildren) => (
    <Box flexDirection="column" width="100%" alignItems={side}>
      {words(head, { bold: true })}
      {body}
    </Box>
  )
  const button = (key: string, hotkey: string, label: string, onPress: () => unknown, isFirst = false) => (
    <Box>
      {bar()}
      <Button key={key} hotkey={hotkey} label={label} plain onPress={async () => void (await onPress())} {...(isFirst ? { autoFocus: true as const } : {})} />
      {bar()}
    </Box>
  )
  const then = (what: Promise<unknown>) => what.then(() => closePopup($))
  const beside = list[at + 1] ?? list[at - 1]
  const show1 = (to: Task) => update($, nav, n => ({ ...n, open: to.id }))
  const paths = t ? pathsIn(t.text) : []
  const photos = () => {
    const pictures = paths.flatMap(path => (small[path] ? [small[path]!] : [])).slice(0, 4)
    if (e.surface !== 'terminal' || !pictures.length) return null
    const { Image } = $.ui.resolve(e)
    const each = Math.min(48, Math.floor((inner - pictures.length + 1) / pictures.length))
    if (each < 4) return null
    return (
      <Box flexDirection="row" gap={1}>
        {pictures.map((pic, i) => {
          const box = cellsFor(pic, each, 12)
          return <Image key={`big-${i}`} source={{ file: pic.file, format: 'png' }} columns={box.columns} rows={box.rows} alt={W.picture} />
        })}
      </Box>
    )
  }
  const LOOK: Record<Status, string | undefined> = { running: 'success', background: 'success', waiting: 'warning', queued: undefined, done: undefined }
  const minutes = t ? Math.max(0, Math.floor(((await $.clock.now()) - t.at) / 60_000)) : 0
  const ago = minutes < 60 ? W.ago(minutes, 'm') : minutes < 1440 ? W.ago(Math.floor(minutes / 60), 'h') : W.ago(Math.floor(minutes / 1440), 'd')
  return (
    <Box width="100%" justifyContent="center">
      <Box flexDirection="column" gap={1} width={width} borderStyle="round" paddingX={1} alignItems={side}>
        {t ? (
          <Box flexDirection="column" width="100%" alignItems={side}>
            {words(`${W.is[t.status]} · ${ago}`, LOOK[t.status] ? { color: LOOK[t.status]! } : { dimColor: true })}
          </Box>
        ) : (
          <Box>{words(W.gone, { dimColor: true })}</Box>
        )}
        {t && part(W.asked, words(named(t.text).trim()))}
        {t && photos()}
        {t && t.note && t.status !== 'queued' && part(t.status === 'done' ? W.report : W.question, words(t.note, { color: 'suggestion' }))}
        {t && t.left && t.status !== 'queued' && part(W.still, words(t.left, { color: 'warning' }))}
        <Box flexWrap="wrap" columnGap={2} width="100%" justifyContent={side}>
          {button('close', 'q', W.act.close, () => closePopup($), true)}
          {t && isWaiting(t) && button('again', 'r', W.act.again, () => then(again($, t.id)))}
          {t && isWaiting(t) && button('finish', 'f', W.act.finish, () => then(finish($, t.id)))}
          {t && canTop(p, t) && button('top', 't', W.act.top, () => then(toTop($, t.id)))}
          {t && canRemove(t) && button('remove', 'd', W.act.remove, () => then(remove($, x => x.id === t.id).then(() => beside && show1(beside))))}
          {t && list.length > 1 && button('back', 'k', W.act.back, () => show1(list.at(at - 1)!))}
          {t && list.length > 1 && button('next', 'j', W.act.next, () => show1(list[(at + 1) % list.length]!))}
        </Box>
      </Box>
    </Box>
  )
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
    await update($, nav, n => ({ ...n, open: '' }))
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

  on('ui.focus', { requestId: PANE }, async ($, e, next) => {
    const out = await next(e)
    if (!('deny' in out)) await ringAt($, e.element ?? '')
    return out
  })

  // Tab, the arrows and Enter are the engine's; here: up and down go from task to task, and one letter does what a button does
  on('ui.key', { component: 'Pane', requestId: PANE }, async ($, e, next) => {
    if (e.ctrl || e.meta) return next(e)
    const { ring, open } = await read($, nav)
    if (open) {
      if (e.key !== 'escape') return next(e) // the letters are on its buttons
      void back($).catch(() => undefined)
      return {}
    }
    const a = keyAct(e.key, ring, await read($, view))
    if (!a) return next(e)
    void act($, a).catch(() => undefined) // a key is answered at once, the write may take longer
    return {}
  })

  on('ui.close', { id: POPUP }, async ($, e, next) => {
    const out = await next(e)
    if (e.origin?.kind === 'person') await back($)
    return out
  })

  on('ui.render', { component: 'Pane', requestId: POPUP }, details)

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    if ((await read($, nav)).open) return details($, e)
    const ui = $.ui.resolve(e)
    const { Box, Text, Button, Input } = ui
    const p = await read($, view)
    const { by: small, draft } = await read($, pics)
    const { ring } = await read($, nav)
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
      const w = width - (t.status === 'running' ? 5 : 11) // one column is the bar that marks where the keyboard is
      const isOn = e.props.isFocused && ring === `t-${t.id}`
      const paths = pathsIn(t.text)
      const photo = t.status === 'done' ? null : photos(paths, w, 6, `p-${t.id}`)
      const words = named(t.text).replace(/\s+/g, ' ').trim()
      const body = [...(words ? line(words, w, { ...LOOK[t.status], ...(isOn ? { bold: true, dimColor: false } : {}) }, t.status === 'done' ? 1 : 3) : []), photo, ...(t.note && t.status !== 'queued' ? line(t.note, w, { color: 'suggestion' }, 6) : []), ...(t.left && t.status !== 'queued' ? line(W.left(t.left), w, { color: 'warning' }, 4) : [])]
      return row(
        [
          <Button key={`t-${t.id}`} label={words || W.picture} plain onPress={() => popup($, t.id, isTerminal && e.props.placement === 'inline')}>
            <Box flexDirection="column" alignItems={isRtl ? 'flex-end' : 'flex-start'} {...(isOn ? { backgroundColor: 'userMessageBackground' as const } : {})}>
              {body}
            </Box>
          </Button>,
        ],
        t.status === 'running' ? undefined : (
          <Box gap={1}>
            <Button key={`x-${t.id}`} label="✕" plain dimColor onPress={() => void remove($, x => x.id === t.id)} />
            {canTop(p, t) && (
              <Button key={`up-${t.id}`} label="↑" plain dimColor onPress={() => void toTop($, t.id)} />
            )}
            {t.status === 'waiting' && <Button key={`re-${t.id}`} label="↻" plain dimColor onPress={() => void again($, t.id)} />}
            {t.status === 'waiting' && <Button key={`ok-${t.id}`} label="✓" plain dimColor onPress={() => void finish($, t.id)} />}
          </Box>
        ),
      )
    }
    /** A thin line between two tasks */
    const rule = () => <Text dimColor wrap="truncate-end">{`${BLANK_L}${'─'.repeat(width - 2)}${BLANK_L}`}</Text>
    const section = (title: string, list: Task[]) =>
      list.length > 0 && (
        <Box flexDirection="column" width="100%">
          {row(line(title, width, { bold: true }))}
          {isTerminal ? list.flatMap((t, i) => (i ? [rule(), task(t)] : [task(t)])) : <Box flexDirection="column" width="100%" gap={1}>{list.map(task)}</Box>}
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
            <Button key="pause" label={p.isPaused ? W.resume : W.pause} onPress={() => void pause($)} />
          ),
        )}
        {done.length > 0 && row(
          [],
          <Button key="clear" label={W.clear(done.length)} onPress={() => void remove($, t => t.status === 'done')} />,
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
        {isTerminal && row(line(e.props.isFocused ? W.keys : W.enter, width - 2, { dimColor: true }, 6))}
      </Box>
    )
  })
}
