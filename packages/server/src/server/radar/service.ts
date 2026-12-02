import { randomUUID } from "node:crypto";
import { stat } from "node:fs/promises";
import { join } from "node:path";
import type { Logger } from "pino";
import {
  RADAR_DEFAULT_PROVIDER,
  RADAR_LOOK_BACK_MS,
  RADAR_POLL_INTERVAL_MS,
  RADAR_REVISIT_INTERVAL_MS,
  RADAR_TASK_TURN_LIMIT,
  RADAR_WAITING_WINDOW_MS,
  normalizeRadarChannel,
  type CreateRadarInput,
  type RadarCheck,
  type RadarCheckFollowUp,
  type RadarCheckMessage,
  type RadarSlackAction,
  type RadarStatus,
  type RadarTask,
  type RadarTaskStep,
  type RadarTaskTurn,
  type RadarWaitingMessage,
  type StoredRadar,
  type UpdateRadarInput,
} from "@gravity/protocol/radar/types";
import {
  buildFollowUpPrompt,
  buildMergedPrompt,
  buildTaskPrompt,
  buildTriagePrompt,
  compareSlackTs,
  parseRadarOutcome,
  slackTsFromDate,
  type RadarKnownThread,
  type RadarTriageRevisit,
  type RadarTriageResult,
} from "./prompts.js";
import { RadarCheckStore, RadarStore } from "./store.js";

const RADAR_TICK_INTERVAL_MS = 15_000;
// An alert storm should not turn into thirty agents at once. Messages past
// either cap wait: the cursor stops before them, so the next check reads them
// again once the queue has drained.
const MAX_NEW_TASKS_PER_CHECK = 3;
const MAX_QUEUED_TASKS = 6;
// Tasks of one radar run side by side, each in its own conversation. The
// checkout is shared, so the prompt keeps every code change in a git worktree.
export const RADAR_MAX_RUNNING_TASKS = 10;
const MAX_KNOWN_THREADS = 8;
const MAX_WAITING_MESSAGES = 8;
const KNOWN_THREAD_WINDOW_MS = 48 * 60 * 60 * 1000;

export type RadarPullRequestState = "open" | "merged" | "closed" | "unknown";

export interface RadarTriageInput {
  cwd: string;
  provider: string;
  prompt: string;
}
export type RadarTriage = (input: RadarTriageInput) => Promise<RadarTriageResult>;

export interface RadarTaskAgentIds {
  agentId: string;
  workspaceId: string | null;
}

export interface RadarTaskRunInput {
  radar: StoredRadar;
  task: RadarTask;
  prompt: string;
  /** Called as soon as the conversation exists, so the app can link to a running task. */
  onAgent: (ids: RadarTaskAgentIds) => Promise<void>;
}

export interface RadarTaskRunResult extends RadarTaskAgentIds {
  finalText: string;
  /** What the turn posted to Slack, oldest first. */
  actions: RadarSlackAction[];
}
export type RadarTaskRunner = (input: RadarTaskRunInput) => Promise<RadarTaskRunResult>;

/** A turn that failed after its conversation started: it may have replied before it broke. */
export class RadarTaskRunError extends Error {
  constructor(
    message: string,
    public readonly actions: RadarSlackAction[],
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = "RadarTaskRunError";
  }
}

export interface RadarServiceOptions {
  gravityHome: string;
  logger: Logger;
  /** Reads Slack through a hidden agent run and classifies what is new. */
  triage: RadarTriage;
  /** Runs one task turn in its agent conversation, creating the conversation on the first turn. */
  runTask: RadarTaskRunner;
  getPullRequestState: (input: { url: string; cwd: string }) => Promise<RadarPullRequestState>;
  now?: () => Date;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Threads Radar already replied in, recent enough that a follow-up question is plausible. */
export function selectKnownThreads(radar: StoredRadar, now: Date): RadarKnownThread[] {
  const cutoff = now.getTime() - KNOWN_THREAD_WINDOW_MS;
  return radar.tasks
    .filter(
      (task) =>
        (task.status === "done" || task.status === "pr_open") &&
        task.agentId !== null &&
        new Date(task.updatedAt).getTime() >= cutoff,
    )
    .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))
    .slice(0, MAX_KNOWN_THREADS)
    .map((task) => ({
      threadTs: task.threadTs,
      afterTs: task.threadCursorTs ?? task.messageTs,
      summary: task.summary,
    }));
}

/** The slower pass some checks add: waiting messages and replies in older threads. */
export interface RadarRevisit extends RadarTriageRevisit {
  /** The next revisit reads thread replies newer than this. */
  startedAt: Date;
}

function activeWaiting(radar: StoredRadar, now: Date): RadarWaitingMessage[] {
  const cutoff = now.getTime() - RADAR_WAITING_WINDOW_MS;
  return (radar.waiting ?? []).filter((item) => new Date(item.since).getTime() >= cutoff);
}

/** Null when the last revisit is recent enough that this check only reads what is new. */
export function planRevisit(radar: StoredRadar, now: Date): RadarRevisit | null {
  const last = radar.revisitedAt ? new Date(radar.revisitedAt) : null;
  if (last && now.getTime() - last.getTime() < RADAR_REVISIT_INTERVAL_MS) {
    return null;
  }
  const windowTs = lookBackTs(now);
  // Before the first revisit the cursor is the only mark of what was read.
  const sinceTs = last ? slackTsFromDate(last) : radar.cursorTs;
  return {
    startedAt: now,
    windowTs,
    repliesSinceTs: compareSlackTs(sinceTs, windowTs) > 0 ? sinceTs : windowTs,
    waiting: activeWaiting(radar, now),
  };
}

export interface RadarTriageApplication {
  radar: StoredRadar;
  status: "ok" | "unreachable";
  error: string | null;
  /** What was decided about each message newer than the cursor. */
  messages: RadarCheckMessage[];
  /** Thread replies queued back to their task. */
  followUps: RadarCheckFollowUp[];
}

type TriageMessage = RadarTriageResult["messages"][number];

/**
 * Why a reported message is looked at. A message at or before the cursor
 * counts only when the check asked for it: a waiting message read again, or a
 * reply that appeared in an older thread since the last revisit.
 */
type MessageOrigin = "new" | "revisit" | "reply";

type MessageVerdict =
  | "requeue"
  | "tracked"
  | "handled"
  | "waiting"
  | "not_actionable"
  | "human"
  | "candidate";

function threadOf(message: TriageMessage): string {
  return message.threadTs ?? message.ts;
}

function judgeMessage(
  message: TriageMessage,
  origin: MessageOrigin,
  existing: RadarTask | undefined,
): MessageVerdict {
  // Bots only, except a message that hands Radar a Linear issue.
  const fromWorkSource = message.isBot || message.kind === "linear";
  const isWork = message.kind !== "other" && fromWorkSource;
  if (existing) {
    // A thread whose task stopped short got the work or the detail it lacked.
    const stalled = existing.status === "skipped" || existing.status === "failed";
    const isNews = compareSlackTs(message.ts, existing.threadCursorTs ?? existing.messageTs) > 0;
    const restart = origin === "reply" && stalled && isNews && isWork && message.actionable;
    return restart ? "requeue" : "tracked";
  }
  // Someone already answered it or marked it done in Slack.
  if (message.handled) {
    return "handled";
  }
  if (!message.actionable) {
    return message.waiting && isWork ? "waiting" : "not_actionable";
  }
  if (message.kind === "other") {
    return "not_actionable";
  }
  return fromWorkSource ? "candidate" : "human";
}

/** The same conversation takes the reply when the task has one. */
function requeueTask(task: RadarTask, message: TriageMessage, timestamp: string): RadarTask {
  return {
    ...task,
    status: "queued",
    step: task.agentId ? "follow_up" : "start",
    followUp: task.agentId ? { ts: message.ts, author: message.author, text: message.text } : null,
    threadCursorTs: message.ts,
    error: null,
    updatedAt: timestamp,
  };
}

function summaryOf(message: TriageMessage): string {
  return message.summary.trim() || message.text.trim().slice(0, 100);
}

/** One pass over the messages a triage run reported, in ts order. */
class TriageFold {
  cursorTs: string;
  tasks: RadarTask[];
  waiting: RadarWaitingMessage[];
  /** A reply hit a task cap; it has no cursor to hold it back. */
  repliesDeferred = false;
  readonly decisions: RadarCheckMessage[] = [];
  private added = 0;
  private deferred = false;
  private readonly queued: number;
  private readonly asked: Set<string>;
  private readonly timestamp: string;

  constructor(
    private readonly radar: StoredRadar,
    private readonly revisit: RadarRevisit | null,
    now: Date,
  ) {
    this.cursorTs = radar.cursorTs;
    this.tasks = [...radar.tasks];
    this.waiting = activeWaiting(radar, now);
    this.queued = radar.tasks.filter((task) => task.status === "queued").length;
    this.asked = new Set(revisit?.waiting.map((item) => item.ts));
    this.timestamp = now.toISOString();
  }

  take(message: TriageMessage): void {
    const origin = this.originOf(message);
    if (!origin) {
      return;
    }
    const threadTs = threadOf(message);
    const existing = this.tasks.find(
      (task) => task.messageTs === message.ts || task.threadTs === threadTs,
    );
    const verdict = judgeMessage(message, origin, existing);
    switch (verdict) {
      case "requeue":
      case "tracked":
        this.settleExisting(message, origin, existing, verdict);
        return;
      case "handled":
        this.stopWaiting(threadTs);
        this.record(message, origin, "handled", null);
        return;
      case "waiting":
        this.park(message, origin);
        return;
      case "candidate":
        this.startTask(message, origin);
        return;
      default:
        if (origin === "revisit") {
          this.stopWaiting(threadTs);
        }
        this.record(message, origin, verdict, null);
    }
  }

  private originOf(message: TriageMessage): MessageOrigin | null {
    if (this.asked.has(message.ts) && this.waiting.some((item) => item.ts === message.ts)) {
      return "revisit";
    }
    if (compareSlackTs(message.ts, this.radar.cursorTs) > 0) {
      return "new";
    }
    const isReply = threadOf(message) !== message.ts;
    if (this.revisit && isReply && compareSlackTs(message.ts, this.revisit.repliesSinceTs) > 0) {
      return "reply";
    }
    return null;
  }

  private settleExisting(
    message: TriageMessage,
    origin: MessageOrigin,
    existing: RadarTask | undefined,
    verdict: "requeue" | "tracked",
  ): void {
    if (!existing) {
      return;
    }
    if (verdict === "requeue") {
      this.tasks = this.tasks.map((task) =>
        task.id === existing.id ? requeueTask(task, message, this.timestamp) : task,
      );
    }
    this.stopWaiting(threadOf(message));
    this.record(message, origin, verdict === "requeue" ? "task" : "tracked", existing.id);
  }

  /** Real work that is missing detail. The cursor moves past it, so this list is what gets it read again. */
  private park(message: TriageMessage, origin: MessageOrigin): void {
    const threadTs = threadOf(message);
    const since = this.waiting.find((item) => item.threadTs === threadTs)?.since ?? this.timestamp;
    this.stopWaiting(threadTs);
    this.waiting.push({
      ts: message.ts,
      threadTs,
      summary: summaryOf(message),
      reason: message.reason.trim() || null,
      permalink: message.permalink,
      since,
    });
    // Still waiting on a later read is not news for the check history.
    if (origin !== "revisit") {
      this.record(message, origin, "waiting", null);
    }
  }

  private startTask(message: TriageMessage, origin: MessageOrigin): void {
    if (this.added >= MAX_NEW_TASKS_PER_CHECK || this.queued + this.added >= MAX_QUEUED_TASKS) {
      // A waiting message stays on its list and is asked about again.
      if (origin !== "revisit") {
        this.repliesDeferred ||= origin === "reply";
        this.record(message, origin, "over_limit", null);
      }
      return;
    }
    this.added += 1;
    const id = randomUUID();
    const threadTs = threadOf(message);
    this.stopWaiting(threadTs);
    this.record(message, origin, "task", id);
    this.tasks.push({
      id,
      kind: message.kind,
      summary: summaryOf(message),
      author: message.author,
      messageTs: message.ts,
      threadTs,
      text: message.text,
      permalink: message.permalink,
      status: "queued",
      step: "start",
      followUp: null,
      threadCursorTs: null,
      ...(this.radar.isolation ? { isolation: this.radar.isolation } : {}),
      agentId: null,
      workspaceId: null,
      prUrl: null,
      mergedAt: null,
      error: null,
      createdAt: this.timestamp,
      updatedAt: this.timestamp,
    });
  }

  private stopWaiting(threadTs: string): void {
    this.waiting = this.waiting.filter((item) => item.threadTs !== threadTs);
  }

  private record(
    message: TriageMessage,
    origin: MessageOrigin,
    decision: string,
    taskId: string | null,
  ): void {
    if (origin === "new") {
      // A deferred message, and everything after it, stays ahead of the cursor.
      this.deferred ||= decision === "over_limit";
      if (!this.deferred && compareSlackTs(message.ts, this.cursorTs) > 0) {
        this.cursorTs = message.ts;
      }
    }
    this.decisions.push({
      ts: message.ts,
      author: message.author,
      isBot: message.isBot,
      kind: message.kind,
      summary: summaryOf(message),
      permalink: message.permalink,
      decision,
      reason: message.reason.trim() || null,
      taskId,
    });
  }
}

/**
 * Folds one triage result into a radar: new tasks, follow-ups for known
 * threads, the waiting list, and the cursor. Pure so the rules are testable
 * without Slack. `revisit` is what the check asked triage to read again; null
 * when it only asked for what is new.
 */
export function applyTriageResult(
  radar: StoredRadar,
  result: RadarTriageResult,
  now: Date,
  revisit: RadarRevisit | null = null,
): RadarTriageApplication {
  const timestamp = now.toISOString();
  const checked = {
    ...radar,
    lastPollAt: timestamp,
    nextPollAt:
      radar.status === "active"
        ? new Date(now.getTime() + RADAR_POLL_INTERVAL_MS).toISOString()
        : null,
    updatedAt: timestamp,
  };
  if (!result.reachable) {
    // Leave the cursor alone: once Slack is reachable again the missed
    // messages are still new.
    const error = result.error?.trim() || "Slack is not reachable from this provider";
    return {
      radar: { ...checked, lastPollError: error },
      status: "unreachable",
      error,
      messages: [],
      followUps: [],
    };
  }

  const fold = new TriageFold(radar, revisit, now);
  const messages = [...result.messages].sort((left, right) => compareSlackTs(left.ts, right.ts));
  for (const message of messages) {
    fold.take(message);
  }
  let tasks = fold.tasks;

  const followUps: RadarCheckFollowUp[] = [];
  for (const followUp of result.followUps) {
    tasks = tasks.map((task) => {
      if (task.threadTs !== followUp.threadTs) {
        return task;
      }
      // A busy task keeps its thread cursor, so the reply is reported again on
      // the next check instead of being lost.
      if (task.status !== "done" && task.status !== "pr_open") {
        return task;
      }
      if (compareSlackTs(followUp.ts, task.threadCursorTs ?? task.messageTs) <= 0) {
        return task;
      }
      const reply = { ts: followUp.ts, author: followUp.author, text: followUp.text };
      followUps.push({
        ...reply,
        threadTs: task.threadTs,
        taskId: task.id,
        summary: task.summary,
        permalink: task.permalink,
      });
      return {
        ...task,
        status: "queued" as const,
        step: "follow_up" as const,
        followUp: reply,
        threadCursorTs: followUp.ts,
        updatedAt: timestamp,
      };
    });
  }

  return {
    radar: {
      ...checked,
      channelId: result.channelId ?? radar.channelId,
      cursorTs: fold.cursorTs,
      lastPollError: null,
      tasks,
      waiting: fold.waiting.slice(-MAX_WAITING_MESSAGES),
      revisitedAt:
        revisit && !fold.repliesDeferred ? revisit.startedAt.toISOString() : radar.revisitedAt,
    },
    status: "ok",
    error: null,
    messages: fold.decisions,
    followUps,
  };
}

const MAX_TURN_FOLLOW_UP_CHARS = 1500;

interface RadarTurnEnd {
  startedAt: string;
  endedAt: string;
  outcome: "pr" | "done" | "skipped" | "failed";
  note: string | null;
  actions: RadarSlackAction[];
}

/** The task's turns with the one that just ended, read off the step it was claimed with. */
function withTurn(task: RadarTask, end: RadarTurnEnd): RadarTaskTurn[] {
  const turn: RadarTaskTurn = {
    id: randomUUID(),
    step: task.step ?? "start",
    followUp: task.followUp
      ? { ...task.followUp, text: task.followUp.text.slice(0, MAX_TURN_FOLLOW_UP_CHARS) }
      : null,
    ...end,
  };
  return [...(task.turns ?? []), turn].slice(-RADAR_TASK_TURN_LIMIT);
}

function failTask(
  task: RadarTask,
  end: Omit<RadarTurnEnd, "outcome" | "note">,
  error: string,
): RadarTask {
  return {
    ...task,
    status: "failed",
    step: null,
    followUp: null,
    error,
    turns: withTurn(task, { ...end, outcome: "failed", note: error }),
    updatedAt: end.endedAt,
  };
}

function finishTask(
  task: RadarTask,
  result: RadarTaskRunResult,
  startedAt: string,
  now: Date,
): RadarTask {
  const step = task.step ?? "start";
  const endedAt = now.toISOString();
  // The ✅ turn reports nothing: its prompt asks for one reaction and "done".
  const outcome =
    step === "merged" ? ({ type: "done" } as const) : parseRadarOutcome(result.finalText);
  const base: RadarTask = {
    ...task,
    agentId: result.agentId,
    workspaceId: result.workspaceId,
    step: null,
    followUp: null,
    error: null,
    turns: withTurn(task, {
      startedAt,
      endedAt,
      outcome: outcome.type === "none" ? "done" : outcome.type,
      note: outcome.type === "skipped" ? outcome.reason : null,
      actions: result.actions,
    }),
    updatedAt: endedAt,
  };
  if (step === "merged") {
    return { ...base, status: "done" };
  }
  if (outcome.type === "pr") {
    return { ...base, status: "pr_open", prUrl: outcome.url, mergedAt: null };
  }
  if (step === "follow_up") {
    // Answering a question does not change where the pull request stands.
    return { ...base, status: task.prUrl && !task.mergedAt ? "pr_open" : "done" };
  }
  if (outcome.type === "skipped") {
    return { ...base, status: "skipped", error: outcome.reason };
  }
  return { ...base, status: "done" };
}

function buildStepPrompt(radar: StoredRadar, task: RadarTask): string {
  if (task.step === "merged") {
    return buildMergedPrompt(radar, task);
  }
  if (task.step === "follow_up" && task.followUp) {
    return buildFollowUpPrompt(radar, task, task.followUp);
  }
  return buildTaskPrompt(radar, task);
}

export class RadarService {
  private readonly store: RadarStore;
  private readonly checkStore: RadarCheckStore;
  private readonly logger: Logger;
  private readonly triage: RadarTriage;
  private readonly runTask: RadarTaskRunner;
  private readonly getPullRequestState: RadarServiceOptions["getPullRequestState"];
  private readonly now: () => Date;
  private readonly checking = new Set<string>();
  private readonly recheck = new Set<string>();
  private readonly inFlight = new Set<Promise<void>>();
  private tickTimer: ReturnType<typeof setInterval> | null = null;

  constructor(options: RadarServiceOptions) {
    this.store = new RadarStore(join(options.gravityHome, "radar"));
    this.checkStore = new RadarCheckStore(join(options.gravityHome, "radar", "checks"));
    this.logger = options.logger.child({ module: "radar-service" });
    this.triage = options.triage;
    this.runTask = options.runTask;
    this.getPullRequestState = options.getPullRequestState;
    this.now = options.now ?? (() => new Date());
  }

  async start(): Promise<void> {
    await this.recoverInterruptedTasks();
    if (this.tickTimer) {
      return;
    }
    const timer = setInterval(() => {
      void this.tick().catch((error) => {
        this.logger.error({ err: error }, "Failed to process radar tick");
      });
    }, RADAR_TICK_INTERVAL_MS);
    (timer as unknown as { unref?: () => void }).unref?.();
    this.tickTimer = timer;
  }

  async stop(): Promise<void> {
    if (this.tickTimer) {
      clearInterval(this.tickTimer);
      this.tickTimer = null;
    }
  }

  /** Resolves once every check and task started so far has settled. */
  async idle(): Promise<void> {
    while (this.inFlight.size > 0) {
      await Promise.allSettled(this.inFlight);
    }
  }

  async list(): Promise<StoredRadar[]> {
    return this.store.list();
  }

  async create(input: CreateRadarInput): Promise<StoredRadar> {
    const channel = normalizeRadarChannel(input.channel);
    if (!channel) {
      throw new Error("Slack channel is required");
    }
    const cwd = input.cwd.trim();
    await assertDirectory(cwd);
    const now = this.now();
    const timestamp = now.toISOString();
    const model = input.model?.trim();
    const instructions = input.instructions?.trim();
    return this.store.create({
      channel,
      channelId: null,
      cwd,
      provider: input.provider?.trim() || RADAR_DEFAULT_PROVIDER,
      ...(model ? { model } : {}),
      ...(input.isolation ? { isolation: input.isolation } : {}),
      ...(instructions ? { instructions } : {}),
      status: "active",
      createdAt: timestamp,
      updatedAt: timestamp,
      // A new radar starts with the last day of the channel. What is already
      // answered or marked done there is left alone by triage.
      cursorTs: lookBackTs(now),
      // The first check runs right away so a wrong channel or a missing Slack
      // connector shows up during setup instead of five minutes later.
      nextPollAt: timestamp,
      lastPollAt: null,
      lastPollError: null,
      tasks: [],
    });
  }

  async update(input: UpdateRadarInput): Promise<StoredRadar> {
    const cwd = input.cwd?.trim();
    if (cwd !== undefined) {
      await assertDirectory(cwd);
    }
    const updated = await this.store.update(input.id, (radar) => {
      const now = this.now();
      let next: StoredRadar = { ...radar, updatedAt: now.toISOString() };
      if (input.channel !== undefined) {
        const channel = normalizeRadarChannel(input.channel);
        if (!channel) {
          throw new Error("Slack channel is required");
        }
        if (channel !== radar.channel) {
          next = {
            ...next,
            channel,
            channelId: null,
            cursorTs: lookBackTs(now),
            waiting: [],
            revisitedAt: null,
            lastPollError: null,
            nextPollAt: radar.status === "active" ? now.toISOString() : null,
          };
        }
      }
      if (cwd !== undefined) {
        next = { ...next, cwd };
      }
      if (input.model !== undefined) {
        const model = input.model?.trim();
        const { model: _previous, ...rest } = next;
        next = model ? { ...rest, model } : rest;
      }
      if (input.isolation !== undefined) {
        next = { ...next, isolation: input.isolation };
      }
      if (input.instructions !== undefined) {
        const instructions = input.instructions?.trim();
        const { instructions: _previous, ...rest } = next;
        next = instructions ? { ...rest, instructions } : rest;
      }
      return next;
    });
    return requireRadar(updated, input.id);
  }

  async setStatus(id: string, status: RadarStatus): Promise<StoredRadar> {
    const updated = await this.store.update(id, (radar) => {
      if (radar.status === status) {
        return radar;
      }
      const now = this.now();
      if (status === "paused") {
        return { ...radar, status, nextPollAt: null, updatedAt: now.toISOString() };
      }
      return {
        ...radar,
        status,
        // Resume where it left off, but never further back than a day.
        cursorTs:
          compareSlackTs(radar.cursorTs, lookBackTs(now)) > 0 ? radar.cursorTs : lookBackTs(now),
        nextPollAt: now.toISOString(),
        updatedAt: now.toISOString(),
      };
    });
    return requireRadar(updated, id);
  }

  async delete(id: string): Promise<void> {
    await this.store.delete(id);
    await this.checkStore.delete(id);
  }

  /** A radar's check history, newest first. */
  async listChecks(id: string, limit?: number): Promise<RadarCheck[]> {
    requireRadar(await this.store.get(id), id);
    const checks = (await this.checkStore.list(id)).toReversed();
    return limit === undefined ? checks : checks.slice(0, limit);
  }

  /**
   * Queues a check and returns without waiting for it. `lookBackMs` first
   * rewinds the cursor, so messages from before the radar existed are read.
   */
  async checkNow(id: string, options?: { lookBackMs?: number }): Promise<StoredRadar> {
    const now = this.now();
    const lookBackMs = options?.lookBackMs;
    const updated = await this.store.update(id, (radar) => {
      if (radar.status !== "active") {
        throw new Error("Resume this radar before checking it");
      }
      // A check the user asked for also reads waiting messages and older threads.
      const thorough = { ...radar, revisitedAt: null, updatedAt: now.toISOString() };
      if (!lookBackMs) {
        return thorough;
      }
      const rewound = slackTsFromDate(new Date(now.getTime() - lookBackMs));
      if (compareSlackTs(rewound, radar.cursorTs) >= 0) {
        return thorough;
      }
      return { ...thorough, cursorTs: rewound };
    });
    const radar = requireRadar(updated, id);
    if (this.checking.has(id)) {
      // The check in flight read a different window; run again when it ends.
      this.recheck.add(id);
    } else {
      this.track(this.check(id));
    }
    return radar;
  }

  async tick(): Promise<void> {
    const now = this.now();
    const radars = await this.store.list();
    for (const radar of radars) {
      if (radar.status !== "active") {
        continue;
      }
      if (radar.nextPollAt && new Date(radar.nextPollAt).getTime() <= now.getTime()) {
        this.track(this.check(radar.id));
      }
      const queued = radar.tasks.filter((task) => task.status === "queued").length;
      const running = radar.tasks.filter((task) => task.status === "running").length;
      const starts = Math.min(queued, RADAR_MAX_RUNNING_TASKS - running);
      for (let index = 0; index < starts; index += 1) {
        this.track(this.runNextTask(radar.id));
      }
    }
  }

  /** One check: settle merged pull requests, then triage what is new in Slack. */
  async check(id: string): Promise<void> {
    if (this.checking.has(id)) {
      return;
    }
    this.checking.add(id);
    const startedAt = this.now().toISOString();
    let sinceTs = "";
    let merged = 0;
    try {
      const radar = await this.store.get(id);
      if (!radar || radar.status !== "active") {
        return;
      }
      sinceTs = radar.cursorTs;
      merged = await this.settlePullRequests(radar);
      const current = await this.store.get(id);
      if (!current || current.status !== "active") {
        return;
      }
      sinceTs = current.cursorTs;
      const revisit = planRevisit(current, this.now());
      const result = await this.triage({
        cwd: current.cwd,
        provider: current.provider,
        prompt: buildTriagePrompt(current, selectKnownThreads(current, this.now()), revisit),
      });
      const outcome: { applied: RadarTriageApplication | null } = { applied: null };
      await this.store.update(id, (latest) => {
        // The channel or the cursor changed mid-check (an edit, a resume, a
        // look-back): this result describes a window that no longer applies.
        if (latest.channel !== current.channel || latest.cursorTs !== current.cursorTs) {
          return latest;
        }
        outcome.applied = applyTriageResult(latest, result, this.now(), revisit);
        return outcome.applied.radar;
      });
      if (outcome.applied) {
        await this.recordCheck(id, {
          startedAt,
          status: outcome.applied.status,
          error: outcome.applied.error,
          sinceTs,
          messages: outcome.applied.messages,
          followUps: outcome.applied.followUps.length,
          followUpMessages: outcome.applied.followUps,
          merged,
        });
      }
    } catch (error) {
      this.logger.warn({ err: error, radarId: id }, "Radar check failed");
      const message = errorMessage(error);
      await this.recordCheckFailure(id, message);
      await this.recordCheck(id, {
        startedAt,
        status: "failed",
        error: message,
        sinceTs,
        messages: [],
        followUps: 0,
        merged,
      });
    } finally {
      this.checking.delete(id);
      if (this.recheck.delete(id)) {
        this.track(this.check(id));
      }
    }
  }

  /**
   * Runs the oldest queued task of a radar and resolves when that task ends.
   * Does nothing when the radar already has `RADAR_MAX_RUNNING_TASKS` running.
   */
  async runNextTask(id: string): Promise<void> {
    try {
      const claimed = await this.claimNextTask(id);
      if (!claimed) {
        return;
      }
      const { radar, task } = claimed;
      const startedAt = this.now().toISOString();
      try {
        const result = await this.runTask({
          radar,
          task,
          prompt: buildStepPrompt(radar, task),
          onAgent: async (ids) => {
            await this.patchTask(id, task.id, (current) => ({ ...current, ...ids }));
          },
        });
        await this.patchTask(id, task.id, (current) =>
          finishTask(current, result, startedAt, this.now()),
        );
      } catch (error) {
        this.logger.warn({ err: error, radarId: id, taskId: task.id }, "Radar task failed");
        const actions = error instanceof RadarTaskRunError ? error.actions : [];
        await this.patchTask(id, task.id, (current) =>
          failTask(
            current,
            { startedAt, endedAt: this.now().toISOString(), actions },
            errorMessage(error),
          ),
        );
      }
    } catch (error) {
      this.logger.error({ err: error, radarId: id }, "Failed to run radar task");
    }
  }

  private track(work: Promise<void>): void {
    this.inFlight.add(work);
    void work.finally(() => {
      this.inFlight.delete(work);
    });
  }

  private async claimNextTask(id: string): Promise<{ radar: StoredRadar; task: RadarTask } | null> {
    let claimedId: string | null = null;
    const updated = await this.store.update(id, (radar) => {
      if (radar.status !== "active") {
        return radar;
      }
      // Store updates for one radar are serialized, so the stored statuses are
      // the count: two callers cannot both take the last free slot.
      const running = radar.tasks.filter((task) => task.status === "running").length;
      const next = radar.tasks.find((task) => task.status === "queued");
      if (!next || running >= RADAR_MAX_RUNNING_TASKS) {
        return radar;
      }
      claimedId = next.id;
      const timestamp = this.now().toISOString();
      return {
        ...radar,
        tasks: radar.tasks.map((task) =>
          task.id === next.id
            ? { ...task, status: "running" as const, updatedAt: timestamp }
            : task,
        ),
      };
    });
    const task = updated?.tasks.find((candidate) => candidate.id === claimedId);
    return updated && task ? { radar: updated, task } : null;
  }

  private async patchTask(
    id: string,
    taskId: string,
    patch: (task: RadarTask) => RadarTask,
  ): Promise<void> {
    await this.store.update(id, (radar) => ({
      ...radar,
      tasks: radar.tasks.map((task) => (task.id === taskId ? patch(task) : task)),
    }));
  }

  /** Returns how many pull requests were found merged. */
  private async settlePullRequests(radar: StoredRadar): Promise<number> {
    let merged = 0;
    const open = radar.tasks.filter((task) => task.status === "pr_open" && task.prUrl);
    for (const task of open) {
      const url = task.prUrl;
      if (!url) {
        continue;
      }
      let state: RadarPullRequestState = "unknown";
      try {
        state = await this.getPullRequestState({ url, cwd: radar.cwd });
      } catch (error) {
        this.logger.debug(
          { err: error, radarId: radar.id, url },
          "Radar pull request check failed",
        );
      }
      if (state !== "merged" && state !== "closed") {
        continue;
      }
      const timestamp = this.now().toISOString();
      await this.patchTask(radar.id, task.id, (current) => {
        if (current.status !== "pr_open") {
          return current;
        }
        if (state === "closed") {
          // Closed without merging: the work is over, and nothing earned a ✅.
          return { ...current, status: "done", updatedAt: timestamp };
        }
        merged += 1;
        const step: RadarTaskStep = "merged";
        return { ...current, status: "queued", step, mergedAt: timestamp, updatedAt: timestamp };
      });
    }
    return merged;
  }

  // History is for the user to read; failing to write it must not fail the check.
  private async recordCheck(id: string, check: Omit<RadarCheck, "id" | "endedAt">): Promise<void> {
    try {
      if (!(await this.store.get(id))) {
        return;
      }
      await this.checkStore.append(id, {
        ...check,
        id: randomUUID(),
        endedAt: this.now().toISOString(),
      });
    } catch (error) {
      this.logger.warn({ err: error, radarId: id }, "Failed to record radar check");
    }
  }

  private async recordCheckFailure(id: string, message: string): Promise<void> {
    await this.store
      .update(id, (radar) => {
        const now = this.now();
        return {
          ...radar,
          lastPollAt: now.toISOString(),
          lastPollError: message,
          nextPollAt:
            radar.status === "active"
              ? new Date(now.getTime() + RADAR_POLL_INTERVAL_MS).toISOString()
              : null,
          updatedAt: now.toISOString(),
        };
      })
      .catch((error) => {
        this.logger.error({ err: error, radarId: id }, "Failed to record radar check failure");
      });
  }

  // A task that was running when the daemon stopped may already have replied
  // in Slack. Re-running it risks a second reply, so it fails instead.
  private async recoverInterruptedTasks(): Promise<void> {
    const radars = await this.store.list();
    const timestamp = this.now().toISOString();
    await Promise.all(
      radars
        .filter((radar) => radar.tasks.some((task) => task.status === "running"))
        .map((radar) =>
          this.store.update(radar.id, (current) => ({
            ...current,
            tasks: current.tasks.map((task) =>
              task.status === "running"
                ? failTask(
                    task,
                    // Claiming a task stamps `updatedAt`, so that is when the
                    // turn started. What it posted before the stop is unknown.
                    { startedAt: task.updatedAt, endedAt: timestamp, actions: [] },
                    "Daemon restarted before the task finished",
                  )
                : task,
            ),
          })),
        ),
    );
  }
}

function lookBackTs(now: Date): string {
  return slackTsFromDate(new Date(now.getTime() - RADAR_LOOK_BACK_MS));
}

function requireRadar(radar: StoredRadar | null, id: string): StoredRadar {
  if (!radar) {
    throw new Error(`Radar not found: ${id}`);
  }
  return radar;
}

async function assertDirectory(cwd: string): Promise<void> {
  if (!cwd) {
    throw new Error("Project directory is required");
  }
  let stats: Awaited<ReturnType<typeof stat>>;
  try {
    stats = await stat(cwd);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      throw new Error(`Project directory ${cwd} does not exist`, { cause: error });
    }
    throw error;
  }
  if (!stats.isDirectory()) {
    throw new Error(`Project directory ${cwd} is not a directory`);
  }
}
