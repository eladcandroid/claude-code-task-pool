import { expect, mock, test } from 'claude-code/testing'

const paneOf = (columns: number) => ({ plugin: 'task-pool', component: 'Pane', requestId: 'task-pool', props: { title: 'x', isFocused: false, bodyColumns: columns, placement: 'dock', scroll: { offset: 0, bodyRows: 40 }, view: {} } }) as const
const PANE = paneOf(44)

/** The engine beneath the mod: one idle session whose status and draft the test sets. */
function engine(on: any, id = 's1', store: Record<string, unknown> = {}) {
  const clock = mock.clock(on, { now: 1_000_000 })
  mock.store(on, store as never)
  const w = { status: 'idle', draft: '', sent: [] as string[], drop: '', opened: [] as any[] }
  on('command.register', () => ({ value: { command: 'pool' } }))
  on('tool.register', (_: unknown, e: any) => ({ value: { tool: `mcp__task-pool__${e.name}` } }))
  on('ui.open', (_: unknown, e: any) => {
    w.opened.push(e)
    return { value: { isPlaced: true } }
  })
  on('ui.close', () => ({ value: undefined }))
  on('ui.status', () => ({ value: undefined }))
  on('ui.toast', () => ({ value: undefined }))
  on('session.id', () => ({ value: id }))
  on('session.cwd', () => ({ value: '/p' }))
  on('session.repo', () => ({ value: null }))
  on('session.info', () => ({ value: { transcriptPath: '', state: { status: w.status } } }))
  on('session.start', (_: unknown, e: any) => ({ cwd: e.cwd }))
  on('prompt.read', () => ({ value: { text: w.draft, cursor: 0 } }))
  on('prompt.submit', (_: unknown, e: any) => {
    w.sent.push(e.text)
    return w.drop ? { drop: w.drop } : { text: e.text }
  })
  on('turn.start', (_: unknown, e: any) => ({ turnId: e.turnId }))
  on('turn.complete', (_: unknown, e: any) => ({ text: e.answer }))
  const ran: string[] = []
  on('env.get', (_: unknown, e: any) => ({ value: e.name === 'HOME' ? '/h' : undefined }))
  on('process.run', (_: unknown, e: any) => {
    ran.push(e.argv.join(' '))
    const isThere = !e.argv.join(' ').includes('missing') && (e.argv[1] !== '-g' || ran.some(r => !r.includes('missing') && r.endsWith(`--out ${e.argv.at(-1)}`)))
    return { value: { exitCode: isThere ? 0 : 1, stdout: e.argv[1] === '-g' && isThere ? 'pixelWidth: 640\n  pixelHeight: 320\n' : '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  return { clock, w, ran }
}
const START = { cwd: '/p', surface: 'terminal', isInteractive: true } as const
const idOf = (text: string) => /\[pool:(\w+)\]/.exec(text)![1]!
const end = (turnId: string, reason: 'answer' | 'aborted' | 'error') => ({ answer: 'x', durationMs: 1, isAborted: reason === 'aborted', turnId, reason })
const run = ($: any, args: string) => $.command.run({ command: 'pool', args })
const report = ($: any, id: string, status: string, note = 'n') => $.tool.call({ tool: 'mcp__task-pool__report', id, status, note })
const list = async ($: any) => JSON.parse((await $.tool.call({ tool: 'mcp__task-pool__list' })).result) as { id: string; status: string; text: string; note: string }[]

test('added while busy, taken in order when idle, reported, and the next one follows', async ($, on) => {
  const { clock, w } = engine(on)
  await $.session.start(START)
  w.status = 'busy'
  await run($, 'משימה ראשונה')
  await run($, 'second task')
  await clock.advance(30_000)
  expect(w.sent.length).toBe(0)

  w.status = 'idle'
  await clock.advance(3_000)
  expect(w.sent.length).toBe(0) // a pause first, the person may be answering
  await clock.advance(9_000)
  expect(w.sent.length).toBe(1)
  expect(w.sent[0]!.includes('משימה ראשונה')).toBe(true)
  const id = idOf(w.sent[0]!)
  w.status = 'busy'
  await $.turn.start({ text: w.sent[0]!, turnId: 't1' })
  await clock.advance(30_000)
  await report($, id, 'done')
  await $.turn.complete(end('t1', 'answer') as never)
  w.status = 'idle'
  await clock.advance(12_000)
  expect(w.sent.length).toBe(2)
  expect(w.sent[1]!.includes('second task')).toBe(true)
  expect((await list($)).map(t => t.status)).toEqual(['done', 'running'])
})

test('a draft in the prompt box holds the pool', async ($, on) => {
  const { clock, w } = engine(on)
  await $.session.start(START)
  await run($, 'a')
  w.draft = 'half a sentence'
  await clock.advance(30_000)
  expect(w.sent.length).toBe(0)
  w.draft = ''
  await clock.advance(6_000)
  expect(w.sent.length).toBe(1)
})

test('stopped by the person: the pool pauses; no report: the task waits; waiting on background work: it holds', async ($, on) => {
  const { clock, w } = engine(on)
  await $.session.start(START)
  for (const t of ['a', 'b', 'c', 'd']) await run($, t)
  await clock.advance(12_000)
  await $.turn.start({ text: w.sent[0]!, turnId: 't1' })
  await $.turn.complete(end('t1', 'answer') as never)
  expect((await list($))[0]).toMatchObject({ status: 'waiting', note: 'ended without a report' })

  await clock.advance(12_000)
  await $.turn.start({ text: w.sent[1]!, turnId: 't2' })
  await report($, idOf(w.sent[1]!), 'background')
  await $.turn.complete(end('t2', 'answer') as never)
  await clock.advance(200_000)
  expect(w.sent.length).toBe(2)
  await report($, idOf(w.sent[1]!), 'done')

  await clock.advance(12_000)
  await $.turn.start({ text: w.sent[2]!, turnId: 't3' })
  await $.turn.complete(end('t3', 'aborted') as never)
  await clock.advance(60_000)
  expect(w.sent.length).toBe(3)
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await ui.press({ key: 'pause' })
  await clock.advance(12_000)
  expect(w.sent.length).toBe(4)
  await ui.unmount()
})

test('a prompt that is refused goes back to the queue and the pool pauses', async ($, on) => {
  const { clock, w } = engine(on)
  w.drop = 'no'
  await $.session.start(START)
  await run($, 'a')
  await clock.advance(60_000)
  expect(w.sent.length).toBe(1)
  expect((await list($))[0]!.status).toBe('queued')
})

test('another live session keeps the pool; one that is gone leaves it, its half-done task to be looked at', async ($, on) => {
  const task = { id: 'aaaa', text: 'x', status: 'running', note: '', at: 1 }
  const { clock, w } = engine(on, 's2', { 'pool:/p': { tasks: [task, { ...task, id: 'bbbb', status: 'queued' }], isPaused: false, worker: { id: 's1', beat: 1_000_000 } } })
  await $.session.start(START)
  await clock.advance(60_000)
  expect(w.sent.length).toBe(0)
  await clock.advance(60_000)
  expect(w.sent.length).toBe(1)
  expect((await list($)).map(t => t.status)).toEqual(['waiting', 'running'])
})

test('the pane adds, removes and moves, on every surface it draws on', async ($, on) => {
  const { w } = engine(on)
  w.status = 'busy'
  await $.session.start(START)
  for (const surface of ['terminal', 'desktop'] as const) {
    for (const columns of [24, 60]) {
      const ui = await $.ui.mount({ ...paneOf(columns), surface })
      await ui.input({ key: 'new', text: `לתקן את הכפתור במסך CRM ${surface} ${columns}, ולבדוק שהוא עובד גם בטלפון` })
      await ui.input({ key: 'new', text: '   ' })
      await ui.input({ key: 'new', text: 'b' })
      const [a, b] = await list($)
      expect((await list($)).length).toBe(2)
      await ui.press({ key: `up-${b!.id}` })
      expect((await list($))[0]!.id).toBe(b!.id)
      await ui.press({ key: `x-${a!.id}` })
      await ui.press({ key: `x-${b!.id}` })
      expect((await list($)).length).toBe(0)
      await ui.unmount()
    }
  }
})

test('a pasted picture is drawn small, while typing and in its task, and the task keeps its own copy', async ($, on) => {
  const { w, ran } = engine(on)
  w.status = 'busy'
  await $.session.start(START)
  const ui = await $.ui.mount({ ...paneOf(60), surface: 'terminal' })
  const text = 'לתקן את זה /var/T/clipboard-1.png ולבדוק'
  await ui.input({ key: 'new', text, kind: 'change' } as never)
  expect(await ui.find({ type: 'Image' })).toBeDefined() // before it is even added
  const field = async () => ((await ui.find({ key: 'new' })) as any).props.value
  expect(await field()).toBe('לתקן את זה [Image #1] ולבדוק')
  await ui.input({ key: 'new', text: 'לתקן', kind: 'change' } as never) // the mark was deleted
  expect(await ui.find({ type: 'Image' })).toBeUndefined()
  await ui.input({ key: 'new', text, kind: 'change' } as never)
  expect(await field()).toBe('לתקן את זה [Image #2] ולבדוק')
  await ui.input({ key: 'new', text: await field() })
  expect(await field()).toBe('')
  const [t] = await list($)
  expect(/^לתקן את זה \/h\/\.claude\/state\/task-pool\/[0-9a-f]{16}\.png ולבדוק$/.test(t!.text)).toBe(true)
  expect(ran.some(r => r.startsWith('cp /var/T/clipboard-1.png /h/'))).toBe(true)
  expect(await ui.find({ key: `p-${t!.id}-0` })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /clipboard|state/ })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /Image #1/ })).toBeDefined()
  await ui.press({ key: `x-${t!.id}` })
  await ui.input({ key: 'new', text: 'x /var/T/missing.png' })
  expect(await ui.find({ type: 'Image' })).toBeUndefined()
  await ui.unmount()
})

test('a finished task shows what was done and what is left, and the finished ones are cleared together', async ($, on) => {
  const { w } = engine(on)
  w.status = 'busy'
  await $.session.start(START)
  await run($, 'first')
  await run($, 'second')
  const [a] = await list($)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await ui.find({ key: 'clear' })).toBeUndefined()
  await $.tool.call({ tool: 'mcp__task-pool__report', id: a!.id, status: 'done', note: 'built and sent', left: 'look at it' } as never)
  expect(((await ui.find({ type: 'Text', text: /built and sent/ })) as any).props.color).toBe('suggestion')
  expect(((await ui.find({ type: 'Text', text: /look at it/ })) as any).props.color).toBe('warning')
  await ui.press({ key: 'clear' })
  expect((await list($)).map(t => t.text)).toEqual(['second'])
  expect(await ui.find({ key: 'clear' })).toBeUndefined()
  await ui.unmount()
})

test('in the terminal every Hebrew row, and the text box, is closed on both sides', { options: { language: 'he' } }, async ($, on) => {
  const { w } = engine(on)
  w.status = 'busy'
  await $.session.start(START)
  await run($, 'משימה ארוכה מאוד '.repeat(12))
  const [a] = await list($)
  await report($, a!.id, 'waiting', 'סיכום ארוך של מה שנעשה '.repeat(8))
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  const words = (n: any): string => (typeof n === 'string' ? n : Array.isArray(n) ? n.map(words).join('') : n?.children ? words(n.children) : '')
  const rows = ((await ui.findAll({ type: 'Text' })) as any[]).map(t => t.text || words(t)).filter(t => /[א-ת]/.test(t))
  expect(rows.length > 6).toBe(true)
  expect(rows.filter(t => !(t.startsWith('\u2800') && t.endsWith('\u2800')))).toEqual([])
  expect((await ui.findAll({ type: 'Text' }) as any[]).filter(t => (t.text || words(t)) === '\u2800\n\u2800').length).toBe(2)
  await ui.unmount()
})

test('speaks English by default and Hebrew by option', { options: { language: 'he' } }, async ($, on) => {
  const { clock, w } = engine(on)
  await $.session.start(START)
  expect((await run($, 'a')).text).toBe('נוסף למאגר.')
  await clock.advance(12_000)
  expect(w.sent[0]!.includes('משימה מהמאגר שלי')).toBe(true)
})

test('a long English summary goes on to the next row', async ($, on) => {
  const { w } = engine(on)
  w.status = 'busy'
  await $.session.start(START)
  await run($, 'a')
  const [a] = await list($)
  await report($, a!.id, 'done', 'one two three four five six seven eight nine ten eleven twelve')
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await ui.find({ type: 'Text', text: /one two/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /twelve/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /one two.*twelve/ })).toBeUndefined()
  await ui.unmount()
})

test('a task opens in a popup with everything about it; closing goes back to it in the list', async ($, on) => {
  const { w } = engine(on)
  w.status = 'busy'
  await $.session.start(START)
  const long = `${'word '.repeat(80)}\nlast line`
  await run($, long)
  await run($, 'other')
  const [a, b] = (await list($)).map(t => t.id)
  await $.tool.call({ tool: 'mcp__task-pool__report', id: a!, status: 'waiting', note: 'which one?', left: 'to choose' } as never)
  for (const surface of ['terminal', 'desktop'] as const) {
    const pane = await $.ui.mount({ ...PANE, surface })
    await pane.press({ key: `t-${a}` })
    expect(w.opened.at(-1)).toMatchObject({ id: 'task-pool-task', focus: true, closeOnEscape: true })
    const pop = await $.ui.mount({ ...paneOf(90), requestId: 'task-pool-task', surface } as never) as any
    for (const text of [/last line/, /which one\?/, /to choose/]) expect(await pop.find({ type: 'Text', text })).toBeDefined()
    await pop.press({ key: 'next' })
    expect(await pop.find({ type: 'Text', text: /other/ })).toBeDefined()
    expect(await pop.find({ key: 'again' })).toBeUndefined()
    await pop.press({ key: 'back' })
    await pop.press({ key: 'close' })
    expect(w.opened.at(-1)).toMatchObject({ id: 'task-pool', focus: true })
    await pop.unmount()
    await pane.unmount()
  }
  const pane = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await pane.press({ key: `t-${a}` })
  const pop = await $.ui.mount({ ...paneOf(90), requestId: 'task-pool-task', surface: 'terminal' } as never) as any
  await pop.press({ key: 'finish' })
  expect((await list($)).map(t => [t.id, t.status])).toEqual([[a, 'done'], [b, 'queued']])
  await pop.unmount()
  await pane.unmount()
})

test('in a narrow terminal the task opens in the pane itself, and closing it draws the list again', async ($, on) => {
  const { w } = engine(on)
  w.status = 'busy'
  await $.session.start(START)
  await run($, 'first')
  await run($, 'second')
  const [a, b] = (await list($)).map(t => t.id)
  const base = paneOf(80)
  const before = w.opened.length
  const ui = await $.ui.mount({ ...base, props: { ...base.props, placement: 'inline' }, surface: 'terminal' } as never) as any
  await ui.press({ key: `t-${b}` })
  expect(w.opened.length).toBe(before)
  expect(await ui.find({ key: 'new' })).toBeUndefined()
  await ui.press({ key: 'close' })
  expect(await ui.find({ key: 'new' })).toBeDefined()
  await ui.press({ key: `t-${b}` })
  await ui.press({ key: 'remove' })
  expect((await list($)).map(t => t.id)).toEqual([a])
  expect(await ui.find({ key: `t-${a}` })).toBeDefined()
  await ui.unmount()
})

test('a line stands between two tasks of a list, not before the first or after the last', async ($, on) => {
  const { w } = engine(on)
  w.status = 'busy'
  await $.session.start(START)
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  const lines = async () => (await ui.findAll({ type: 'Text', text: /──/ })).length
  await run($, 'a')
  expect(await lines()).toBe(0)
  await run($, 'b')
  await run($, 'c')
  expect(await lines()).toBe(2)
  await ui.unmount()
})
