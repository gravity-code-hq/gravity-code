import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pino from "pino";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import {
  RADAR_CHECK_HISTORY_LIMIT,
  RADAR_LOOK_BACK_MS,
  RADAR_POLL_INTERVAL_MS,
  RADAR_REVISIT_INTERVAL_MS,
  RADAR_TASK_TURN_LIMIT,
  RADAR_WAITING_WINDOW_MS,
  type RadarSlackAction,
  type StoredRadar,
} from "@gravity/protocol/radar/types";
import type { RadarTriageResult } from "./prompts.js";
import {
  RADAR_MAX_RUNNING_TASKS,
  RadarService,
  RadarTaskRunError,
  type RadarPullRequestState,
  type RadarTaskRunInput,
  type RadarTriageInput,
} from "./service.js";

const AGENT_ID = "11111111-1111-4111-8111-111111111111";
const START = new Date("2026-11-13T10:00:00.000Z");
// Slack ts for points before and after START.
const tsAfter = (seconds: number) => `${1794564000 + seconds}.000000`;
// Where a new radar starts reading: 24 hours before it was created.
const LOOK_BACK_TS = tsAfter(-86_400);

type TriageMessage = RadarTriageResult["messages"][number];

function message(overrides: Partial<TriageMessage> & { ts: string }): TriageMessage {
  return {
    threadTs: null,
    author: "Sentry",
    isBot: true,
    kind: "error",
    handled: false,
    actionable: true,
    waiting: false,
    reason: "New exception in production",
    summary: "TypeError in checkout",
    text: "TypeError: cannot read properties of undefined (reading 'total')",
    permalink: null,
    ...overrides,
  };
}

function slackReply(text: string, threadTs: string): RadarSlackAction {
  return {
    id: `call-${text}`,
    kind: "reply",
    text,
    channelId: "C0ALERTS",
    threadTs,
    ts: null,
    permalink: null,
    ok: true,
  };
}

function triageResult(overrides: Partial<RadarTriageResult> = {}): RadarTriageResult {
  return {
    reachable: true,
    error: null,
    channelId: "C0ALERTS",
    messages: [],
    followUps: [],
    ...overrides,
  };
}

describe("RadarService", () => {
  let home: string;
  let projectDir: string;
  let now: Date;
  let triageResults: RadarTriageResult[];
  let triageInputs: RadarTriageInput[];
  let runInputs: RadarTaskRunInput[];
  let finalTexts: string[];
  /** What each run posted to Slack, in run order. A run with no entry posted nothing. */
  let slackActions: RadarSlackAction[][];
  let pullRequestStates: Map<string, RadarPullRequestState>;
  let service: RadarService;

  function createService(): RadarService {
    return new RadarService({
      gravityHome: home,
      logger: pino({ level: "silent" }),
      now: () => now,
      triage: async (input) => {
        triageInputs.push(input);
        const next = triageResults.shift();
        if (!next) {
          throw new Error("unexpected triage call");
        }
        return next;
      },
      runTask: async (input) => {
        runInputs.push(input);
        await input.onAgent({ agentId: AGENT_ID, workspaceId: "ws-radar" });
        const finalText = finalTexts.shift();
        const actions = slackActions.shift() ?? [];
        if (finalText === undefined) {
          throw new RadarTaskRunError("agent crashed", actions);
        }
        return { agentId: AGENT_ID, workspaceId: "ws-radar", finalText, actions };
      },
      getPullRequestState: async ({ url }) => pullRequestStates.get(url) ?? "unknown",
    });
  }

  async function createRadar(): Promise<StoredRadar> {
    return service.create({ channel: "#alerts", cwd: projectDir });
  }

  async function onlyRadar(): Promise<StoredRadar> {
    const radars = await service.list();
    expect(radars).toHaveLength(1);
    return radars[0];
  }

  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), "radar-service-home-"));
    projectDir = await mkdtemp(join(tmpdir(), "radar-service-project-"));
    now = START;
    triageResults = [];
    triageInputs = [];
    runInputs = [];
    finalTexts = [];
    slackActions = [];
    pullRequestStates = new Map();
    service = createService();
  });

  afterEach(async () => {
    await service.stop();
    await rm(home, { recursive: true, force: true });
    await rm(projectDir, { recursive: true, force: true });
  });

  test("a new radar starts 24 hours back, defaults to Claude, and is due for its first check", async () => {
    const radar = await createRadar();

    expect(radar).toMatchObject({
      channel: "alerts",
      channelId: null,
      provider: "claude",
      status: "active",
      cursorTs: LOOK_BACK_TS,
      nextPollAt: START.toISOString(),
      tasks: [],
    });
  });

  test("rejects a project directory that does not exist", async () => {
    await expect(
      service.create({ channel: "alerts", cwd: join(projectDir, "missing") }),
    ).rejects.toThrow("does not exist");
  });

  test("a check turns an actionable bot message into one queued task and advances the cursor", async () => {
    const radar = await createRadar();
    triageResults.push(
      triageResult({
        messages: [
          message({ ts: tsAfter(10) }),
          message({ ts: tsAfter(20), actionable: false, summary: "Deploy finished" }),
        ],
      }),
    );

    await service.check(radar.id);

    const checked = await onlyRadar();
    expect(triageInputs[0]).toMatchObject({ cwd: projectDir, provider: "claude" });
    expect(triageInputs[0].prompt).toContain(`ts greater than ${LOOK_BACK_TS}`);
    expect(checked.channelId).toBe("C0ALERTS");
    expect(checked.cursorTs).toBe(tsAfter(20));
    expect(checked.lastPollError).toBeNull();
    expect(checked.nextPollAt).toBe(
      new Date(START.getTime() + RADAR_POLL_INTERVAL_MS).toISOString(),
    );
    expect(checked.tasks).toHaveLength(1);
    expect(checked.tasks[0]).toMatchObject({
      kind: "error",
      status: "queued",
      step: "start",
      messageTs: tsAfter(10),
      threadTs: tsAfter(10),
    });
  });

  test("a person's message becomes a task when it asks for work, not when it is chatter", async () => {
    const radar = await createRadar();
    const fromDana = { isBot: false, author: "Dana" };
    triageResults.push(
      triageResult({
        messages: [
          message({ ...fromDana, ts: tsAfter(10), kind: "other", summary: "Lunch?" }),
          message({
            ...fromDana,
            ts: tsAfter(20),
            kind: "request",
            summary: "Fix the blank graphs in the two linked threads",
          }),
          message({
            ...fromDana,
            ts: tsAfter(30),
            kind: "linear",
            summary: "ENG-42 Fix checkout total",
          }),
          message({ ...fromDana, ts: tsAfter(40), summary: "Pasted a stack trace from checkout" }),
        ],
      }),
    );

    await service.check(radar.id);

    const checked = await onlyRadar();
    expect(checked.tasks.map((task) => [task.kind, task.summary])).toEqual([
      ["request", "Fix the blank graphs in the two linked threads"],
      ["linear", "ENG-42 Fix checkout total"],
      ["error", "Pasted a stack trace from checkout"],
    ]);
    expect((await service.listChecks(radar.id))[0].messages.map((entry) => entry.decision)).toEqual(
      ["not_actionable", "task", "task", "task"],
    );
  });

  test("does not create a second task for a message it already tracks", async () => {
    const radar = await createRadar();
    triageResults.push(triageResult({ messages: [message({ ts: tsAfter(10) })] }));
    await service.check(radar.id);
    // A sloppy triage run reports the old message again along with a reply in its thread.
    triageResults.push(
      triageResult({
        messages: [
          message({ ts: tsAfter(10) }),
          message({ ts: tsAfter(30), threadTs: tsAfter(10) }),
        ],
      }),
    );

    await service.check(radar.id);

    expect((await onlyRadar()).tasks).toHaveLength(1);
  });

  test("messages past the per-check cap wait for the next check", async () => {
    const radar = await createRadar();
    const storm = [1, 2, 3, 4, 5].map((index) =>
      message({ ts: tsAfter(index), summary: `Error ${index}` }),
    );
    triageResults.push(triageResult({ messages: storm }));

    await service.check(radar.id);

    let checked = await onlyRadar();
    expect(checked.tasks.map((task) => task.summary)).toEqual(["Error 1", "Error 2", "Error 3"]);
    // The cursor stops before the first message that had to wait.
    expect(checked.cursorTs).toBe(tsAfter(3));

    triageResults.push(triageResult({ messages: storm.slice(3) }));
    await service.check(radar.id);

    checked = await onlyRadar();
    expect(checked.tasks.map((task) => task.summary)).toEqual([
      "Error 1",
      "Error 2",
      "Error 3",
      "Error 4",
      "Error 5",
    ]);
    expect(checked.cursorTs).toBe(tsAfter(5));
  });

  test("no new task is queued while six are already waiting", async () => {
    const radar = await createRadar();
    triageResults.push(
      triageResult({ messages: [1, 2, 3].map((index) => message({ ts: tsAfter(index) })) }),
      triageResult({ messages: [4, 5, 6].map((index) => message({ ts: tsAfter(index) })) }),
      triageResult({ messages: [message({ ts: tsAfter(7), summary: "Seventh" })] }),
    );
    await service.check(radar.id);
    await service.check(radar.id);

    await service.check(radar.id);

    const checked = await onlyRadar();
    expect(checked.tasks).toHaveLength(6);
    expect(checked.cursorTs).toBe(tsAfter(6));
    expect((await service.listChecks(radar.id))[0].messages[0]).toMatchObject({
      summary: "Seventh",
      decision: "over_limit",
    });
  });

  test("a message already answered or marked done in Slack is left alone", async () => {
    const radar = await createRadar();
    triageResults.push(
      triageResult({
        messages: [
          message({
            ts: tsAfter(-3600),
            handled: true,
            reason: "Has a white_check_mark reaction",
            summary: "Old error",
          }),
          message({ ts: tsAfter(-1800), summary: "Unanswered error" }),
        ],
      }),
    );

    await service.check(radar.id);

    const checked = await onlyRadar();
    expect(checked.tasks.map((task) => task.summary)).toEqual(["Unanswered error"]);
    expect(
      (await service.listChecks(radar.id))[0].messages.map((entry) => [
        entry.decision,
        entry.reason,
      ]),
    ).toEqual([
      ["handled", "Has a white_check_mark reaction"],
      ["task", "New exception in production"],
    ]);
  });

  test("an unreachable Slack is reported and the cursor stays put", async () => {
    const radar = await createRadar();
    triageResults.push(
      triageResult({ reachable: false, error: "No Slack tools are connected", channelId: null }),
    );

    await service.check(radar.id);

    const checked = await onlyRadar();
    expect(checked.lastPollError).toBe("No Slack tools are connected");
    expect(checked.cursorTs).toBe(LOOK_BACK_TS);
    expect(checked.lastPollAt).toBe(START.toISOString());
  });

  test("a failed triage run is recorded and the next check is still scheduled", async () => {
    const radar = await createRadar();

    await service.check(radar.id);

    const checked = await onlyRadar();
    expect(checked.lastPollError).toBe("unexpected triage call");
    expect(checked.nextPollAt).toBe(
      new Date(START.getTime() + RADAR_POLL_INTERVAL_MS).toISOString(),
    );
  });

  test("a task that opens a pull request waits for the merge, then gets its ✅ turn", async () => {
    const radar = await createRadar();
    const prUrl = "https://github.com/acme/shop/pull/7";
    triageResults.push(triageResult({ messages: [message({ ts: tsAfter(10) })] }));
    await service.check(radar.id);

    finalTexts.push(`Fixed the null total.\nRADAR: pr ${prUrl}`);
    await service.runNextTask(radar.id);

    let task = (await onlyRadar()).tasks[0];
    expect(runInputs[0].prompt).toContain("Keep it under 100 characters");
    expect(runInputs[0].prompt).toContain(`thread under ts ${tsAfter(10)}`);
    expect(task).toMatchObject({
      status: "pr_open",
      prUrl,
      agentId: AGENT_ID,
      workspaceId: "ws-radar",
      step: null,
    });

    // Still open: the next check leaves it alone.
    pullRequestStates.set(prUrl, "open");
    triageResults.push(triageResult());
    await service.check(radar.id);
    expect((await onlyRadar()).tasks[0].status).toBe("pr_open");

    pullRequestStates.set(prUrl, "merged");
    triageResults.push(triageResult());
    await service.check(radar.id);
    task = (await onlyRadar()).tasks[0];
    expect(task).toMatchObject({ status: "queued", step: "merged" });

    finalTexts.push("RADAR: done");
    await service.runNextTask(radar.id);

    task = (await onlyRadar()).tasks[0];
    expect(runInputs[1].task.agentId).toBe(AGENT_ID);
    expect(runInputs[1].prompt).toContain("white_check_mark");
    expect(runInputs[1].prompt).toContain("Do not post a message");
    expect(task).toMatchObject({ status: "done", prUrl, step: null });
  });

  test("a pull request closed without merging ends the task without a ✅ turn", async () => {
    const radar = await createRadar();
    const prUrl = "https://github.com/acme/shop/pull/8";
    triageResults.push(triageResult({ messages: [message({ ts: tsAfter(10) })] }));
    await service.check(radar.id);
    finalTexts.push(`RADAR: pr ${prUrl}`);
    await service.runNextTask(radar.id);

    pullRequestStates.set(prUrl, "closed");
    triageResults.push(triageResult());
    await service.check(radar.id);
    await service.runNextTask(radar.id);

    expect((await onlyRadar()).tasks[0]).toMatchObject({ status: "done", step: null });
    expect(runInputs).toHaveLength(1);
  });

  test("a skipped task records the agent's reason", async () => {
    const radar = await createRadar();
    triageResults.push(triageResult({ messages: [message({ ts: tsAfter(10) })] }));
    await service.check(radar.id);

    finalTexts.push("RADAR: skipped already resolved in thread");
    await service.runNextTask(radar.id);

    expect((await onlyRadar()).tasks[0]).toMatchObject({
      status: "skipped",
      error: "already resolved in thread",
    });
  });

  test("a crashed agent fails the task and keeps the conversation link", async () => {
    const radar = await createRadar();
    triageResults.push(triageResult({ messages: [message({ ts: tsAfter(10) })] }));
    await service.check(radar.id);

    await service.runNextTask(radar.id);

    expect((await onlyRadar()).tasks[0]).toMatchObject({
      status: "failed",
      error: "agent crashed",
      agentId: AGENT_ID,
    });
  });

  test("a question in a handled thread goes back to the same conversation once", async () => {
    const radar = await createRadar();
    triageResults.push(triageResult({ messages: [message({ ts: tsAfter(10) })] }));
    await service.check(radar.id);
    finalTexts.push("RADAR: done");
    await service.runNextTask(radar.id);

    const followUp = {
      threadTs: tsAfter(10),
      ts: tsAfter(60),
      author: "Dana",
      text: "Can you explain why this started today?",
    };
    triageResults.push(triageResult({ followUps: [followUp] }));
    await service.check(radar.id);

    expect(triageInputs[1].prompt).toContain(`thread_ts ${tsAfter(10)}`);
    expect((await onlyRadar()).tasks[0]).toMatchObject({ status: "queued", step: "follow_up" });

    finalTexts.push("RADAR: done");
    await service.runNextTask(radar.id);

    expect(runInputs[1].task.agentId).toBe(AGENT_ID);
    expect(runInputs[1].prompt).toContain("Can you explain why this started today?");
    expect((await onlyRadar()).tasks[0]).toMatchObject({ status: "done", followUp: null });

    // The same reply reported again is not a new follow-up.
    triageResults.push(triageResult({ followUps: [followUp] }));
    await service.check(radar.id);
    expect((await onlyRadar()).tasks[0].status).toBe("done");
  });

  test("runs the tasks of one radar side by side, up to the limit", async () => {
    const radar = await createRadar();
    const releases: Array<() => void> = [];
    const parallel = new RadarService({
      gravityHome: home,
      logger: pino({ level: "silent" }),
      now: () => now,
      triage: async () => triageResult(),
      runTask: () =>
        new Promise((resolve) => {
          releases.push(() =>
            resolve({
              agentId: AGENT_ID,
              workspaceId: null,
              finalText: "RADAR: done",
              actions: [],
            }),
          );
        }),
      getPullRequestState: async () => "unknown",
    });
    const statuses = async () => (await onlyRadar()).tasks.map((task) => task.status);
    const full = Array.from({ length: RADAR_MAX_RUNNING_TASKS }, () => "running");

    for (let index = 1; index <= RADAR_MAX_RUNNING_TASKS + 1; index += 1) {
      triageResults.push(triageResult({ messages: [message({ ts: tsAfter(index) })] }));
      await service.check(radar.id);
      await parallel.tick();
      await expect.poll(() => releases.length).toBe(Math.min(index, RADAR_MAX_RUNNING_TASKS));
    }
    expect(await statuses()).toEqual([...full, "queued"]);

    // A full radar starts nothing more.
    await parallel.tick();
    await parallel.runNextTask(radar.id);
    expect(await statuses()).toEqual([...full, "queued"]);

    // A finished task frees its slot for the one that was waiting.
    releases[0]();
    await expect.poll(async () => (await statuses())[0]).toBe("done");
    await parallel.tick();
    await expect.poll(() => releases.length).toBe(RADAR_MAX_RUNNING_TASKS + 1);
    expect(await statuses()).toEqual(["done", ...full]);

    for (const release of releases.slice(1)) {
      release();
    }
    await parallel.idle();
    expect(await statuses()).toEqual(["done", ...full.map(() => "done")]);
  });

  test("runNextTask starts the oldest queued task", async () => {
    const radar = await createRadar();
    triageResults.push(
      triageResult({
        messages: [
          message({ ts: tsAfter(10), summary: "First" }),
          message({ ts: tsAfter(20), summary: "Second" }),
        ],
      }),
    );
    await service.check(radar.id);

    finalTexts.push("RADAR: done");
    await service.runNextTask(radar.id);

    const tasks = (await onlyRadar()).tasks;
    expect(runInputs.map((input) => input.task.summary)).toEqual(["First"]);
    expect(tasks.map((task) => task.status)).toEqual(["done", "queued"]);
  });

  test("tick checks due radars and starts queued tasks, and skips paused ones", async () => {
    const radar = await createRadar();
    triageResults.push(triageResult({ messages: [message({ ts: tsAfter(10) })] }));

    await service.tick();
    await service.idle();
    expect((await onlyRadar()).tasks[0].status).toBe("queued");

    finalTexts.push("RADAR: done");
    await service.tick();
    await service.idle();
    expect((await onlyRadar()).tasks[0].status).toBe("done");

    await service.setStatus(radar.id, "paused");
    now = new Date(START.getTime() + RADAR_POLL_INTERVAL_MS * 2);
    await service.tick();
    await service.idle();
    expect(triageInputs).toHaveLength(1);
  });

  test("resuming picks up where it left off, at most 24 hours back", async () => {
    const radar = await createRadar();
    triageResults.push(triageResult({ messages: [message({ ts: tsAfter(10) })] }));
    await service.check(radar.id);
    await service.setStatus(radar.id, "paused");
    expect((await onlyRadar()).nextPollAt).toBeNull();

    now = new Date(START.getTime() + 3_600_000);
    const afterAnHour = await service.setStatus(radar.id, "active");
    expect(afterAnHour.cursorTs).toBe(tsAfter(10));
    expect(afterAnHour.nextPollAt).toBe(now.toISOString());

    await service.setStatus(radar.id, "paused");
    now = new Date(START.getTime() + 3 * 86_400_000);
    const afterThreeDays = await service.setStatus(radar.id, "active");
    expect(afterThreeDays.cursorTs).toBe(tsAfter(2 * 86_400));
  });

  test("changing the channel resets the resolved id and the cursor", async () => {
    const radar = await createRadar();
    triageResults.push(triageResult());
    await service.check(radar.id);

    now = new Date(START.getTime() + 60_000);
    const updated = await service.update({
      id: radar.id,
      channel: "https://acme.slack.com/archives/C0TICKETS",
      instructions: "Ignore deploy notices",
    });

    expect(updated).toMatchObject({
      channel: "C0TICKETS",
      channelId: null,
      cursorTs: tsAfter(60 - 86_400),
      instructions: "Ignore deploy notices",
    });
  });

  test("the check history says what happened to every new message and why", async () => {
    const radar = await createRadar();
    triageResults.push(triageResult({ messages: [message({ ts: tsAfter(5), summary: "Known" })] }));
    await service.check(radar.id);
    triageResults.push(
      triageResult({
        messages: [
          message({ ts: tsAfter(6), threadTs: tsAfter(5), summary: "Known again" }),
          message({
            ts: tsAfter(10),
            actionable: false,
            reason: "Deploy succeeded, nothing to fix",
            summary: "Deploy finished",
          }),
          message({
            ts: tsAfter(20),
            isBot: false,
            author: "Dana",
            kind: "other",
            summary: "Is prod down?",
          }),
          message({ ts: tsAfter(30), summary: "Error A" }),
          message({ ts: tsAfter(40), summary: "Error B" }),
          message({ ts: tsAfter(50), summary: "Error C" }),
          message({ ts: tsAfter(60), summary: "Error D" }),
          message({ ts: tsAfter(70), summary: "Error E" }),
        ],
      }),
    );
    now = new Date(START.getTime() + 90_000);

    await service.check(radar.id);

    const [latest, first] = await service.listChecks(radar.id);
    const tasks = (await onlyRadar()).tasks;
    expect(first.messages.map((entry) => entry.decision)).toEqual(["task"]);
    expect(latest).toMatchObject({
      status: "ok",
      error: null,
      sinceTs: tsAfter(5),
      followUps: 0,
      merged: 0,
      startedAt: now.toISOString(),
    });
    expect(
      latest.messages.map((entry) => [entry.summary, entry.decision, entry.reason, entry.taskId]),
    ).toEqual([
      ["Known again", "tracked", "New exception in production", tasks[0].id],
      ["Deploy finished", "not_actionable", "Deploy succeeded, nothing to fix", null],
      ["Is prod down?", "not_actionable", "New exception in production", null],
      ["Error A", "task", "New exception in production", tasks[1].id],
      ["Error B", "task", "New exception in production", tasks[2].id],
      ["Error C", "task", "New exception in production", tasks[3].id],
      ["Error D", "over_limit", "New exception in production", null],
      ["Error E", "over_limit", "New exception in production", null],
    ]);
  });

  test("unreachable and failed checks are kept in the history with their error", async () => {
    const radar = await createRadar();
    triageResults.push(
      triageResult({ reachable: false, error: "No Slack tools are connected", channelId: null }),
    );
    await service.check(radar.id);
    await service.check(radar.id);

    const checks = await service.listChecks(radar.id);

    expect(checks.map((check) => [check.status, check.error])).toEqual([
      ["failed", "unexpected triage call"],
      ["unreachable", "No Slack tools are connected"],
    ]);
    expect(await service.listChecks(radar.id, 1)).toHaveLength(1);
  });

  test("a look-back check picks up a message from before the radar existed, once", async () => {
    const radar = await createRadar();
    triageResults.push(triageResult());
    await service.check(radar.id);
    const linearMessage = message({
      ts: tsAfter(-6000),
      isBot: false,
      author: "Michelle",
      kind: "linear",
      summary: "ENG-42 List the Persona KYB case number",
    });

    triageResults.push(triageResult({ messages: [linearMessage] }));
    await service.checkNow(radar.id, { lookBackMs: RADAR_LOOK_BACK_MS });
    await service.idle();

    expect(triageInputs[1].prompt).toContain(`ts greater than ${LOOK_BACK_TS}`);
    expect((await onlyRadar()).tasks.map((task) => task.summary)).toEqual([
      "ENG-42 List the Persona KYB case number",
    ]);

    // Looking back again sees the same message and leaves it alone.
    triageResults.push(triageResult({ messages: [linearMessage] }));
    await service.checkNow(radar.id, { lookBackMs: RADAR_LOOK_BACK_MS });
    await service.idle();

    expect((await onlyRadar()).tasks).toHaveLength(1);
    expect((await service.listChecks(radar.id))[0].messages[0].decision).toBe("tracked");
  });

  test("deleting a radar deletes its check history", async () => {
    const radar = await createRadar();
    triageResults.push(triageResult());
    await service.check(radar.id);
    expect(await service.listChecks(radar.id)).toHaveLength(1);

    await service.delete(radar.id);

    await expect(service.listChecks(radar.id)).rejects.toThrow("Radar not found");
  });

  test("only the newest checks are kept, and the tasks they started stay", async () => {
    const radar = await createRadar();
    triageResults.push(triageResult({ messages: [message({ ts: tsAfter(5) })] }));
    await service.check(radar.id);
    const [firstCheck] = await service.listChecks(radar.id);
    expect(firstCheck.messages[0].decision).toBe("task");

    for (let index = 0; index < RADAR_CHECK_HISTORY_LIMIT; index += 1) {
      triageResults.push(triageResult());
      await service.check(radar.id);
    }

    const checks = await service.listChecks(radar.id);
    expect(checks).toHaveLength(RADAR_CHECK_HISTORY_LIMIT);
    expect(checks.map((check) => check.id)).not.toContain(firstCheck.id);
    expect((await onlyRadar()).tasks).toMatchObject([{ messageTs: tsAfter(5) }]);
  });

  test("a task keeps the isolation its radar had when the task was created", async () => {
    const radar = await service.create({
      channel: "#alerts",
      cwd: projectDir,
      isolation: "worktree",
    });
    expect(radar.isolation).toBe("worktree");
    triageResults.push(
      triageResult({ messages: [message({ ts: tsAfter(10), summary: "First" })] }),
    );
    await service.check(radar.id);

    const updated = await service.update({ id: radar.id, isolation: "local" });
    expect(updated.isolation).toBe("local");
    triageResults.push(
      triageResult({ messages: [message({ ts: tsAfter(20), summary: "Second" })] }),
    );
    await service.check(radar.id);

    expect((await onlyRadar()).tasks.map((task) => [task.summary, task.isolation])).toEqual([
      ["First", "worktree"],
      ["Second", "local"],
    ]);
  });

  test("a radar created without an isolation leaves its tasks in the project workspace", async () => {
    const radar = await createRadar();
    triageResults.push(triageResult({ messages: [message({ ts: tsAfter(10) })] }));
    await service.check(radar.id);

    expect(radar.isolation).toBeUndefined();
    expect((await onlyRadar()).tasks[0].isolation).toBeUndefined();
  });

  describe("messages that were not actionable when first read", () => {
    const emptyTicket = (overrides: Partial<TriageMessage> = {}) =>
      message({
        ts: tsAfter(10),
        author: "Michelle",
        isBot: false,
        kind: "linear",
        actionable: false,
        waiting: true,
        reason: "The ticket has no detail yet",
        summary: "SPH-1: integrate the updated SOPs",
        ...overrides,
      });
    const later = (ms: number) => new Date(START.getTime() + ms);

    test("a ticket missing detail waits, then becomes a task once the detail is there", async () => {
      const radar = await createRadar();
      triageResults.push(triageResult({ messages: [emptyTicket()] }));
      await service.check(radar.id);

      let checked = await onlyRadar();
      expect(checked.tasks).toEqual([]);
      expect(checked.cursorTs).toBe(tsAfter(10));
      expect(checked.waiting).toMatchObject([
        { ts: tsAfter(10), threadTs: tsAfter(10), reason: "The ticket has no detail yet" },
      ]);
      expect((await service.listChecks(radar.id))[0].messages).toMatchObject([
        { ts: tsAfter(10), decision: "waiting" },
      ]);

      now = later(RADAR_REVISIT_INTERVAL_MS);
      triageResults.push(
        triageResult({
          messages: [emptyTicket({ actionable: true, waiting: false, reason: "Files attached" })],
        }),
      );
      await service.check(radar.id);

      expect(triageInputs[1].prompt).toContain(
        `ts ${tsAfter(10)}, thread_ts ${tsAfter(10)}: SPH-1: integrate the updated SOPs (set aside because: The ticket has no detail yet)`,
      );
      checked = await onlyRadar();
      expect(checked.tasks).toMatchObject([
        { messageTs: tsAfter(10), kind: "linear", status: "queued", step: "start" },
      ]);
      expect(checked.waiting).toEqual([]);
      expect((await service.listChecks(radar.id))[0].messages).toMatchObject([
        { ts: tsAfter(10), decision: "task", reason: "Files attached" },
      ]);
    });

    test("a waiting message is read again only every revisit interval, without a history line each time", async () => {
      const radar = await createRadar();
      triageResults.push(triageResult({ messages: [emptyTicket()] }));
      await service.check(radar.id);

      // Too soon: triage is not asked, and an answer it volunteers is ignored.
      now = later(RADAR_POLL_INTERVAL_MS);
      triageResults.push(
        triageResult({ messages: [emptyTicket({ actionable: true, waiting: false })] }),
      );
      await service.check(radar.id);
      expect(triageInputs[1].prompt).not.toContain("Waiting messages");
      expect((await onlyRadar()).tasks).toEqual([]);

      now = later(RADAR_REVISIT_INTERVAL_MS);
      triageResults.push(triageResult({ messages: [emptyTicket()] }));
      await service.check(radar.id);
      expect(triageInputs[2].prompt).toContain("Waiting messages");
      expect((await onlyRadar()).waiting).toHaveLength(1);
      expect((await service.listChecks(radar.id))[0].messages).toEqual([]);
    });

    test("a waiting message that turns out not to be work is dropped", async () => {
      const radar = await createRadar();
      triageResults.push(triageResult({ messages: [emptyTicket()] }));
      await service.check(radar.id);

      now = later(RADAR_REVISIT_INTERVAL_MS);
      triageResults.push(
        triageResult({
          messages: [emptyTicket({ waiting: false, reason: "Ticket was cancelled" })],
        }),
      );
      await service.check(radar.id);

      const checked = await onlyRadar();
      expect(checked.waiting).toEqual([]);
      expect(checked.tasks).toEqual([]);
      expect((await service.listChecks(radar.id))[0].messages).toMatchObject([
        { decision: "not_actionable", reason: "Ticket was cancelled" },
      ]);
    });

    test("a message stops waiting after the waiting window", async () => {
      const radar = await createRadar();
      triageResults.push(triageResult({ messages: [emptyTicket()] }));
      await service.check(radar.id);

      now = later(RADAR_WAITING_WINDOW_MS + 1);
      triageResults.push(triageResult());
      await service.check(radar.id);

      expect(triageInputs[1].prompt).not.toContain(`ts ${tsAfter(10)}, thread_ts`);
      expect((await onlyRadar()).waiting).toEqual([]);
    });

    test("chatter never waits", async () => {
      const radar = await createRadar();
      triageResults.push(
        triageResult({ messages: [emptyTicket({ kind: "other", summary: "Is prod down?" })] }),
      );
      await service.check(radar.id);

      expect((await onlyRadar()).waiting).toEqual([]);
      expect((await service.listChecks(radar.id))[0].messages).toMatchObject([
        { decision: "not_actionable" },
      ]);
    });

    test("a reply that hands over work in an older thread becomes a task", async () => {
      const radar = await createRadar();
      const chatter = { author: "Chris", isBot: false, kind: "other" as const, actionable: false };
      triageResults.push(
        triageResult({
          messages: [
            message({ ts: tsAfter(10), ...chatter }),
            message({ ts: tsAfter(40), ...chatter }),
          ],
        }),
      );
      await service.check(radar.id);
      const handOff = message({
        ts: tsAfter(30),
        threadTs: tsAfter(10),
        author: "Linear",
        kind: "linear",
        summary: "Linear created SPH-2 in the thread",
      });

      // An ordinary check does not look at older threads.
      now = later(RADAR_POLL_INTERVAL_MS);
      triageResults.push(triageResult({ messages: [handOff] }));
      await service.check(radar.id);
      expect(triageInputs[1].prompt).not.toContain("Older threads");
      expect((await onlyRadar()).tasks).toEqual([]);

      now = later(RADAR_REVISIT_INTERVAL_MS);
      triageResults.push(triageResult({ messages: [handOff] }));
      await service.check(radar.id);

      expect(triageInputs[2].prompt).toContain("Older threads");
      const checked = await onlyRadar();
      expect(checked.tasks).toMatchObject([
        { messageTs: tsAfter(30), threadTs: tsAfter(10), kind: "linear", status: "queued" },
      ]);
      // A reply is not a top-level message, so the cursor stays where it was.
      expect(checked.cursorTs).toBe(tsAfter(40));

      // The same reply reported on the next revisit is already tracked.
      now = later(RADAR_REVISIT_INTERVAL_MS * 2);
      triageResults.push(triageResult({ messages: [handOff] }));
      await service.check(radar.id);
      expect((await onlyRadar()).tasks).toHaveLength(1);
    });

    test("a work reply in the thread of a skipped task goes back into its conversation", async () => {
      const radar = await createRadar();
      triageResults.push(
        triageResult({ messages: [message({ ts: tsAfter(10) }), message({ ts: tsAfter(40) })] }),
      );
      await service.check(radar.id);
      finalTexts.push("RADAR: skipped not enough detail", "RADAR: done");
      await service.runNextTask(radar.id);
      await service.runNextTask(radar.id);
      expect((await onlyRadar()).tasks).toMatchObject([{ status: "skipped" }, { status: "done" }]);

      now = later(RADAR_REVISIT_INTERVAL_MS);
      triageResults.push(
        triageResult({
          messages: [
            message({ ts: tsAfter(30), threadTs: tsAfter(10), text: "Traceback with the detail" }),
          ],
        }),
      );
      await service.check(radar.id);

      expect((await onlyRadar()).tasks[0]).toMatchObject({
        status: "queued",
        step: "follow_up",
        followUp: { ts: tsAfter(30), text: "Traceback with the detail" },
        threadCursorTs: tsAfter(30),
        error: null,
      });
      expect((await onlyRadar()).tasks).toHaveLength(2);
    });

    test("a check the user asks for also reads waiting messages and older threads", async () => {
      const radar = await createRadar();
      triageResults.push(triageResult({ messages: [emptyTicket()] }));
      await service.check(radar.id);

      triageResults.push(triageResult());
      await service.checkNow(radar.id);
      await service.idle();

      expect(triageInputs[1].prompt).toContain("Waiting messages");
    });
  });

  test("a task left running by a daemon restart is failed on start", async () => {
    const radar = await createRadar();
    triageResults.push(triageResult({ messages: [message({ ts: tsAfter(10) })] }));
    await service.check(radar.id);
    let release: () => void = () => {};
    const blocked = new RadarService({
      gravityHome: home,
      logger: pino({ level: "silent" }),
      now: () => now,
      triage: async () => triageResult(),
      runTask: (input) =>
        new Promise((resolve) => {
          release = () =>
            resolve({
              agentId: AGENT_ID,
              workspaceId: null,
              finalText: "RADAR: done",
              actions: [],
            });
          void input;
        }),
      getPullRequestState: async () => "unknown",
    });
    const running = blocked.runNextTask(radar.id);
    await expect.poll(async () => (await onlyRadar()).tasks[0].status).toBe("running");

    const restarted = createService();
    await restarted.start();
    await restarted.stop();

    const task = (await onlyRadar()).tasks[0];
    expect(task).toMatchObject({
      status: "failed",
      error: "Daemon restarted before the task finished",
    });
    expect(task.turns).toMatchObject([
      {
        step: "start",
        outcome: "failed",
        note: "Daemon restarted before the task finished",
        actions: [],
      },
    ]);
    release();
    await running;
  });

  describe("the trace of what a task did in Slack", () => {
    const prUrl = "https://github.com/acme/shop/pull/7";
    const question = {
      threadTs: tsAfter(10),
      ts: tsAfter(60),
      author: "Dana",
      text: "Can you explain why this started today?",
    };

    async function startTask(): Promise<StoredRadar> {
      const radar = await createRadar();
      triageResults.push(
        triageResult({
          messages: [message({ ts: tsAfter(10), permalink: "https://acme.slack.com/p10" })],
        }),
      );
      await service.check(radar.id);
      return radar;
    }

    test("every turn keeps what it posted, what it answered, and how it ended", async () => {
      const radar = await startTask();
      const firstReply = slackReply(`Null total on empty carts. ${prUrl}`, tsAfter(10));
      finalTexts.push(`RADAR: pr ${prUrl}`);
      slackActions.push([firstReply]);
      now = new Date(START.getTime() + 60_000);
      await service.runNextTask(radar.id);

      triageResults.push(triageResult({ followUps: [question] }));
      await service.check(radar.id);
      const answer = slackReply("It started with yesterday's deploy.", tsAfter(10));
      finalTexts.push(`RADAR: pr ${prUrl}`);
      slackActions.push([answer]);
      await service.runNextTask(radar.id);

      const task = (await onlyRadar()).tasks[0];
      expect(task.turns).toMatchObject([
        {
          step: "start",
          startedAt: now.toISOString(),
          endedAt: now.toISOString(),
          followUp: null,
          outcome: "pr",
          note: null,
          actions: [firstReply],
        },
        {
          step: "follow_up",
          followUp: { ts: question.ts, author: "Dana", text: question.text },
          outcome: "pr",
          actions: [answer],
        },
      ]);
    });

    test("the check history names the thread reply it sent back to a task", async () => {
      const radar = await startTask();
      finalTexts.push("RADAR: done");
      await service.runNextTask(radar.id);
      const taskId = (await onlyRadar()).tasks[0].id;

      triageResults.push(triageResult({ followUps: [question] }));
      await service.check(radar.id);

      const [check] = await service.listChecks(radar.id);
      expect(check.followUps).toBe(1);
      expect(check.followUpMessages).toEqual([
        {
          ...question,
          taskId,
          summary: "TypeError in checkout",
          permalink: "https://acme.slack.com/p10",
        },
      ]);
    });

    test("a turn that failed after replying keeps the reply", async () => {
      const radar = await startTask();
      const reply = slackReply("Looking into the null total.", tsAfter(10));
      slackActions.push([reply]);

      await service.runNextTask(radar.id);

      expect((await onlyRadar()).tasks[0].turns).toMatchObject([
        { step: "start", outcome: "failed", note: "agent crashed", actions: [reply] },
      ]);
    });

    test("a skipped turn records the reason and that nothing was posted", async () => {
      const radar = await startTask();
      finalTexts.push("RADAR: skipped already resolved in thread");

      await service.runNextTask(radar.id);

      expect((await onlyRadar()).tasks[0].turns).toMatchObject([
        { outcome: "skipped", note: "already resolved in thread", actions: [] },
      ]);
    });

    test("only the newest turns of a task are kept", async () => {
      const radar = await startTask();
      finalTexts.push("RADAR: done");
      await service.runNextTask(radar.id);

      for (let index = 1; index <= RADAR_TASK_TURN_LIMIT; index += 1) {
        triageResults.push(triageResult({ followUps: [{ ...question, ts: tsAfter(60 + index) }] }));
        await service.check(radar.id);
        finalTexts.push("RADAR: done");
        await service.runNextTask(radar.id);
      }

      const turns = (await onlyRadar()).tasks[0].turns ?? [];
      expect(turns).toHaveLength(RADAR_TASK_TURN_LIMIT);
      // The oldest turn kept is a follow-up: the first turn was dropped.
      expect(turns[0]?.step).toBe("follow_up");
      expect(turns.at(-1)?.followUp?.ts).toBe(tsAfter(60 + RADAR_TASK_TURN_LIMIT));
    });
  });
});
