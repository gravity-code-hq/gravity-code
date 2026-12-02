import { describe, expect, test } from "vitest";
import type { AgentTimelineItem } from "../agent/agent-sdk-types.js";
import { collectSlackActions } from "./slack-actions.js";

const PROMPT = "You are Radar, handling one Slack message";
const CHANNEL = "C0ALERTS";
const THREAD = "1796149088.872109";
const REPLY_TS = "1796149899.458639";
const REPLY_LINK = `https://acme.slack.com/archives/${CHANNEL}/p1796149899458639?thread_ts=${THREAD}&cid=${CHANNEL}`;

function prompt(text: string = PROMPT): AgentTimelineItem {
  return { type: "user_message", text };
}

function toolCall(input: {
  callId: string;
  name: string;
  args: unknown;
  output?: unknown;
  status?: "running" | "completed" | "failed" | "canceled";
}): AgentTimelineItem {
  const detail = { type: "unknown" as const, input: input.args, output: input.output ?? null };
  const base = { type: "tool_call" as const, callId: input.callId, name: input.name, detail };
  const status = input.status ?? "completed";
  if (status === "failed") {
    return { ...base, status, error: { message: "channel_not_found" } };
  }
  return { ...base, status, error: null };
}

// The claude.ai Slack connector answers with its JSON inside a text block.
function connectorResult(payload: unknown): unknown {
  return [{ type: "text", text: JSON.stringify(payload) }];
}

function sendMessage(callId: string, message: string): AgentTimelineItem {
  return toolCall({
    callId,
    name: "mcp__claude_ai_Slack__slack_send_message",
    args: { channel_id: CHANNEL, thread_ts: THREAD, message },
    output: connectorResult({
      message_link: REPLY_LINK,
      message_context: { message_ts: REPLY_TS, channel_id: CHANNEL },
    }),
  });
}

describe("collectSlackActions", () => {
  test("reads a thread reply with where it landed, and the reactions around it", () => {
    const actions = collectSlackActions(
      [
        prompt(),
        toolCall({
          callId: "read",
          name: "mcp__claude_ai_Slack__slack_read_thread",
          args: { channel_id: CHANNEL, message_ts: THREAD },
        }),
        toolCall({
          callId: "eyes",
          name: "mcp__claude_ai_Slack__slack_add_reaction",
          args: { channel_id: CHANNEL, message_ts: THREAD, emoji: "eyes" },
          output: connectorResult({ result: "Successfully added :eyes: reaction to the message." }),
        }),
        { type: "assistant_message", text: "Found the cause." },
        sendMessage("reply", "Null total on empty carts. https://github.com/acme/shop/pull/7"),
      ],
      PROMPT,
    );

    expect(actions).toEqual([
      {
        id: "eyes",
        kind: "reaction",
        text: "eyes",
        channelId: CHANNEL,
        threadTs: null,
        ts: THREAD,
        permalink: null,
        ok: true,
      },
      {
        id: "reply",
        kind: "reply",
        text: "Null total on empty carts. https://github.com/acme/shop/pull/7",
        channelId: CHANNEL,
        threadTs: THREAD,
        ts: REPLY_TS,
        permalink: REPLY_LINK,
        ok: true,
      },
    ]);
  });

  test("leaves out what earlier turns of the same conversation posted", () => {
    const followUp = "Someone replied in the Slack thread you handled";
    const actions = collectSlackActions(
      [
        prompt(),
        sendMessage("first", "Null total on empty carts."),
        prompt(`<gravity-system>\n${followUp}\n</gravity-system>`),
        sendMessage("second", "It started with yesterday's deploy."),
      ],
      followUp,
    );

    expect(actions.map((action) => action.text)).toEqual(["It started with yesterday's deploy."]);
  });

  test("keeps a reply Slack refused, marked as not sent", () => {
    const actions = collectSlackActions(
      [
        prompt(),
        toolCall({
          callId: "reply",
          name: "mcp__claude_ai_Slack__slack_send_message",
          args: { channel_id: CHANNEL, thread_ts: THREAD, message: "Fixed." },
          status: "failed",
        }),
      ],
      PROMPT,
    );

    expect(actions).toEqual([
      {
        id: "reply",
        kind: "reply",
        text: "Fixed.",
        channelId: CHANNEL,
        threadTs: THREAD,
        ts: null,
        permalink: null,
        ok: false,
      },
    ]);
  });

  test("counts a tool call once when the timeline holds it running and finished", () => {
    const running = toolCall({
      callId: "reply",
      name: "mcp__claude_ai_Slack__slack_send_message",
      args: { channel_id: CHANNEL, thread_ts: THREAD, message: "Fixed." },
      status: "running",
    });

    const actions = collectSlackActions(
      [prompt(), running, sendMessage("reply", "Fixed.")],
      PROMPT,
    );

    expect(actions).toHaveLength(1);
    expect(actions[0]).toMatchObject({ ok: true, permalink: REPLY_LINK });
  });

  test("reads another connector's tool and argument names", () => {
    const actions = collectSlackActions(
      [
        prompt(),
        toolCall({
          callId: "reply",
          name: "slack.chat_postMessage",
          args: { channel: CHANNEL, thread_ts: THREAD, text: "Fixed." },
          output: { ok: true, ts: REPLY_TS },
        }),
        toolCall({
          callId: "done",
          name: "slack.reactions_add",
          args: { channel: CHANNEL, timestamp: THREAD, name: ":white_check_mark:" },
        }),
      ],
      PROMPT,
    );

    expect(actions).toMatchObject([
      { kind: "reply", text: "Fixed.", channelId: CHANNEL, threadTs: THREAD, ts: REPLY_TS },
      { kind: "reaction", text: "white_check_mark", ts: THREAD },
    ]);
  });

  test("ignores drafts, canceled calls, reads, and tools that are not Slack", () => {
    const args = { channel_id: CHANNEL, thread_ts: THREAD, message: "Fixed." };
    const actions = collectSlackActions(
      [
        prompt(),
        toolCall({
          callId: "draft",
          name: "mcp__claude_ai_Slack__slack_send_message_draft",
          args,
        }),
        toolCall({
          callId: "canceled",
          name: "mcp__claude_ai_Slack__slack_send_message",
          args,
          status: "canceled",
        }),
        toolCall({
          callId: "reactions",
          name: "mcp__claude_ai_Slack__slack_get_reactions",
          args: { channel_id: CHANNEL, message_ts: THREAD },
        }),
        toolCall({ callId: "linear", name: "mcp__linear__save_comment", args: { body: "Fixed." } }),
      ],
      PROMPT,
    );

    expect(actions).toEqual([]);
  });
});
