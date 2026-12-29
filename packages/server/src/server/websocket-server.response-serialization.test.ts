import { afterEach, beforeEach, expect, test } from "vitest";
import type { AgentSlashCommand } from "./agent/agent-sdk-types.js";
import { createTestAgentClients } from "./test-utils/fake-agent-client.js";
import {
  createTestGravityDaemon,
  DaemonClient,
  type TestGravityDaemon,
} from "./test-utils/index.js";

// What V8 throws when a message outgrows its maximum string length, without allocating 512 MB.
function toJSON(): never {
  throw new RangeError("Invalid string length");
}

let daemon: TestGravityDaemon;
let client: DaemonClient;

beforeEach(async () => {
  const agentClients = createTestAgentClients();
  const unserializableCommand: AgentSlashCommand & { toJSON(): never } = {
    name: "oversized",
    description: "",
    argumentHint: "",
    toJSON,
  };
  agentClients.codex.listCommands = async () => [unserializableCommand];
  daemon = await createTestGravityDaemon({ agentClients });
  client = new DaemonClient({ url: `ws://127.0.0.1:${daemon.port}/ws` });
  await client.connect();
});

afterEach(async () => {
  await client.close();
  await daemon.close();
});

test("answers a request whose response cannot be serialized with a structured rpc_error", async () => {
  await expect(
    client.listCommands({
      agentId: "draft",
      draftConfig: { provider: "codex", cwd: daemon.gravityHome, model: "test-model" },
    }),
  ).rejects.toMatchObject({
    name: "DaemonRpcError",
    code: "response_serialization_failed",
    requestType: "list_commands_request",
  });
});
