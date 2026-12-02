import type { RadarSlackAction } from "@gravity/protocol/radar/types";
import type { AgentTimelineItem, ToolCallTimelineItem } from "../agent/agent-sdk-types.js";

/** A reply is asked to stay near 100 characters; this only bounds one that ignores that. */
const MAX_ACTION_TEXT_CHARS = 2000;
const MAX_OUTPUT_DEPTH = 6;

type SlackActionKind = "reply" | "reaction";

// The Slack tools come from the provider's connector, so their names differ by
// provider (`mcp__claude_ai_Slack__slack_send_message`, `slack.post_message`,
// `chat_postMessage`). What they share is "slack" in the name and Slack's own
// verbs. A draft or a scheduled message is not a post.
function classifyTool(name: string): SlackActionKind | null {
  const lower = name.toLowerCase();
  if (!lower.includes("slack") || /draft|schedule/.test(lower)) {
    return null;
  }
  if (lower.includes("reaction")) {
    return lower.includes("add") ? "reaction" : null;
  }
  return /(send|post)_?message|reply/.test(lower) ? "reply" : null;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function pickString(record: Record<string, unknown>, keys: readonly string[]): string | null {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === "string" && value.trim().length > 0) {
      return value.trim();
    }
  }
  return null;
}

/**
 * A tool result arrives as a string, as content blocks, or as an object, and
 * the Slack connector puts its JSON inside a text block. Walk all of it.
 */
function findInOutput(value: unknown, keys: readonly string[], depth = 0): string | null {
  if (depth > MAX_OUTPUT_DEPTH) {
    return null;
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) {
      return null;
    }
    try {
      return findInOutput(JSON.parse(trimmed), keys, depth + 1);
    } catch {
      return null;
    }
  }
  const children = Array.isArray(value) ? value : Object.values(asRecord(value) ?? {});
  const record = asRecord(value);
  const own = record ? pickString(record, keys) : null;
  if (own) {
    return own;
  }
  for (const child of children) {
    const found = findInOutput(child, keys, depth + 1);
    if (found) {
      return found;
    }
  }
  return null;
}

function toAction(item: ToolCallTimelineItem): RadarSlackAction | null {
  const kind = classifyTool(item.name);
  // A canceled call never reached Slack.
  if (!kind || item.status === "canceled" || item.detail.type !== "unknown") {
    return null;
  }
  const input = asRecord(item.detail.input);
  if (!input) {
    return null;
  }
  const channelId = pickString(input, ["channel_id", "channel", "channelId"]);
  const ok = item.status === "completed";
  if (kind === "reaction") {
    const emoji = pickString(input, ["emoji", "name", "reaction"]);
    if (!emoji) {
      return null;
    }
    return {
      id: item.callId,
      kind,
      text: emoji.replaceAll(":", ""),
      channelId,
      threadTs: null,
      ts: pickString(input, ["message_ts", "timestamp", "ts"]),
      permalink: null,
      ok,
    };
  }
  const text = pickString(input, ["message", "text", "content"]);
  if (!text) {
    return null;
  }
  const { output } = item.detail;
  return {
    id: item.callId,
    kind,
    text: text.slice(0, MAX_ACTION_TEXT_CHARS),
    channelId,
    threadTs: pickString(input, ["thread_ts", "threadTs"]),
    ts: ok ? findInOutput(output, ["message_ts", "ts"]) : null,
    permalink: ok ? findInOutput(output, ["message_link", "permalink"]) : null,
    ok,
  };
}

/** The items after the turn's own prompt, or after the last prompt when that one is not found. */
function itemsOfTurn(items: readonly AgentTimelineItem[], prompt: string): AgentTimelineItem[] {
  let lastPrompt = -1;
  let ownPrompt = -1;
  items.forEach((item, index) => {
    if (item.type !== "user_message") {
      return;
    }
    lastPrompt = index;
    if (item.text.includes(prompt)) {
      ownPrompt = index;
    }
  });
  return items.slice((ownPrompt >= 0 ? ownPrompt : lastPrompt) + 1);
}

/**
 * What one turn posted to Slack, oldest first, read from the tool calls after
 * `prompt` in the conversation's timeline. A call that Slack refused is kept
 * with `ok: false`: a reply that did not land is part of the trace.
 */
export function collectSlackActions(
  items: readonly AgentTimelineItem[],
  prompt: string,
): RadarSlackAction[] {
  // A tool call can appear once running and again finished; the last state wins.
  const byCallId = new Map<string, RadarSlackAction>();
  for (const item of itemsOfTurn(items, prompt)) {
    if (item.type !== "tool_call") {
      continue;
    }
    const action = toAction(item);
    if (action) {
      byCallId.set(item.callId, action);
    }
  }
  return [...byCallId.values()];
}
