import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { expect, test } from "vitest";
import {
  compileCacheReadOf,
  compileCacheWriteOf,
} from "../../server/src/test-utils/compile-cache-report.js";
import { isPlatform } from "../../server/src/test-utils/platform.js";

const CLI_ENTRY = fileURLToPath(new URL("./index.ts", import.meta.url));
const TSX = pathToFileURL(createRequire(import.meta.url).resolve("tsx")).href;

function runCliVersion(gravityHome: string): string {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    GRAVITY_HOME: gravityHome,
    NODE_DEBUG_NATIVE: "COMPILE_CACHE",
  };
  delete env.NODE_COMPILE_CACHE;
  delete env.NODE_DISABLE_COMPILE_CACHE;
  const run = spawnSync(process.execPath, ["--import", TSX, CLI_ENTRY, "--version"], {
    env,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  expect(run.status, run.stderr).toBe(0);
  return run.stderr;
}

// Windows leaves the cache off.
test.skipIf(isPlatform("win32"))(
  "the CLI caches its command code under the Gravity home",
  async () => {
    const home = await mkdtemp(path.join(tmpdir(), "gravity-cli-compile-cache-"));
    try {
      const first = runCliVersion(home);
      const second = runCliVersion(home);

      expect(first).toMatch(compileCacheWriteOf("src/run.ts"));
      expect(second).toMatch(compileCacheReadOf("src/run.ts"));
      expect(existsSync(path.join(home, "cache", "compile"))).toBe(true);
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  },
  60_000,
);

test("the CLI does not create a Gravity home that does not exist yet", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "gravity-cli-compile-cache-"));
  try {
    const home = path.join(root, "home");

    runCliVersion(home);

    expect(existsSync(home)).toBe(false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}, 60_000);
