import { z } from "zod";
import { AgentProviderSchema } from "../provider-manifest.js";

/** The provider a radar runs on unless told otherwise: its login carries the Slack and Linear connectors. */
export const RADAR_DEFAULT_PROVIDER = "claude";

/** How often a radar reads its Slack channel. Fixed for now; not a per-radar setting. */
export const RADAR_POLL_INTERVAL_MS = 5 * 60 * 1000;

/**
 * What a reply should stay under. A target, not a cut-off: the agent may go
 * over when the point does not fit, and when someone in the thread asks for more.
 */
export const RADAR_REPLY_TARGET_CHARS = 100;

/**
 * Where a task's agent runs. "local" is the workspace already open on the
 * project folder; "worktree" gives every task its own Gravity worktree and
 * workspace. Missing means "local".
 */
export const RadarIsolationSchema = z.enum(["local", "worktree"]);
export type RadarIsolation = z.infer<typeof RadarIsolationSchema>;

export const RadarStatusSchema = z.enum(["active", "paused"]);
export type RadarStatus = z.infer<typeof RadarStatusSchema>;

export const RadarTaskStatusSchema = z.enum([
  "queued",
  "running",
  "pr_open",
  "done",
  "skipped",
  "failed",
]);
export type RadarTaskStatus = z.infer<typeof RadarTaskStatusSchema>;

/** What the next agent turn for a queued task is for. */
export const RadarTaskStepSchema = z.enum(["start", "follow_up", "merged"]);
export type RadarTaskStep = z.infer<typeof RadarTaskStepSchema>;

export const RadarFollowUpSchema = z.object({
  ts: z.string(),
  author: z.string().nullable(),
  text: z.string(),
});
export type RadarFollowUp = z.infer<typeof RadarFollowUpSchema>;

/**
 * One thing a task's agent did in Slack, read from the tool calls of its
 * conversation. It is what was sent, not what the agent says it sent.
 */
export const RadarSlackActionSchema = z.object({
  /** The tool call's id, unique within its turn. */
  id: z.string(),
  // "reply" | "reaction" today. A string so a newer daemon can add kinds.
  kind: z.string(),
  /** The reply as posted, or the reaction's emoji name. */
  text: z.string(),
  channelId: z.string().nullable(),
  /** Thread the reply went into. Null for a reaction, and for a reply posted top-level. */
  threadTs: z.string().nullable(),
  /** Slack ts of the posted reply, or of the message reacted to. */
  ts: z.string().nullable(),
  permalink: z.string().nullable(),
  /** False when Slack refused the call, so nothing was posted. */
  ok: z.boolean(),
});
export type RadarSlackAction = z.infer<typeof RadarSlackActionSchema>;

/** One finished agent turn of a task, kept so the user can see what Radar did in Slack and why. */
export const RadarTaskTurnSchema = z.object({
  id: z.string(),
  // "start" | "follow_up" | "merged". A string so a newer daemon can add steps.
  step: z.string(),
  startedAt: z.string(),
  endedAt: z.string(),
  /** The thread reply a follow_up turn answered. */
  followUp: RadarFollowUpSchema.nullable(),
  // "pr" | "done" | "skipped" | "failed".
  outcome: z.string(),
  /** The skip reason, or the error of a failed turn. */
  note: z.string().nullable(),
  /**
   * Replies and reactions, oldest first. Empty also when they could not be
   * read: a turn cut short by a daemon restart may have replied.
   */
  actions: z.array(RadarSlackActionSchema),
});
export type RadarTaskTurn = z.infer<typeof RadarTaskTurnSchema>;

/** Turns kept per task; older ones are deleted. */
export const RADAR_TASK_TURN_LIMIT = 20;

/** One Slack message a radar decided to act on. One task maps to one agent conversation. */
export const RadarTaskSchema = z.object({
  id: z.string(),
  // "error" | "ticket" | "linear" | "request" today. A string so a newer daemon
  // can add kinds without breaking an older app's parse.
  kind: z.string(),
  summary: z.string(),
  author: z.string().nullable(),
  /** Slack ts of the message that started the task. */
  messageTs: z.string(),
  /** Slack ts of the thread root the agent replies under. */
  threadTs: z.string(),
  /** Message text as the triage read it, kept so the agent starts with it. */
  text: z.string(),
  permalink: z.string().nullable(),
  status: RadarTaskStatusSchema,
  step: RadarTaskStepSchema.nullable(),
  followUp: RadarFollowUpSchema.nullable(),
  /** Newest thread reply already handled; later replies are follow-ups. */
  threadCursorTs: z.string().nullable(),
  /** The radar's isolation when the task was created; later edits to the radar do not move it. */
  isolation: RadarIsolationSchema.optional(),
  agentId: z.guid().nullable(),
  workspaceId: z.string().nullable(),
  prUrl: z.string().nullable(),
  /** Set once the pull request merged and the ✅ step was queued. */
  mergedAt: z.string().nullable().optional(),
  error: z.string().nullable(),
  /** Finished turns, oldest first. Missing on a task that has not finished one since turns were recorded. */
  turns: z.array(RadarTaskTurnSchema).optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type RadarTask = z.infer<typeof RadarTaskSchema>;

/**
 * What a check decided about one new message. `decision` is a string so a
 * newer daemon can add outcomes: "task" (a task was created), "not_actionable"
 * (triage saw nothing to do), "tracked" (its thread already has a task),
 * "handled" (already answered by the acting Slack account or marked done with
 * a reaction), "over_limit" (past a task cap; it waits for the next check),
 * "waiting" (real work that is missing detail; it is read again later).
 * Daemons before v0.8.10 also report "human": posted by a person and not a
 * Linear hand-off.
 */
export const RadarCheckMessageSchema = z.object({
  ts: z.string(),
  author: z.string().nullable(),
  isBot: z.boolean(),
  kind: z.string(),
  summary: z.string(),
  permalink: z.string().nullable(),
  decision: z.string(),
  /** Triage's one-line reason for its actionable call. */
  reason: z.string().nullable(),
  taskId: z.string().nullable(),
});
export type RadarCheckMessage = z.infer<typeof RadarCheckMessageSchema>;

/** A thread reply a check sent back to its task as a follow-up turn. */
export const RadarCheckFollowUpSchema = z.object({
  ts: z.string(),
  threadTs: z.string(),
  author: z.string().nullable(),
  text: z.string(),
  taskId: z.string(),
  /** The task's summary, so the row reads without looking the task up. */
  summary: z.string(),
  /** Link to the task's original message; triage reports none for the reply itself. */
  permalink: z.string().nullable(),
});
export type RadarCheckFollowUp = z.infer<typeof RadarCheckFollowUpSchema>;

/** One pass over the channel. Kept so the user can see why a message was or was not picked up. */
export const RadarCheckSchema = z.object({
  id: z.string(),
  startedAt: z.string(),
  endedAt: z.string(),
  /** "ok" | "unreachable" (Slack could not be read) | "failed" (the check itself broke). */
  status: z.string(),
  error: z.string().nullable(),
  /** Messages newer than this Slack ts were considered. */
  sinceTs: z.string(),
  messages: z.array(RadarCheckMessageSchema),
  /** Thread replies routed back to an existing task. */
  followUps: z.number().int().nonnegative(),
  /** Those replies. Missing on a check recorded before they were kept. */
  followUpMessages: z.array(RadarCheckFollowUpSchema).optional(),
  /** Pull requests found merged, each queuing a ✅ turn. */
  merged: z.number().int().nonnegative(),
});
export type RadarCheck = z.infer<typeof RadarCheckSchema>;

/**
 * Checks kept per radar; older ones are deleted. A check is only the record of
 * one read of the channel. The tasks it started live on the radar and are kept.
 */
export const RADAR_CHECK_HISTORY_LIMIT = 30;

/**
 * How far back a radar reads when it is created, when its channel changes, and
 * when the user asks it to look back.
 */
export const RADAR_LOOK_BACK_MS = 24 * 60 * 60 * 1000;

/**
 * A message set aside because it is real work that cannot start yet: its
 * ticket has no detail, or the detail is somewhere triage cannot read. The
 * cursor has passed it, so this list is the only reason it is read again.
 */
export const RadarWaitingMessageSchema = z.object({
  ts: z.string(),
  /** Thread root. One message waits per thread. */
  threadTs: z.string(),
  summary: z.string(),
  /** What triage said was missing. */
  reason: z.string().nullable(),
  permalink: z.string().nullable(),
  /** When it was first set aside. It stops waiting `RADAR_WAITING_WINDOW_MS` later. */
  since: z.string(),
});
export type RadarWaitingMessage = z.infer<typeof RadarWaitingMessageSchema>;

/** How long a set-aside message keeps being read again. */
export const RADAR_WAITING_WINDOW_MS = 48 * 60 * 60 * 1000;

/**
 * How often a check also reads the waiting messages again and looks for new
 * replies in older threads. Slower than the poll because it reads many threads.
 */
export const RADAR_REVISIT_INTERVAL_MS = 15 * 60 * 1000;

export const StoredRadarSchema = z.object({
  id: z.string(),
  /** Channel as the user named it, without the leading "#". */
  channel: z.string().trim().min(1),
  /** Slack channel id once a check has resolved it. */
  channelId: z.string().nullable(),
  cwd: z.string().trim().min(1),
  provider: AgentProviderSchema,
  model: z.string().trim().min(1).optional(),
  isolation: RadarIsolationSchema.optional(),
  /** Extra guidance from the user, appended to every triage and task prompt. */
  instructions: z.string().optional(),
  status: RadarStatusSchema,
  createdAt: z.string(),
  updatedAt: z.string(),
  /** Slack ts watermark: messages at or before it were already triaged. */
  cursorTs: z.string(),
  nextPollAt: z.string().nullable(),
  lastPollAt: z.string().nullable(),
  lastPollError: z.string().nullable(),
  tasks: z.array(RadarTaskSchema),
  waiting: z.array(RadarWaitingMessageSchema).optional(),
  /** Start of the last check that read waiting messages and older threads again. */
  revisitedAt: z.string().nullable().optional(),
});
export type StoredRadar = z.infer<typeof StoredRadarSchema>;

export interface CreateRadarInput {
  channel: string;
  cwd: string;
  provider?: string;
  model?: string | null;
  isolation?: RadarIsolation;
  instructions?: string | null;
}

export interface UpdateRadarInput {
  id: string;
  channel?: string;
  cwd?: string;
  model?: string | null;
  isolation?: RadarIsolation;
  instructions?: string | null;
}

/** Strip "#", whitespace, and a pasted Slack channel URL down to a name or id. */
export function normalizeRadarChannel(input: string): string {
  const trimmed = input.trim();
  const fromUrl = /\/archives\/([A-Z0-9]+)/i.exec(trimmed);
  if (fromUrl) {
    return fromUrl[1];
  }
  return trimmed.replace(/^#+/, "").trim();
}
