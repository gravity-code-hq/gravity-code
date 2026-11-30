import { describe, test, expect } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { DaemonClient } from "../test-utils/daemon-client.js";
import { execFileSync } from "node:child_process";
import { createDaemonTestContext } from "../test-utils/index.js";

function isBinaryInstalled(binary: string): boolean {
  try {
    const out = execFileSync("which", [binary], { encoding: "utf8" }).trim();
    return out.length > 0;
  } catch {
    return false;
  }
}

const hasCodex = isBinaryInstalled("codex");
const hasOpenCode = isBinaryInstalled("opencode");

describe("daemon E2E", () => {
  describe("listProviderModels", () => {
    test.runIf(hasCodex)(
      "returns model list for Codex provider",
      async () => {
        const ctx = await createDaemonTestContext();
        try {
          // List models for Codex provider - no agent needed
          const result = await ctx.client.listProviderModels("codex");

          // Verify response structure
          expect(result.provider).toBe("codex");
          expect(result.error).toBeNull();
          expect(result.fetchedAt).toBeTruthy();

          // Should return at least one model
          expect(result.models).toBeTruthy();
          expect(result.models.length).toBeGreaterThan(0);

          // Verify model structure
          const model = result.models[0];
          expect(model.provider).toBe("codex");
          expect(model.id).toBeTruthy();
          expect(model.label).toBeTruthy();
        } finally {
          await ctx.cleanup();
        }
      },
      60000, // 1 minute timeout
    );

    test("returns model list for Claude provider", async () => {
      const ctx = await createDaemonTestContext();
      try {
        // List models for Claude provider - no agent needed
        const result = await ctx.client.listProviderModels("claude");

        // Verify response structure
        expect(result.provider).toBe("claude");
        expect(result.error).toBeNull();
        expect(result.fetchedAt).toBeTruthy();

        // Should return at least one model
        expect(result.models).toBeTruthy();
        expect(result.models.length).toBeGreaterThan(0);

        // Verify model structure
        const model = result.models[0];
        expect(model.provider).toBe("claude");
        expect(model.id).toBeTruthy();
        expect(model.label).toBeTruthy();
      } finally {
        await ctx.cleanup();
      }
    }, 180000);

    test.runIf(hasOpenCode)(
      "returns model list for OpenCode provider",
      async () => {
        const ctx = await createDaemonTestContext();
        try {
          const result = await ctx.client.listProviderModels("opencode");

          expect(result.provider).toBe("opencode");
          expect(result.error).toBeNull();
          expect(result.fetchedAt).toBeTruthy();

          expect(result.models).toBeTruthy();
          expect(result.models.length).toBeGreaterThan(0);

          const model = result.models[0];
          expect(model.provider).toBe("opencode");
          expect(model.id).toBeTruthy();
          expect(model.label).toBeTruthy();
        } finally {
          await ctx.cleanup();
        }
      },
      60000,
    );
  });
});

// Saves a chat with a thinking level the fixture rejects after load, then restarts the daemon.
async function withRestartedThinkingChat(
  { loadModel, savedMode }: { loadModel: string; savedMode?: string },
  run: (client: DaemonClient, agentId: string) => Promise<void>,
): Promise<void> {
  const root = await mkdtemp(path.join(os.tmpdir(), "gravity-acp-thinking-resume-"));
  const options = {
    gravityHomeRoot: root,
    staticDir: path.join(root, "static"),
    cleanup: false,
    mcpEnabled: false,
    pluginsEnabled: false,
    providerOverrides: {
      "thinking-fixture": {
        extends: "acp" as const,
        label: "Thinking fixture",
        env: {
          ACP_TEST_LOAD_MODEL: loadModel,
          ACP_TEST_SAVED_MODE: savedMode ?? "",
        },
        command: [
          process.execPath,
          path.join(import.meta.dirname, "acp-thinking-resume-fixture.cjs"),
        ],
      },
    },
  };
  try {
    const first = await createDaemonTestContext(options);
    let agentId: string;
    try {
      const agent = await first.client.createAgent({
        provider: "thinking-fixture",
        cwd: root,
        model: "second-model",
        modeId: savedMode,
        thinkingOptionId: "max",
      });
      agentId = agent.id;
      expect(agent.thinkingOptionId).toBe("max");
      await first.client.sendMessage(agentId, "Save this conversation");
      expect((await first.client.waitForFinish(agentId, 10_000)).status).toBe("idle");
    } finally {
      await first.cleanup();
    }

    const restarted = await createDaemonTestContext(options);
    try {
      await run(restarted.client, agentId);
    } finally {
      await restarted.cleanup();
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

test.each([
  { scenario: "the saved model loaded", loadModel: "second-model", savedMode: undefined },
  { scenario: "the saved model restored", loadModel: "startup-model", savedMode: undefined },
  { scenario: "the saved mode restored", loadModel: "second-model", savedMode: "plan" },
])(
  "reopens an ACP chat with a rejected saved thinking level with $scenario",
  async ({ loadModel, savedMode }) => {
    await withRestartedThinkingChat({ loadModel, savedMode }, async (client, agentId) => {
      const timeline = await client.fetchAgentTimeline(agentId, { limit: 40 });
      expect(timeline.entries.map(({ item }) => item)).toContainEqual(
        expect.objectContaining({
          type: "assistant_message",
          text: "Response from the saved session",
        }),
      );
      expect((await client.fetchAgent(agentId))?.agent.runtimeInfo?.thinkingOptionId).toBe("high");

      // Interactive writes still surface a provider rejection.
      await expect(client.setAgentThinkingOption(agentId, "max")).rejects.toThrow("Invalid params");
      await client.setAgentThinkingOption(agentId, "low");
      expect((await client.fetchAgent(agentId))?.agent).toMatchObject({
        thinkingOptionId: "low",
        runtimeInfo: { thinkingOptionId: "low" },
      });
    });
  },
  60_000,
);

// The provider answers both live switches below with `high`. Publishing that value on an open
// chat belongs to #10336, so the picker keeps the level it had.
test("keeps the thinking level of a reopened ACP chat through live mode and model switches", async () => {
  await withRestartedThinkingChat(
    { loadModel: "second-model", savedMode: "plan" },
    async (client, agentId) => {
      await client.setAgentThinkingOption(agentId, "low");

      await client.setAgentMode(agentId, "agent");
      await client.setAgentMode(agentId, "plan");
      expect((await client.fetchAgent(agentId))?.agent).toMatchObject({
        thinkingOptionId: "low",
        runtimeInfo: { modeId: "plan", thinkingOptionId: "low" },
      });

      await client.setAgentModel(agentId, "startup-model");
      await client.setAgentModel(agentId, "second-model");
      expect((await client.fetchAgent(agentId))?.agent).toMatchObject({
        thinkingOptionId: "low",
        runtimeInfo: { model: "second-model", thinkingOptionId: "low" },
      });
    },
  );
}, 60_000);
