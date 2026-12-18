# Scheduled tasks (定时调度)

A local fork addition: upstream lists schedulers as out of scope (CONTRIBUTING.md), so the feature stays in its own files and touches shared ones only at three points (the extension list in `lib/rpc-manager.ts`, `instrumentation-node.ts`, the sidebar footer and main-column overlay in `components/AppShell.tsx`).

## Pieces

- `lib/scheduler-shared.ts`: the task and run types and `normalizeScheduleFields()`, the one validation the routes and the agent's tools share. Client-safe.
- `lib/scheduler-rules.ts`: `computeNextRunAt()`. Clock rules (daily, weekdays, weekly, monthly) are read in the task's IANA timezone through `Intl`, so 09:00 stays 09:00 across DST; `interval` counts from `anchorAt`; a monthly day a month lacks runs on its last day.
- `lib/scheduler-store.ts`: `~/.pi/agent/pi-web-schedules.json`, each task with its latest 30 runs. Locked (proper-lockfile) and written atomically like the workspaces file; a corrupt file is set aside on the next write.
- `lib/scheduler-daemon.ts`: one 10 s interval per process (`globalThis.__piWebScheduler`), started from `instrumentation-node.ts`. `PI_WEB_SCHEDULER=off` keeps a process from running tasks.
- `lib/scheduler-extension.ts`: the agent's `schedule_once`, `list_schedules`, `cancel_schedule` (`model-only`). Not for subagents or Chat only. A side chat declares them, so its request keeps the parent's cached prefix (`lib/rpc-manager-side-codemode.integration.test.mjs`), and its tool policy refuses to run them.
- `app/api/schedules/**`: list, create, read, PATCH (`fields` merged then validated whole, or `status`), DELETE, `POST …/run` (run now).
- `components/SchedulerPage.tsx`, `components/SchedulerTaskForm.tsx`, `components/SchedulerButton.tsx`, `components/scheduler-text.ts` (its own zh/en words, kept out of `lib/i18n/messages` so the five locale files stay upstream's).

## Rules that matter

- **A run is claimed under the file lock.** Several processes can serve one agent dir (a dev server beside the installed one); `claimDue()` advances `nextRunAt` and records a `running` run with its owner (`pid` + a per-process `boot` id) in the same locked write, so no other process sees it due. A `running` run whose owner process is gone is settled as failed (interrupted) at the next tick, which also ends a once task left behind.
- **No history replay.** A recurring run found more than 5 min late (the Mac slept, the server was down) is recorded as skipped and the next one planned from now; a once run more than 15 min late is skipped and the task ends. A due run while the previous one is still active is skipped too.
- **Same session:** the bound session is evicted first if the file moved past its wrapper (`evictStaleRpcSession()`), opened if idle-reaped, and a session already running gets the message as a follow-up (`streamingBehavior: "followUp"`). A deleted bound session fails the run; it never silently starts a new one. A same-session task with no session yet (the user's choice on the page) creates one on its first run and binds it (`updateRun(…, bindSessionId)`).
- **New session:** as `/api/agent/new` does it: `startRpcSession("__new__…")` with the task's model and thinking level, `allowFileRoot()`, the session named `<task> · MM-DD HH:MM`. Completion push comes from the normal `onAgentRunComplete`.
- The message starts with a `[Scheduled task …]` marker (`scheduledPromptText()`), so the model does not read it as the user typing now.
- A run counts until the wrapper is no longer `isRunning()` (polled every 2 s, watched at most 24 h); the last assistant message's `stopReason` (`error`, `aborted`) marks it failed.
- The agent may create once tasks only (at least 30 s ahead, at most 20 pending per session) and cancel only the tasks its own session created; recurring tasks are the user's, on the page.
