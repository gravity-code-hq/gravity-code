import type { RadarSlackAction, RadarTask, RadarTaskTurn } from "@gravity/protocol/radar/types";
import type { StatusBadgeVariant } from "@/components/ui/status-badge";
import type { AggregatedRadar } from "./aggregated";
import { formatRadarChannel } from "./presentation";

/** Turns the Activity view shows. The list is not virtualized, so it is capped. */
export const RADAR_ACTIVITY_PAGE_SIZE = 50;

/** One finished turn of one task, with what the row needs from its task and radar. */
export interface RadarActivityItem {
  /** Unique across hosts and radars; a turn id is only unique within its task. */
  key: string;
  serverId: string;
  channel: string;
  task: Pick<RadarTask, "id" | "summary" | "permalink" | "agentId" | "workspaceId">;
  turn: RadarTaskTurn;
}

export interface RadarActivity {
  items: RadarActivityItem[];
  /** Older turns were left out. */
  isLimited: boolean;
}

type ActivityRadar = Pick<AggregatedRadar, "id" | "serverId" | "channel" | "tasks">;

/** Every turn of every task, newest first. Needs no request of its own: turns ride on the radar list. */
export function listRadarActivity(radars: readonly ActivityRadar[]): RadarActivity {
  const items = radars
    .flatMap((radar) =>
      radar.tasks.flatMap((task) =>
        (task.turns ?? []).map((turn) => ({
          key: `${radar.serverId}:${radar.id}:${task.id}:${turn.id}`,
          serverId: radar.serverId,
          channel: formatRadarChannel(radar.channel),
          task,
          turn,
        })),
      ),
    )
    .sort((left, right) => right.turn.endedAt.localeCompare(left.turn.endedAt));
  return {
    items: items.slice(0, RADAR_ACTIVITY_PAGE_SIZE),
    isLimited: items.length > RADAR_ACTIVITY_PAGE_SIZE,
  };
}

// `step` and `outcome` are open strings on the wire so a newer daemon can add values.
const TURN_STEP_LABEL_KEYS: Record<string, string> = {
  start: "radar.activity.step.start",
  follow_up: "radar.activity.step.followUp",
  merged: "radar.activity.step.merged",
};

/** Null for a step this app version does not know; render the raw step then. */
export function radarTurnStepLabelKey(step: string): string | null {
  return TURN_STEP_LABEL_KEYS[step] ?? null;
}

const TURN_OUTCOME_BADGES: Record<string, { labelKey: string; variant: StatusBadgeVariant }> = {
  pr: { labelKey: "radar.task.status.prOpen", variant: "warning" },
  done: { labelKey: "radar.task.status.done", variant: "success" },
  skipped: { labelKey: "radar.task.status.skipped", variant: "muted" },
  failed: { labelKey: "radar.task.status.failed", variant: "error" },
};

export interface RadarTurnOutcomeBadge {
  /** Null for an outcome this app version does not know; render the raw outcome then. */
  labelKey: string | null;
  variant: StatusBadgeVariant;
}

export function radarTurnOutcomeBadge(outcome: string): RadarTurnOutcomeBadge {
  return TURN_OUTCOME_BADGES[outcome] ?? { labelKey: null, variant: "muted" };
}

// The reactions Radar's prompts ask for, plus the ones agents reach for on their own.
const SLACK_EMOJI: Record<string, string> = {
  eyes: "👀",
  white_check_mark: "✅",
  heavy_check_mark: "✔️",
  x: "❌",
  "+1": "👍",
  thumbsup: "👍",
};

/** Slack names an emoji; show the glyph when it is a common one, the `:name:` otherwise. */
export function formatSlackEmoji(name: string): string {
  return SLACK_EMOJI[name] ?? `:${name}:`;
}

/**
 * What one Slack action reads as. `label` is client copy to translate; `raw`
 * is a kind this app version does not know, shown as is.
 */
export type RadarSlackActionLine =
  | { kind: "reply"; labelKey: string; text: string; sent: boolean }
  | { kind: "reaction"; labelKey: string; emoji: string; sent: boolean }
  | { kind: "raw"; label: string; text: string; sent: boolean };

export function describeRadarSlackAction(
  action: Pick<RadarSlackAction, "kind" | "text" | "ok">,
): RadarSlackActionLine {
  if (action.kind === "reply") {
    return {
      kind: "reply",
      labelKey: "radar.activity.action.replied",
      text: action.text,
      sent: action.ok,
    };
  }
  if (action.kind === "reaction") {
    return {
      kind: "reaction",
      labelKey: "radar.activity.action.reacted",
      emoji: formatSlackEmoji(action.text),
      sent: action.ok,
    };
  }
  return { kind: "raw", label: action.kind, text: action.text, sent: action.ok };
}

/** The newest reply a task posted that Slack accepted. Null when it has posted none. */
export function resolveRadarTaskLastReply(task: Pick<RadarTask, "turns">): string | null {
  for (const turn of (task.turns ?? []).toReversed()) {
    const reply = turn.actions.findLast((action) => action.kind === "reply" && action.ok);
    if (reply) {
      return reply.text;
    }
  }
  return null;
}
