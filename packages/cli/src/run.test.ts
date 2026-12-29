import { spawn } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { createCliParseArgv } from "./run";
import { findMacDesktopApp } from "./commands/open";
import { runGravityCli } from "../tests/helpers/test-daemon.js";

const runModuleUrl = new URL("./run.ts", import.meta.url).href;
// Runs the CLI in a child process whose stdout pipe has no reader, as when the
// program that launched it has already closed its end.
async function runCliWithClosedStdout(
  argv: string[],
): Promise<{ code: number | null; stderr: string }> {
  const script = `
    const { runCli } = await import(${JSON.stringify(runModuleUrl)});
    process.exitCode = await runCli(${JSON.stringify(argv)});
    await new Promise((resolve) => setTimeout(resolve, 100));
    process.stderr.write("still running\\n");
  `;
  const child = spawn(process.execPath, ["--import", "tsx", "--input-type=module", "-e", script], {
    cwd: path.dirname(fileURLToPath(import.meta.url)),
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout.destroy();
  let stderr = "";
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk: string) => {
    stderr += chunk;
  });
  const code = await new Promise<number | null>((resolve) => child.on("close", resolve));
  return { code, stderr };
}

describe("runCli", () => {
  it("opens the exact bundled Gravity app and resolves the terminal's current folder", () => {
    const root = mkdtempSync(path.join(tmpdir(), "gravity-launch-"));
    const bundledApp = path.join(root, "Custom Apps", "Gravity.app");
    const project = path.join(root, "my project");
    mkdirSync(bundledApp, { recursive: true });
    mkdirSync(project);
    try {
      expect(findMacDesktopApp({ homeDir: root, bundledApp })).toBe(bundledApp);
      expect(
        createCliParseArgv({ argv: ["."], cwd: project, nodeArgv: ["node", "gravity"] }),
      ).toEqual({
        kind: "open-project",
        resolvedPath: project,
      });
      expect(
        findMacDesktopApp({ homeDir: root, bundledApp: path.join(root, "missing.app") }),
      ).toBeNull();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
  it("defaults an empty CLI invocation to onboard", () => {
    expect(
      createCliParseArgv({
        argv: [],
        cwd: process.cwd(),
        nodeArgv: ["node", "gravity"],
      }),
    ).toEqual(["node", "gravity", "onboard"]);
  });

  it("routes explicit root relay flags to onboard", () => {
    expect(
      createCliParseArgv({
        argv: ["--relay"],
        cwd: process.cwd(),
        nodeArgv: ["node", "gravity"],
      }),
    ).toEqual(["node", "gravity", "onboard", "--relay"]);
    expect(
      createCliParseArgv({
        argv: ["--no-relay"],
        cwd: process.cwd(),
        nodeArgv: ["node", "gravity"],
      }),
    ).toEqual(["node", "gravity", "onboard", "--no-relay"]);
  });

  it("preserves known CLI command argv", () => {
    expect(
      createCliParseArgv({
        argv: ["daemon", "set-password"],
        cwd: process.cwd(),
        nodeArgv: ["node", "gravity"],
      }),
    ).toEqual(["node", "gravity", "daemon", "set-password"]);
  });

  it("preserves the hooks command argv", () => {
    expect(
      createCliParseArgv({
        argv: ["hooks", "claude", "UserPromptSubmit"],
        cwd: process.cwd(),
        nodeArgv: ["node", "gravity"],
      }),
    ).toEqual(["node", "gravity", "hooks", "claude", "UserPromptSubmit"]);
  });

  it("finishes the command quietly when stdout is closed before it writes its output", async () => {
    const home = mkdtempSync(path.join(tmpdir(), "gravity-cli-closed-stdout-"));

    try {
      const result = await runCliWithClosedStdout(["daemon", "status", "--json", "--home", home]);

      expect(result.stderr).toBe("still running\n");
      expect(result.code).toBe(0);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  }, 30_000);

  it.each([
    ["empty", ""],
    ["whitespace", "   "],
  ])(
    "leaves the working directory alone when GRAVITY_HOME is %s",
    async (_label, gravityHome) => {
      const root = mkdtempSync(path.join(tmpdir(), "gravity-cli-blank-home-"));
      const userHome = path.join(root, "user");
      const workingDirectory = path.join(root, "project");
      mkdirSync(userHome);
      mkdirSync(workingDirectory);
      chmodSync(workingDirectory, 0o755);

      try {
        // The client ID is written before the connection attempt, so no daemon is needed.
        // The helper also uses `gravityHome` as the child's HOME.
        const result = await runGravityCli(
          { gravityHome: userHome, workDir: workingDirectory },
          ["ls", "--host", "127.0.0.1:1"],
          { env: { GRAVITY_HOME: gravityHome }, timeout: 25_000 },
        );

        expect(existsSync(path.join(userHome, ".gravity", "cli-client-id")), result.stderr).toBe(
          true,
        );
        expect(readdirSync(workingDirectory)).toEqual([]);
        if (process.platform !== "win32") {
          expect(statSync(workingDirectory).mode & 0o777).toBe(0o755);
        }
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    },
    30_000,
  );

  it("classifies existing unknown directories as open-project invocations", () => {
    const root = mkdtempSync(path.join(tmpdir(), "gravity-cli-run-"));
    const project = path.join(root, "repository");
    mkdirSync(project);

    try {
      expect(
        createCliParseArgv({
          argv: ["repository"],
          cwd: root,
          nodeArgv: ["node", "gravity"],
        }),
      ).toEqual({
        kind: "open-project",
        resolvedPath: project,
      });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
