import { expect, type Page } from "@playwright/test";
import { buildHostAgentDetailRoute } from "@/utils/host-routes";
import { test } from "../support/fixtures";
import { seedWorkspace, type SeedDaemonClient } from "../support/helpers/seed-client";
import { getServerId } from "../support/helpers/server-id";
import { getE2EDaemonPort } from "../support/helpers/daemon-port";
import { observeTimelineSubscriptions } from "../support/helpers/timeline-delivery";
import { waitForWorkspaceTabsVisible } from "../support/helpers/workspace-tabs";
import { installDaemonWebSocketGate } from "../support/helpers/daemon-websocket-gate";
import { runWorkspaceActionFromCommandCenter } from "../support/helpers/command-center-workspace-actions";
import {
  expectAgentIdle,
  expectInlineWorkingIndicator,
  expectTurnCopyButton,
} from "../support/helpers/agent-stream";
import {
  expectReconnectingToastGone,
  expectReconnectingToastVisible,
} from "../support/helpers/workspace-ui";

interface ViewedTimelineScenario {
  client: SeedDaemonClient;
  workspaceId: string;
  firstAgentId: string;
  secondAgentId: string;
  cleanup(): Promise<void>;
}

async function seedViewedTimelineScenario(
  options: { firstAgentModel?: string } = {},
): Promise<ViewedTimelineScenario> {
  const workspace = await seedWorkspace({ repoPrefix: "viewed-timelines-" });
  const createAgent = (title: string, model = "ten-second-stream") =>
    workspace.client.createAgent({
      provider: "mock",
      cwd: workspace.repoPath,
      workspaceId: workspace.workspaceId,
      title,
      modeId: "load-test",
      model,
    });
  const [firstAgent, secondAgent] = await Promise.all([
    createAgent("First viewed chat", options.firstAgentModel),
    createAgent("Second viewed chat"),
  ]);
  return {
    client: workspace.client,
    workspaceId: workspace.workspaceId,
    firstAgentId: firstAgent.id,
    secondAgentId: secondAgent.id,
    cleanup: workspace.cleanup,
  };
}

async function openAgent(page: Page, scenario: ViewedTimelineScenario, agentId: string) {
  await page.goto(buildHostAgentDetailRoute(getServerId(), agentId, scenario.workspaceId));
  await page.waitForURL(
    (url) => url.pathname.includes("/workspace/") && !url.searchParams.has("open"),
  );
  await waitForWorkspaceTabsVisible(page);
}

async function selectAgent(page: Page, title: string) {
  await page.getByRole("button", { name: title, exact: true }).click();
}

async function enableMoveTabShortcut(page: Page) {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "platform", { get: () => "MacIntel" });
  });
}

async function moveActiveTabRight(page: Page) {
  await page.keyboard.press("Meta+Alt+Shift+ArrowRight");
}

async function commitMessage(scenario: ViewedTimelineScenario, agentId: string, prompt: string) {
  await scenario.client.sendAgentMessage(agentId, prompt);
  const finish = await scenario.client.waitForFinish(agentId, 30_000);
  expect(finish.status).toBe("idle");
}

async function startVisibleTurn(
  page: Page,
  scenario: ViewedTimelineScenario,
  prompt: string,
): Promise<void> {
  await scenario.client.sendAgentMessage(scenario.firstAgentId, prompt);
  await expect(page.getByText(prompt, { exact: true })).toBeVisible();
  await expectInlineWorkingIndicator(page);
}

async function expectAgentConsistentlyIdle(page: Page, title: string): Promise<void> {
  const tab = page.getByRole("button", { name: title, exact: true });
  await expect(tab.locator('[data-status-bucket="running"]')).toHaveCount(0);
  await expectAgentIdle(page);
  await expect(page.getByTestId("turn-working-indicator")).toHaveCount(0);
  await expectTurnCopyButton(page);
}

async function delayActiveDaemonPongs(page: Page, port: string) {
  let deliveredPongs = 0;
  let inFlightPings = 0;
  const delayedPongs = new Set<ReturnType<typeof setTimeout>>();
  await page.routeWebSocket(
    (url) => url.hostname === "localhost" && url.port === port,
    (socket) => {
      const server = socket.connectToServer();
      socket.onMessage((message) => {
        if (typeof message === "string" && JSON.parse(message).type === "ping") inFlightPings += 1;
        server.send(message);
      });
      server.onMessage((message) => {
        if (typeof message === "string" && JSON.parse(message).type === "pong") {
          const timer = setTimeout(() => {
            delayedPongs.delete(timer);
            socket.send(message);
            deliveredPongs += 1;
            inFlightPings -= 1;
          }, 1_000);
          delayedPongs.add(timer);
        } else {
          socket.send(message);
        }
      });
    },
  );
  return {
    delivered: () => deliveredPongs,
    settled: () => inFlightPings === 0 && delayedPongs.size === 0,
    dispose: () => {
      for (const timer of delayedPongs) clearTimeout(timer);
    },
  };
}

async function readActiveLivenessRtt(page: Page): Promise<number> {
  return page.evaluate((serverId) => {
    const runtime = Reflect.get(globalThis, "__gravityHostRuntimeStore") as {
      getClient(id: string): { getLastLivenessRttMs(): number | null } | null;
    };
    return runtime.getClient(serverId)?.getLastLivenessRttMs() ?? 0;
  }, getServerId());
}

async function readHostConnection(page: Page) {
  return page.evaluate((serverId) => {
    const runtime = Reflect.get(globalThis, "__gravityHostRuntimeStore") as {
      getSnapshot(id: string): {
        clientGeneration: number;
        connectionStatus: string;
        activeConnectionId: string;
      };
    };
    const snapshot = runtime.getSnapshot(serverId);
    return {
      generation: snapshot.clientGeneration,
      status: snapshot.connectionStatus,
      connection: snapshot.activeConnectionId,
    };
  }, getServerId());
}

async function settleHostProbeCycle(page: Page): Promise<void> {
  await page.evaluate(async (serverId) => {
    const runtime = Reflect.get(globalThis, "__gravityHostRuntimeStore") as {
      runProbeCycleNow(id: string): Promise<void>;
    };
    // Joins any in-flight cycle through its final replacement handshake.
    await runtime.runProbeCycleNow(serverId);
  }, getServerId());
}

async function observeContinuousHostConnection(page: Page) {
  const observation = await page.evaluateHandle((serverId) => {
    const runtime = Reflect.get(globalThis, "__gravityHostRuntimeStore") as {
      getSnapshot(id: string): { connectionStatus: string; client: unknown } | null;
      subscribe(id: string, listener: () => void): () => void;
    };
    const connected: boolean[] = [];
    const record = () => {
      const snapshot = runtime.getSnapshot(serverId);
      connected.push(snapshot?.connectionStatus === "online" && snapshot.client !== null);
    };
    record();
    const unsubscribe = runtime.subscribe(serverId, record);
    return {
      stop() {
        unsubscribe();
        return connected;
      },
    };
  }, getServerId());
  let stopped: Promise<boolean[]> | null = null;
  return {
    stop() {
      stopped ??= observation
        .evaluate((recorder) => recorder.stop())
        .finally(() => observation.dispose());
      return stopped;
    },
  };
}

async function advanceToOnlineReplacement(
  page: Page,
  delayedPongs: Awaited<ReturnType<typeof delayActiveDaemonPongs>>,
  beforeGeneration: number,
) {
  // Advance scheduling, not the sockets: settle real heartbeat and probe replies
  // between hops, including the replacement handshake, without altering production timers.
  for (let step = 0; step < 60; step += 1) {
    if ((await readHostConnection(page)).generation !== beforeGeneration) break;
    await expect.poll(delayedPongs.settled, { timeout: 10_000 }).toBe(true);
    await settleHostProbeCycle(page);
    const pongsBefore = delayedPongs.delivered();
    await page.clock.fastForward(10_000);
    await expect
      .poll(
        async () =>
          (await readHostConnection(page)).generation !== beforeGeneration ||
          delayedPongs.delivered() > pongsBefore,
        { timeout: 10_000 },
      )
      .toBe(true);
    await settleHostProbeCycle(page);
  }
}

test.describe("Viewed agent timelines", () => {
  test("an online connection replacement keeps every open chat synchronized", async ({
    page,
  }, testInfo) => {
    test.setTimeout(180_000);
    await page.clock.install();
    const port = getE2EDaemonPort();
    const delayedEndpoint = `localhost:${port}`;
    const fasterEndpoint = `127.0.0.1:${port}`;
    const delayedPongs = await delayActiveDaemonPongs(page, port);
    const subscriptions = observeTimelineSubscriptions(page);
    const scenario = await seedViewedTimelineScenario();
    let connectionObservation:
      | Awaited<ReturnType<typeof observeContinuousHostConnection>>
      | undefined;
    try {
      await commitMessage(scenario, scenario.firstAgentId, "BEFORE_CONNECTION_REPLACEMENT");
      await openAgent(page, scenario, scenario.firstAgentId);
      await selectAgent(page, "Second viewed chat");
      await selectAgent(page, "First viewed chat");
      await subscriptions.waitForSubscribedAgents([scenario.firstAgentId, scenario.secondAgentId]);
      await expectReconnectingToastGone(page);
      // The adaptive selector needs an RTT from the active socket, not only its startup probe.
      await expect.poll(delayedPongs.delivered, { timeout: 30_000 }).toBeGreaterThan(1);
      await expect
        .poll(() => readActiveLivenessRtt(page), { timeout: 30_000 })
        .toBeGreaterThanOrEqual(800);

      // Add another real route to the same daemon. Delaying only the active route's real
      // pong frames gives the ordinary adaptive selector three consistently faster probes.
      // No host state is forced offline and no client or timeline owner is replaced by the test.
      connectionObservation = await observeContinuousHostConnection(page);
      const beforeGeneration = await page.evaluate(
        async ({ serverId, endpoint, activeEndpoint }) => {
          const runtime = Reflect.get(globalThis, "__gravityHostRuntimeStore") as {
            getSnapshot(id: string): {
              clientGeneration: number;
              connectionStatus: string;
              activeConnectionId: string;
            };
            upsertDirectConnection(input: { serverId: string; endpoint: string }): Promise<unknown>;
          };
          const before = runtime.getSnapshot(serverId);
          if (
            before.connectionStatus !== "online" ||
            before.activeConnectionId !== `direct:${activeEndpoint}`
          ) {
            throw new Error("Expected the initial real connection to be online");
          }
          await runtime.upsertDirectConnection({ serverId, endpoint });
          return before.clientGeneration;
        },
        { serverId: getServerId(), endpoint: fasterEndpoint, activeEndpoint: delayedEndpoint },
      );
      subscriptions.reset();
      await advanceToOnlineReplacement(page, delayedPongs, beforeGeneration);
      await expect
        .poll(() => readHostConnection(page), { timeout: 3_000 })
        .toEqual({
          generation: beforeGeneration + 1,
          status: "online",
          connection: `direct:${fasterEndpoint}`,
        });
      expect(await connectionObservation.stop()).not.toContain(false);
      await expectReconnectingToastGone(page, { timeout: 3_000 });
      await page.screenshot({
        path: testInfo.outputPath("after-online-connection-replacement.png"),
      });
      await subscriptions.waitForSubscribedAgents([scenario.firstAgentId], { match: "includes" });
      await commitMessage(scenario, scenario.firstAgentId, "FIRST_CHAT_AFTER_REPLACEMENT");
      await expect(page.getByText("FIRST_CHAT_AFTER_REPLACEMENT", { exact: true })).toBeVisible();
      await commitMessage(scenario, scenario.secondAgentId, "SECOND_CHAT_WHILE_HIDDEN");
      await selectAgent(page, "Second viewed chat");
      await expectReconnectingToastGone(page, { timeout: 3_000 });
      await expect(page.getByText("SECOND_CHAT_WHILE_HIDDEN", { exact: true })).toBeVisible();
      await subscriptions.waitForSubscribedAgents([scenario.firstAgentId, scenario.secondAgentId], {
        match: "includes",
      });
      await commitMessage(scenario, scenario.secondAgentId, "SECOND_CHAT_AFTER_REPLACEMENT");
      await expect(page.getByText("SECOND_CHAT_AFTER_REPLACEMENT", { exact: true })).toBeVisible();
      await page.screenshot({ path: testInfo.outputPath("both-chats-synchronized.png") });
    } finally {
      try {
        await connectionObservation?.stop();
      } finally {
        delayedPongs.dispose();
        await scenario.cleanup();
      }
    }
  });

  test("a turn that finishes while hidden reopens with consistently idle chrome", async ({
    page,
  }) => {
    test.setTimeout(150_000);
    const subscriptions = observeTimelineSubscriptions(page);
    const scenario = await seedViewedTimelineScenario({ firstAgentModel: "one-minute-stream" });
    try {
      await openAgent(page, scenario, scenario.firstAgentId);
      await startVisibleTurn(page, scenario, "Finish after this chat becomes hidden.");
      await selectAgent(page, "Second viewed chat");
      await subscriptions.waitForSubscribedAgents([scenario.firstAgentId, scenario.secondAgentId]);
      const finish = await scenario.client.waitForFinish(scenario.firstAgentId, 90_000);
      expect(finish.status).toBe("idle");

      await selectAgent(page, "First viewed chat");
      await expectAgentConsistentlyIdle(page, "First viewed chat");
    } finally {
      await scenario.cleanup();
    }
  });

  test("a hidden hot chat stays current", async ({ page }) => {
    test.setTimeout(60_000);
    const subscriptions = observeTimelineSubscriptions(page);
    const scenario = await seedViewedTimelineScenario();
    try {
      await openAgent(page, scenario, scenario.firstAgentId);
      await selectAgent(page, "Second viewed chat");
      await subscriptions.waitForSubscribedAgents([scenario.firstAgentId, scenario.secondAgentId]);
      await commitMessage(
        scenario,
        scenario.firstAgentId,
        "Committed while the first chat is hidden.",
      );
      await expect(
        page.getByText("Committed while the first chat is hidden.", { exact: true }),
      ).toHaveCount(0);
      await selectAgent(page, "First viewed chat");
      await expect(
        page.getByText("Committed while the first chat is hidden.", { exact: true }),
      ).toBeVisible();
      await expect(page.getByText("(end of synthetic stream)", { exact: true })).toBeVisible();
    } finally {
      await scenario.cleanup();
    }
  });

  test("two visible split chats both stay current", async ({ page }) => {
    const scenario = await seedViewedTimelineScenario();
    try {
      await enableMoveTabShortcut(page);
      await openAgent(page, scenario, scenario.firstAgentId);
      await runWorkspaceActionFromCommandCenter(page, "Split pane right");
      await selectAgent(page, "Second viewed chat");
      await moveActiveTabRight(page);
      await expect(
        page.getByRole("button", { name: "First viewed chat", exact: true }),
      ).toBeVisible();
      await expect(
        page.getByRole("button", { name: "Second viewed chat", exact: true }),
      ).toBeVisible();
      await expect(page.getByRole("textbox", { name: "Message agent..." })).toHaveCount(2);
      await commitMessage(scenario, scenario.firstAgentId, "First visible pane update.");
      await expect(page.getByText("First visible pane update.", { exact: true })).toBeVisible();
      await expect(
        page.getByRole("button", { name: "Second viewed chat", exact: true }),
      ).toBeVisible();
    } finally {
      await scenario.cleanup();
    }
  });

  test("a visible chat catches up after reconnecting", async ({ page }) => {
    const gate = await installDaemonWebSocketGate(page);
    const scenario = await seedViewedTimelineScenario();
    try {
      await openAgent(page, scenario, scenario.firstAgentId);
      await expect(page.getByRole("button", { name: "First viewed chat" })).toHaveAttribute(
        "aria-selected",
        "true",
      );
      await gate.drop();
      await gate.waitForBlockedConnection();
      await commitMessage(scenario, scenario.firstAgentId, "Committed while the chat reconnects.");
      await expect(
        page.getByText("Committed while the chat reconnects.", { exact: true }),
      ).toHaveCount(0);
      // Hold the first authoritative catch-up response so the assertion observes
      // the reconnect boundary instead of racing a socket that has not reopened yet.
      gate.holdNextServerMessage("fetch_agent_timeline_response");
      gate.restore();
      await gate.waitForHeldServerMessage("fetch_agent_timeline_response");
      gate.releaseHeldServerMessage("fetch_agent_timeline_response");
      await expectReconnectingToastGone(page);
      const recoveredMessage = page.getByText("Committed while the chat reconnects.", {
        exact: true,
      });
      await expect(recoveredMessage).toHaveCount(1);
      await expect(recoveredMessage).toBeVisible();
    } finally {
      gate.restore();
      await scenario.cleanup();
    }
  });

  test("preserves reconnecting toast through retained tab switches", async ({ page }) => {
    const gate = await installDaemonWebSocketGate(page);
    const scenario = await seedViewedTimelineScenario();
    try {
      await openAgent(page, scenario, scenario.firstAgentId);
      await selectAgent(page, "Second viewed chat");
      await expect(page.getByRole("textbox", { name: "Message agent..." })).toBeVisible();
      await selectAgent(page, "First viewed chat");
      await gate.drop();
      await gate.waitForBlockedConnection();
      await expectReconnectingToastVisible(page);

      await selectAgent(page, "Second viewed chat");
      await expectReconnectingToastVisible(page, { timeout: 500 });
    } finally {
      gate.restore();
      await scenario.cleanup();
    }
  });
});
