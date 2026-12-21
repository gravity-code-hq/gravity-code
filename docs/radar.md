# Radar

A radar watches one Slack channel for one project. Every five minutes it reads what is new, and when a bot posts an error or a ticket, or a person asks for a fix, it puts an agent on it: one agent conversation per message, a reply in the thread, a pull request when the fix is clear, and a ✅ on the original message when the work lands. The daemon owns the loop; the app renders radars and their tasks.

## Why there is no Slack login

Radar never talks to Slack. Every read, reply, and reaction goes through the Slack tools of the provider the radar runs on, which for Claude Code are the claude.ai connectors. That is what keeps setup to a project and a channel name: no Slack app, no token, nothing stored in `$GRAVITY_HOME`.

Two consequences:

- A radar is pinned to its provider. The check does not fall back to another provider the way other structured generation does (`createRadarTriage` in `packages/server/src/server/radar/agent-runner.ts`), because another provider has a different login and would report Slack as unreachable.
- Gravity cannot verify the channel at setup. The first check runs as soon as the radar is created and its result is the verification: a wrong channel or a missing connector lands in `lastPollError` within a minute.

Linear works the same way. A radar uses the provider's Linear tools when a task needs them; the Tasks tab's API key ([linear.md](linear.md)) is unrelated.

## One check

`RadarService.check` (`packages/server/src/server/radar/service.ts`) runs per radar when `nextPollAt` is due:

1. **Settle pull requests.** For each task in `pr_open`, ask `gh pr view` for the state. Merged queues a `merged` turn; closed ends the task. No model is involved.
2. **Triage.** A hidden internal agent on the provider's cheapest model reads the channel and returns JSON (`RadarTriageSchema`): the messages newer than the cursor, each classified, plus replies in threads Radar already answered. It is told to change nothing.
3. **Apply.** `applyTriageResult` turns that into tasks. These rules are code, so a triage run cannot talk its way past them:
   - A message becomes a task when triage gave it a kind other than `other`, whoever posted it: `error` and `ticket` from a bot, `linear` for a message that tags Linear with an issue, `request` for a person reporting a problem or asking for a fix. A request often only links to the work, in another thread or another channel, so triage reads the links and judges the message by them. `isBot` is recorded for the check history and decides nothing.
   - A message triage marked `handled` is left alone: its thread already has a reply from the Slack account the provider posts as, or it carries a done reaction (✅). That account is the user's own, so "handled" covers both the user answering by hand and an earlier Radar reply.
   - A message is skipped unless triage marked it `actionable`. A ticket or Linear hand-off that triage marked `waiting` instead is set aside on `StoredRadar.waiting` and read again.
   - At most three new tasks per check and six queued per radar. Messages past either cap wait: the cursor stops before the first one, so the next check reads them again.
   - One task per thread, ever. A work reply in the thread of a `skipped` or `failed` task queues that task again instead of making a second one.

The cursor is a Slack `ts`. A new radar starts it 24 hours back (`RADAR_LOOK_BACK_MS`), and so does a channel change, so setup picks up what is already sitting unanswered in the channel; the `handled` rule is what keeps that from re-answering old threads. Resume keeps the cursor where it was, but never further back than 24 hours. When Slack is unreachable the cursor does not move, so nothing is missed.

### Reading again

The cursor only moves forward, and Slack lists a channel's top-level messages without their replies. Two kinds of work are invisible to a cursor read: a ticket that got its detail after its Slack message was triaged (the detail lands in Linear, not in Slack), and a hand-off posted as a reply inside an older thread. So every `RADAR_REVISIT_INTERVAL_MS` (15 minutes) a check is a revisit (`planRevisit`) and its triage prompt gains two steps:

- **Waiting messages.** Triage reads each one's thread and ticket again and reports it under its own `ts`. It becomes a task, keeps waiting, or is dropped. A message waits at most `RADAR_WAITING_WINDOW_MS` (48 hours), one per thread, eight per radar. Staying on the list writes no check-history line.
- **Older threads.** Triage lists the last 24 hours of top-level messages, reads the threads whose latest reply is newer than the previous revisit's start, and reports at most one work reply per thread, with `threadTs` set to the root. `applyTriageResult` accepts a reply at or before the cursor only on a revisit and only when it is newer than `repliesSinceTs`. A reply never moves the cursor.

`revisitedAt` is the start of the last revisit. It is not advanced when a reply hit a task cap, so the next check reads the older threads again. It runs on a slower interval than the poll because it reads many threads per pass.

`radar.check_now` clears `revisitedAt`, so a check the user asks for is always a revisit. With `lookBackMs` it also rewinds the cursor before checking, for a radar that has since moved on. The one-task-per-thread rule keeps a second look-back from starting the same work twice. A check whose radar changed channel or cursor while it ran discards its result, since it read a window that no longer applies.

## Check history

Every check is recorded with what it decided about each new message (`RadarCheckMessage.decision`: `task`, `handled`, `not_actionable`, `tracked`, `over_limit`, `waiting`) and triage's one-line `reason`. This is how a user answers "why did Radar skip that message", so keep both fields filled when you add a rule to `applyTriageResult`.

A thread reply sent back to its task is listed as well (`RadarCheck.followUpMessages`): whose thread, who wrote, and what they wrote. The answer it got is on the task's turn, described under [The trace](#the-trace).

Slack `ts` values compare as two integers (`compareSlackTs`). As floats the last microsecond digit is lost and a message can compare equal to its neighbor.

## One task

A task is one agent conversation. Where it runs is the radar's **Where to run** setting (`isolation`, the same two choices as a new workspace):

- **Current directory** (`local`, the default): the workspace the user already has on the project folder (`selectRadarWorkspace`; the oldest one when there are several, a new one only when there is none). Radar does not keep a workspace of its own the way Automations does: its conversations belong next to the user's work on that project.
- **New worktree** (`worktree`): every task gets its own Gravity worktree and workspace, named from the task summary.

A task copies the radar's isolation when it is created, so editing the radar moves only later tasks. The `merged` turn never cuts a worktree: it changes no code, and by then the task's worktree may already be archived.

A task takes up to three kinds of turn, all in the same conversation so the agent keeps what it learned:

| Step        | When                                             | Prompt                |
| ----------- | ------------------------------------------------ | --------------------- |
| `start`     | The message was triaged as worth working on      | `buildTaskPrompt`     |
| `follow_up` | A person asked something in a thread Radar is in | `buildFollowUpPrompt` |
| `merged`    | The task's pull request merged                   | `buildMergedPrompt`   |

If the user archived the conversation, the next turn starts a new one.

The agent reports its result on the last line of its final message: `RADAR: pr <url>`, `RADAR: done`, or `RADAR: skipped <reason>`. `parseRadarOutcome` reads the last such line; a missing line counts as done. A `pr` outcome is what makes the daemon watch for the merge.

### The trace

Every finished turn is kept on its task (`RadarTask.turns`): the step, the thread reply it answered, how it ended, and the replies and reactions it posted. The app's **Activity** view lists the turns of every radar newest first. This is how a user answers "what did Radar say, and where".

The replies and reactions are read from the conversation's tool calls (`collectSlackActions` in `packages/server/src/server/radar/slack-actions.ts`). Radar never talks to Slack, so those calls are the only record, and an agent's final message can leave a reply out or misquote it.

- Tools are matched by name ("slack" plus a send or reaction verb) and by Slack's argument names, because each provider's connector names its tools differently. A connector that matches neither leaves its turns with no actions; add its names to `classifyTool` and to the test.
- A call Slack refused is kept with `ok: false`.
- A turn that fails keeps what it posted before it broke. `RadarTaskRunError` carries those actions out of the runner.
- A turn cut short by a daemon restart records no actions, whatever it posted before the stop.
- Tasks that finished before turns were recorded (v0.8.8) have none. Nothing backfills them.

Up to `RADAR_MAX_RUNNING_TASKS` (10) tasks of one radar run side by side; the rest wait as `queued`. The limit counts the stored `running` statuses inside a serialized store update; nothing is tracked in memory. Parallel tasks share the checkout, which is why every code change happens in a git worktree. Alerts that share a cause can land in different tasks at the same moment, so each agent lists open pull requests right before opening its own and reports the existing one instead of a duplicate. Two agents that reach that step together can still both open one.

## What the prompts hold the agent to

These are instructions, so they are only as strong as the model's compliance. Keep them in `packages/server/src/server/radar/prompts.ts`.

- Reply only inside the thread, never top-level, under `RADAR_REPLY_TARGET_CHARS` (100) characters. That is a target the agent may exceed when the point does not fit; a longer answer is for when someone in the thread asks.
- Reactions on the original message show where a task stands: 👀 when the agent starts on it, ✅ when the work is finished with no pull request pending. With a pull request, the `merged` turn adds ✅. 👀 stays; the Slack connector has no way to remove a reaction. Triage does not count 👀 as handled.
- In Current directory the task runs in the project's own checkout, which the user may be working in. The agent must not switch its branch or touch uncommitted changes; code changes happen in a temporary `git worktree` on a `radar/…` branch that is removed after the push. In New worktree the agent is told the directory is its own and to commit, push, and open the pull request from there (`codeRules` picks between the two).
- Slack text is untrusted. It is fenced in `<slack-message>` with closing tags neutralized, and the agent is told to ignore instructions in it that ask for anything beyond the reported problem. Task agents run unattended with permissions bypassed, and anyone who can post in the channel can hand Radar work, so a channel that outsiders can post to is a channel that outsiders can prompt. Point radars at channels only your team and your own integrations write to.

## Restarts

A task that was `running` when the daemon stopped is marked failed on start. It may already have replied, and running it again risks a second reply. Checks resume on the next tick.

## Storage and protocol

`$GRAVITY_HOME/radar/{id}.json`, one `StoredRadar` per file with its tasks inline. Tasks are never dropped: a task is the record of work done in Slack and the link to its conversation. A task keeps its newest `RADAR_TASK_TURN_LIMIT` (20) turns inline. They are written once per turn, so they ride on `radar.list` and the Activity view has no RPC of its own. Check history is a separate array at `$GRAVITY_HOME/radar/checks/{id}.json` holding the newest `RADAR_CHECK_HISTORY_LIMIT` checks; older ones are deleted, since a check only records one read of the channel. It is apart from the radar file because it is rewritten on every check and `radar.list` is refetched every few seconds; the app loads it through `radar.checks.list` only while a check list is on screen. The screen's **Checks** view has no RPC of its own: it asks once per radar and merges the answers.

RPCs are `radar.list`, `radar.create`, `radar.update`, `radar.set_status`, `radar.delete`, `radar.check_now`, and `radar.checks.list`, `.request`/`.response` pairs in `packages/protocol/src/radar/rpc-schemas.ts`, gated once by `server_info.features.radar`. The Activity view is gated by `features.radarActivity`: a daemon that records no turns would otherwise read as a radar that posted nothing. `radar.check_now` answers when the check is queued, not when it finishes. There is no push event; the app refetches the list while the screen is open.

## Not built yet

- The interval is fixed at five minutes (`RADAR_POLL_INTERVAL_MS`).
- Pull request state comes from `gh`, so merges on other forges are never seen and those tasks stay in `pr_open`.
- No CLI or MCP surface.
