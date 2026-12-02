import { Session } from "node:inspector/promises";
import { expect, test } from "vitest";
import { createGravityApi } from "@gravity/client";
import { DaemonClient } from "@gravity/client/internal/daemon-client";
import { PluginRegistry } from "./registry";

function registry() {
  const client = new DaemonClient({ url: "ws://127.0.0.1:1/ws", clientId: "plugin-lifetime-test" });
  const released: string[] = [];
  const plugins = new PluginRegistry({
    version: "0.8.0",
    createRuntime: (installation) => {
      const api = createGravityApi(client);
      return {
        gravity: {
          ...api,
          dispose: async () => {
            released.push(installation.id);
            await api.dispose();
          },
        },
        rpc: async () => {
          throw new Error("Unexpected plugin RPC");
        },
        openSurface: () => {},
        openSettings: () => {},
        openPanel: () => {},
        addComposerPill: () => ({ update() {}, remove() {} }),
        addHeaderButton: () => ({ update() {}, remove() {} }),
      };
    },
  });
  return { client, released, plugins };
}

function catalog(id: string, body: string) {
  return {
    id,
    requirements: { gravity: ">=0.8.0" },
    clientBundle: `(function() { return { default: function(plugin) { ${body} } }; })`,
  };
}

test("failed plugin initialization disposes its API scope", async () => {
  const h = registry();
  h.plugins.installCatalog("host", [catalog("failed", 'throw new Error("setup failed");')], {
    client: h.client,
  });
  await expect.poll(() => h.released).toEqual(["failed"]);
  expect(h.plugins.getSnapshot()).toEqual([]);
});

test("unloading releases the API even when plugin cleanup throws, preserving another plugin", async () => {
  const h = registry();
  const failing = catalog("failing", 'return function() { throw new Error("cleanup failed"); };');
  const surviving = catalog("surviving", "return function() {};");
  h.plugins.installCatalog("host", [failing, surviving], { client: h.client });
  h.plugins.installCatalog("host", [surviving], { client: h.client });
  await expect.poll(() => h.released).toEqual(["failing"]);
  expect(h.plugins.getSnapshot().map((plugin) => plugin.id)).toEqual(["surviving"]);
  h.plugins.removeHost("host");
  await expect.poll(() => h.released).toEqual(["failing", "surviving"]);
});

test("an invalid async client entry is disposed and its rejected continuation is observed", async () => {
  const h = registry();
  h.plugins.installCatalog(
    "host",
    [catalog("async-entry", 'return Promise.reject(new Error("asynchronous setup failed"));')],
    { client: h.client },
  );
  await expect.poll(() => h.released).toEqual(["async-entry"]);
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(h.plugins.getSnapshot()).toEqual([]);
});

test("reloading a plugin releases the previous installation", async () => {
  const h = registry();
  const options = { client: h.client };
  const entry = catalog("reloaded", "return function() {};");
  h.plugins.installCatalog("host", [entry], options);
  const previous = new WeakRef(h.plugins.getSnapshot()[0]!.lifetime);

  h.plugins.installCatalog("host", [entry], { ...options, replacePluginId: entry.id });
  expect(h.plugins.getSnapshot()[0]?.lifetime).not.toBe(previous.deref());

  const inspector = new Session();
  inspector.connect();
  try {
    await new Promise<void>((resolve) => setImmediate(resolve));
    await inspector.post("HeapProfiler.collectGarbage");
    expect(previous.deref() === undefined).toBe(true);
    expect(h.plugins.getSnapshot()).toHaveLength(1);
  } finally {
    inspector.disconnect();
    h.plugins.removeHost("host");
  }
});
