# task-pool: a task queue beside your Claude Code chat

A [Claude Code](https://claude.com/claude-code) mod. Write down tasks at any time, also while Claude is working. When Claude is free it takes the next one by itself, and says under each task what was done and what is left.

![Three tasks in the pool: one in progress, two queued](docs/queue.png)

## Install

At the prompt of a Claude Code terminal session:

```
/plugin install task-pool --marketplace eladcandroid/claude-code-task-pool
```

Answer `y` to add the marketplace, then choose a scope (user scope = every project).

From a shell:

```
claude plugin install task-pool --marketplace eladcandroid/claude-code-task-pool
```

It needs a version of Claude Code that supports mods and one-step install (2.1.275 or later).

## Use

- `/pool` opens the pane. Type a task and press Enter.
- `/pool <task>` adds a task from the prompt box, without opening anything.
- Paste or drop a picture into the pane's text box. It becomes `[Image #1]`, and Claude gets the file.

### With the keyboard

`/pool` or `ctrl+x tab` gives the pane the keyboard. `Esc` gives it back to the chat.

| Key | Does |
| --- | --- |
| `↑` `↓`, `Tab` | move between the text box, the tasks and the buttons |
| `Enter` on a task | opens it |
| `n` | to the text box, for a new task |
| `t` | moves the task to the top of the queue |
| `d` | removes it |
| `z` | brings back what was removed last |
| `r` / `f` | a task that needs you: queue it again / mark it finished |
| `p` | pause or resume |
| `c` | clear the finished ones |

The letters work on a task or a button, not while you type in the text box. They also work when the keyboard is in Hebrew.

### One task

`Enter` or a click on a task opens it over the whole window: all of its text, its pictures, what was done and what is left. The keys are written on its buttons: `j` and `k` go to the next and the previous task, `Esc` or `q` goes back to the list.

The pane has a place beside the chat in a wide terminal (about 144 columns or more).

### What happens to a task

1. **Queued.** `↑` moves it to the top, `✕` removes it.
2. **In progress.** When the session has been idle for a few seconds and your prompt box is empty, the next task is sent to Claude as a prompt. Your usual permissions and rules apply.
3. **Finished.** Claude reports what was done (blue) and, if something is still open, what is left (yellow).

![A finished task with its summary, and the next one in progress](docs/next-task.png)

4. **Needs you.** When Claude needs a decision, the task waits with the question and the pool goes on with the others. Answer in the chat, or press `↻` to queue it again or `✓` to mark it done.

![A task waiting for an answer](docs/needs-you.png)

### When it holds back

- You are typing in the prompt box, or a turn is running.
- You press Esc on a turn, or a turn ends with an error: the pool pauses until you press **Resume**.
- Claude reported that it waits for background work.

## Good to know

- **Tasks run on their own.** While the pool is not paused, a queued task starts without another question from the mod. Press **Pause** if you only want to collect tasks.
- The pool is kept per project, on your computer, and survives a restart. If several sessions are open in one project, one of them takes the tasks; the others show the list and can take over.
- **Clear finished** removes all finished tasks with their summaries. The last 20 are kept until then.
- Small previews of pasted pictures need macOS (they are made with `sips`) and a terminal that can draw pictures, such as Ghostty, kitty or iTerm2. Elsewhere you see `[Image #1]`. Copies of pasted pictures are kept in `~/.claude/state/task-pool` and removed after 60 days.
- The mod makes no network requests of its own.

## Hebrew

Run `/plugin configure task-pool@claude-code-task-pool` and set `language` to `he` for a Hebrew pane, laid out from right to left. Hebrew tasks are drawn in the right order in either language, with the code of [hebrew-rtl](https://github.com/eladcandroid/claude-code-hebrew-rtl).

## Development

```
claude --plugin-dir .      # a session with the mod loaded
claude plugin test .
claude plugin validate .
```

The screenshots are of a real session on a made-up project.

## License

MIT
