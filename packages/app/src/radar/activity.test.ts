import type { RadarSlackAction, RadarTask, RadarTaskTurn } from "@gravity/protocol/radar/types";
import { describe, expect, it } from "vitest";
import {
  RADAR_ACTIVITY_PAGE_SIZE,
  describeRadarSlackAction,
  formatSlackEmoji,
  listRadarActivity,
  radarTurnOutcomeBadge,
  radarTurnStepLabelKey,
  resolveRadarTaskLastReply,
} from "./activity";

function makeAction(overrides: Partial<RadarSlackAction> = {}): RadarSlackAction {
  return {
    id: "call-1",
    kind: "reply",
    text: "Null total on empty carts.",
    channelId: "C0ALERTS",
    threadTs: "1700000000.000100",
    ts: "1700000300.000200",
    permalink: "https://acme.slack.com/archives/C0ALERTS/p1700000300000200",
    ok: true,
    ...overrides,
  };
}

function makeTurn(overrides: Partial<RadarTaskTurn> = {}): RadarTaskTurn {
  return {
    id: "turn-1",
    step: "start",
    startedAt: "2026-11-01T10:00:00.000Z",
    endedAt: "2026-11-01T10:05:00.000Z",
    followUp: null,
    outcome: "done",
    note: null,
    actions: [],
    ...overrides,
  };
}

function makeTask(overrides: Partial<RadarTask> = {}): RadarTask {
  return {
    id: "task-1",
    kind: "error",
    summary: "Checkout 500s on /pay",
    author: "Sentry",
    messageTs: "1700000000.000100",
    threadTs: "1700000000.000100",
    text: "TypeError: cannot read properties of undefined",
    permalink: null,
    status: "done",
    step: null,
    followUp: null,
    threadCursorTs: null,
    agentId: null,
    workspaceId: null,
    prUrl: null,
    error: null,
    createdAt: "2026-11-01T10:00:00.000Z",
    updatedAt: "2026-11-01T10:00:00.000Z",
    ...overrides,
  };
}

function makeRadar(overrides: { id?: string; channel?: string; tasks: RadarTask[] }) {
  return { id: "radar-1", serverId: "host-1", channel: "alerts", ...overrides };
}

describe("listRadarActivity", () => {
  it("lists the turns of every task of every radar, newest first, each with its channel", () => {
    const activity = listRadarActivity([
      makeRadar({
        tasks: [
          makeTask({
            turns: [
              makeTurn({ id: "start", endedAt: "2026-11-01T10:05:00.000Z" }),
              makeTurn({ id: "answer", step: "follow_up", endedAt: "2026-11-01T12:00:00.000Z" }),
            ],
          }),
        ],
      }),
      makeRadar({
        id: "radar-2",
        channel: "C0BEXMXPEDC",
        tasks: [
          makeTask({
            id: "task-2",
            turns: [makeTurn({ id: "other", endedAt: "2026-11-01T11:00:00.000Z" })],
          }),
        ],
      }),
    ]);

    expect(activity.items.map((item) => [item.turn.id, item.channel])).toEqual([
      ["answer", "#alerts"],
      ["other", "C0BEXMXPEDC"],
      ["start", "#alerts"],
    ]);
    expect(activity.isLimited).toBe(false);
  });

  it("gives turns with the same id in different tasks their own key", () => {
    const activity = listRadarActivity([
      makeRadar({
        tasks: [
          makeTask({ id: "task-1", turns: [makeTurn()] }),
          makeTask({ id: "task-2", turns: [makeTurn()] }),
        ],
      }),
    ]);

    expect(new Set(activity.items.map((item) => item.key)).size).toBe(2);
  });

  it("is empty for tasks from a daemon that recorded no turns", () => {
    expect(listRadarActivity([makeRadar({ tasks: [makeTask()] })])).toEqual({
      items: [],
      isLimited: false,
    });
  });

  it("keeps the newest page and says older turns were left out", () => {
    const turns = Array.from({ length: RADAR_ACTIVITY_PAGE_SIZE + 3 }, (_, index) =>
      makeTurn({
        id: `turn-${index}`,
        endedAt: new Date(Date.parse("2026-11-01T10:00:00.000Z") + index * 60_000).toISOString(),
      }),
    );

    const activity = listRadarActivity([makeRadar({ tasks: [makeTask({ turns })] })]);

    expect(activity.items).toHaveLength(RADAR_ACTIVITY_PAGE_SIZE);
    expect(activity.items[0]?.turn.id).toBe(`turn-${RADAR_ACTIVITY_PAGE_SIZE + 2}`);
    expect(activity.isLimited).toBe(true);
  });
});

describe("turn labels", () => {
  it("labels the steps and outcomes this app knows", () => {
    expect(radarTurnStepLabelKey("follow_up")).toBe("radar.activity.step.followUp");
    expect(radarTurnOutcomeBadge("pr")).toEqual({
      labelKey: "radar.task.status.prOpen",
      variant: "warning",
    });
    expect(radarTurnOutcomeBadge("failed").variant).toBe("error");
  });

  it("leaves a step or outcome from a newer daemon unlabeled", () => {
    expect(radarTurnStepLabelKey("reopened")).toBeNull();
    expect(radarTurnOutcomeBadge("escalated")).toEqual({ labelKey: null, variant: "muted" });
  });
});

describe("describeRadarSlackAction", () => {
  it("reads a reply as its text", () => {
    expect(describeRadarSlackAction(makeAction())).toEqual({
      kind: "reply",
      labelKey: "radar.activity.action.replied",
      text: "Null total on empty carts.",
      sent: true,
    });
  });

  it("reads a reaction as its emoji", () => {
    expect(describeRadarSlackAction(makeAction({ kind: "reaction", text: "eyes" }))).toEqual({
      kind: "reaction",
      labelKey: "radar.activity.action.reacted",
      emoji: "👀",
      sent: true,
    });
  });

  it("marks an action Slack refused as not sent", () => {
    expect(describeRadarSlackAction(makeAction({ ok: false })).sent).toBe(false);
  });

  it("shows a kind from a newer daemon as is", () => {
    expect(describeRadarSlackAction(makeAction({ kind: "edit", text: "Fixed typo" }))).toEqual({
      kind: "raw",
      label: "edit",
      text: "Fixed typo",
      sent: true,
    });
  });
});

describe("formatSlackEmoji", () => {
  it("shows the glyph for a common emoji and the Slack name for the rest", () => {
    expect(formatSlackEmoji("white_check_mark")).toBe("✅");
    expect(formatSlackEmoji("party_parrot")).toBe(":party_parrot:");
  });
});

describe("resolveRadarTaskLastReply", () => {
  it("returns the newest reply Slack accepted", () => {
    const task = makeTask({
      turns: [
        makeTurn({ actions: [makeAction({ text: "Null total on empty carts." })] }),
        makeTurn({
          id: "turn-2",
          actions: [
            makeAction({ text: "It started with yesterday's deploy." }),
            makeAction({ kind: "reaction", text: "white_check_mark" }),
            makeAction({ text: "Refused by Slack", ok: false }),
          ],
        }),
        makeTurn({ id: "turn-3", step: "merged", actions: [] }),
      ],
    });

    expect(resolveRadarTaskLastReply(task)).toBe("It started with yesterday's deploy.");
  });

  it("is null for a task that has posted no reply", () => {
    expect(resolveRadarTaskLastReply(makeTask())).toBeNull();
    expect(
      resolveRadarTaskLastReply(
        makeTask({
          turns: [makeTurn({ actions: [makeAction({ kind: "reaction", text: "eyes" })] })],
        }),
      ),
    ).toBeNull();
  });
});
