export type Status = 'queued' | 'running' | 'background' | 'waiting' | 'done'
export type Task = { id: string; text: string; status: Status; note: string; /** what is still needed after it, if anything */ left?: string; at: number }
/** One pool per project, kept across sessions. `worker` = the one session that takes tasks from it. */
export type Pool = { tasks: Task[]; isPaused: boolean; worker: { id: string; beat: number } | null }
export type View = Pool & { isMine: boolean }

/** A small PNG of a pasted picture */
export type Pic = { file: string; width: number; height: number }
/** The text being typed: a pasted path is written as [Image #n]. `text` = the field as last rewritten, `last` = highest n given, `shown` = paths of the marks still in it */
export type Draft = { text: string; last: number; images: Record<string, string>; shown: string[] }
/** `by` = by the path written in the text; null = no such picture */
export type Pics = { by: Record<string, Pic | null>; draft: Draft }

/** What the keyboard is on in the pane (the key of an element), and the task that is open. `isInline` = in the pane itself, not over the whole window */
export type Nav = { ring: string; open: string; isInline: boolean }

declare module 'claude-code' {
  interface PluginState {
    'task-pool': { view: Shaped<View>; pics: Shaped<Pics>; nav: Shaped<Nav> }
  }
}
