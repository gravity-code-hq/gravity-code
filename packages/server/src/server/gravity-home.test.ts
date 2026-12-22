import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, test } from "vitest";

import { resolveGravityHome } from "./gravity-home.js";
describe("resolveGravityHome", () => {
  test.each([
    ["unset", {}],
    ["empty", { GRAVITY_HOME: "" }],
    ["whitespace", { GRAVITY_HOME: " \t\n " }],
  ])("uses the default home when GRAVITY_HOME is %s", (_label, env) => {
    expect(resolveGravityHome(env)).toBe(path.join(homedir(), ".gravity"));
  });

  test("resolves an explicit relative GRAVITY_HOME against the working directory", () => {
    expect(resolveGravityHome({ GRAVITY_HOME: "." })).toBe(process.cwd());
  });

  test("resolves GRAVITY_HOME without creating it", () => {
    const parent = mkdtempSync(path.join(tmpdir(), "gravity-home-parent-"));
    const gravityHome = path.join(parent, "home");
    try {
      expect(resolveGravityHome({ GRAVITY_HOME: gravityHome })).toBe(gravityHome);
      expect(existsSync(gravityHome)).toBe(false);
    } finally {
      rmSync(parent, { recursive: true, force: true });
    }
  });
});
