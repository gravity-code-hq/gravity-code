import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, expect, onTestFinished, test, vi } from "vitest";
import { enableCompileCache, flushCompileCacheAfterReady } from "./compile-cache.js";

afterEach(() => {
  vi.useRealTimers();
});

async function createHome(): Promise<string> {
  const home = await mkdtemp(path.join(tmpdir(), "gravity-compile-cache-"));
  onTestFinished(() => rm(home, { recursive: true, force: true }));
  return home;
}

test("turns the cache on under an existing Gravity home", async () => {
  const home = await createHome();
  const directories: Array<string | undefined> = [];

  enableCompileCache(
    { GRAVITY_HOME: home },
    { enableCompileCache: (directory) => directories.push(directory) },
    { platform: "linux" },
  );

  expect(directories).toEqual([path.join(home, "cache", "compile")]);
});

test("does not turn the cache on for a Gravity home that does not exist yet", async () => {
  const home = path.join(await createHome(), "home");
  let enabled = false;

  enableCompileCache(
    { GRAVITY_HOME: home },
    {
      enableCompileCache: () => {
        enabled = true;
      },
    },
    { platform: "linux" },
  );

  expect(enabled).toBe(false);
});

test("leaves the cache off on Windows and schedules no write", async () => {
  const home = await createHome();
  vi.useFakeTimers();
  let enabled = false;
  const runtime = {
    enableCompileCache: () => {
      enabled = true;
      return { status: 1 };
    },
    flushCompileCache: () => {},
  };

  enableCompileCache({ GRAVITY_HOME: home }, runtime, { platform: "win32" });
  flushCompileCacheAfterReady(runtime, { platform: "win32" });

  expect(enabled).toBe(false);
  expect(vi.getTimerCount()).toBe(0);
});

test("starts on a Node without a compile cache", async () => {
  const home = await createHome();
  await mkdir(path.join(home, "cache"));
  vi.useFakeTimers();

  enableCompileCache({ GRAVITY_HOME: home }, {}, { platform: "linux" });
  flushCompileCacheAfterReady({}, { platform: "linux" });

  expect(() => vi.runAllTimers()).not.toThrow();
});

test("flushes once the daemon has had time to serve its first requests, not at ready", () => {
  vi.useFakeTimers();
  let flushes = 0;

  const runtime = {
    flushCompileCache: () => {
      flushes += 1;
    },
  };

  flushCompileCacheAfterReady(runtime, { platform: "linux" });

  vi.advanceTimersByTime(5_000);
  expect(flushes).toBe(0);
  vi.advanceTimersByTime(5_000);
  expect(flushes).toBe(1);
});

test("keeps running when the flush fails", () => {
  vi.useFakeTimers();

  const runtime = {
    flushCompileCache: () => {
      throw new Error("disk full");
    },
  };

  flushCompileCacheAfterReady(runtime, { platform: "linux" });

  expect(() => vi.runAllTimers()).not.toThrow();
});
