import type { EngineInterface } from 'claude-code'

import type { Pic } from '../types'

const EXT = '(?:png|jpe?g|gif|webp|heic|tiff?|bmp)'
/** A picture's absolute path, as a paste or a drop writes it: bare with escaped spaces, or in quotes. Not a web address. */
const PATH = new RegExp(`(['"])(\\/[^'"\\n]+\\.${EXT})\\1|(?<![\\w:/.~])(?:file:\\/\\/)?(\\/(?:\\\\.|[^\\s\\\\'"])+\\.${EXT})(?![\\w.])`, 'gi')
const real = (quoted?: string, bare?: string) => quoted ?? (bare ?? '').replace(/\\(.)/g, '$1')

export const pathsIn = (text: string): string[] => [...new Set([...text.matchAll(PATH)].map(m => real(m[2], m[3])))]
export const mapPaths = (text: string, fn: (path: string) => string): string => text.replace(PATH, (_all, _q, quoted?: string, bare?: string) => fn(real(quoted, bare)))

const MARK = /\[Image #(\d+)\]/g
export const mark = (n: number | string): string => `[Image #${n}]`
/** A text as a person reads it: every path as [Image #n], counted from 1. */
export const named = (text: string): string => {
  const paths = pathsIn(text)
  return mapPaths(text, path => mark(paths.indexOf(path) + 1))
}
/** Paths of the marks still in a draft */
export const marked = (text: string, images: Record<string, string>): string[] => [...new Set([...text.matchAll(MARK)].flatMap(m => images[m[1]!] ?? []))]
/** A draft back with its paths; a mark that stands for no pasted picture stays as typed. */
export const unnamed = (text: string, images: Record<string, string>): string => text.replace(MARK, (all, n: string) => (images[n] ? ` "${images[n]}" ` : all)).replace(/ {2,}/g, ' ').trim()

/** The box of cells a picture is drawn in, its proportions kept: a cell is about twice as tall as wide. */
export function cellsFor(pic: Pic, columns: number, rows: number): { columns: number; rows: number } {
  const wide = (r: number) => Math.round((r * 2 * pic.width) / pic.height)
  if (wide(rows) <= columns) return { columns: Math.max(2, wide(rows)), rows }
  return { columns, rows: Math.max(1, Math.min(rows, Math.round((columns * pic.height) / (2 * pic.width)))) }
}

const hash = (s: string) => {
  let a = 0x811c9dc5
  let b = 0x1b873593
  for (let i = 0; i < s.length; i++) {
    a = Math.imul(a ^ s.charCodeAt(i), 0x01000193)
    b = Math.imul(b ^ s.charCodeAt(i), 0x5bd1e995)
  }
  return [a, b].map(x => (x >>> 0).toString(16).padStart(8, '0')).join('')
}
async function run($: EngineInterface, ...argv: string[]): Promise<{ exitCode: number; stdout: string }> {
  return $.process.run(argv, { timeoutMs: 15_000 }).catch(() => ({ exitCode: 1, stdout: '' }))
}
let made = ''
async function folder($: EngineInterface): Promise<string> {
  if (made) return made
  const dir = `${(await $.env.get('HOME')) ?? '/tmp'}/.claude/state/task-pool`
  await run($, 'mkdir', '-p', '-m', '700', dir)
  return (made = dir)
}

/** A pasted picture sits in the system's temporary folder, which is emptied after some days: a task keeps its own copy. */
export async function keep($: EngineInterface, path: string): Promise<string> {
  const dir = await folder($)
  if (path.startsWith(`${dir}/`)) return path
  const to = `${dir}/${hash(path)}${/\.\w+$/.exec(path)?.[0].toLowerCase() ?? '.png'}`
  return (await run($, 'cp', path, to)).exitCode === 0 ? to : path
}

async function measure($: EngineInterface, file: string): Promise<Pic | null> {
  const { stdout } = await run($, 'sips', '-g', 'pixelWidth', '-g', 'pixelHeight', file)
  const of = (k: string) => Number(new RegExp(`${k}: (\\d+)`).exec(stdout)?.[1] ?? 0)
  const [width, height] = [of('pixelWidth'), of('pixelHeight')]
  return width && height ? { file, width, height } : null
}

/** A small PNG of it, the only kind the terminal draws; null = there is no such picture. */
export async function thumb($: EngineInterface, path: string): Promise<Pic | null> {
  const file = `${await folder($)}/small-${hash(path)}.png`
  // made before, by another session or for a file that is gone by now
  const had = await measure($, file)
  if (had) return had
  await run($, 'sips', '-s', 'format', 'png', '-Z', '640', path, '--out', file)
  return measure($, file)
}
/** Copies of tasks long gone. */
export async function sweep($: EngineInterface): Promise<void> {
  await run($, 'find', await folder($), '-type', 'f', '-mtime', '+60', '-delete')
}
