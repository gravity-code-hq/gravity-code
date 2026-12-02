import { test, expect } from "vitest";
import { selectDaemonTarget, describeDaemonTarget } from "./daemon-target.js";
import { buildDaemonConnectionCommandError } from "./client.js";

test("explicit selectors win over both environment selectors", () => {
  const env = { GRAVITY_HOME: "/tmp/a", GRAVITY_HOST: "unused:12345" };
  expect(selectDaemonTarget({ home: "/tmp/b" }, env)).toEqual({ kind: "instance", home: "/tmp/b" });
  expect(selectDaemonTarget({ host: "chosen:23456" }, env)).toEqual({
    kind: "endpoint",
    host: "chosen:23456",
  });
  expect(() => selectDaemonTarget({}, env)).toThrow();
  expect(() => selectDaemonTarget({ home: "/tmp/b", host: "chosen:23456" }, {})).toThrow();
});

test("local operations ignore routing environment but reject an explicit endpoint", () => {
  expect(
    selectDaemonTarget({}, { GRAVITY_HOME: "/tmp/b", GRAVITY_HOST: "unused:12345" }, true),
  ).toEqual({ kind: "instance", home: "/tmp/b" });
  expect(() => selectDaemonTarget({ host: "chosen:23456" }, {}, true)).toThrow();
});

test("endpoint descriptions redact pairing material and credentials", () => {
  expect(
    describeDaemonTarget({
      kind: "endpoint",
      host: "tcp://user:private@example.test:23456?password=secret",
    }),
  ).not.toMatch(/private|secret/);
  expect(
    describeDaemonTarget({ kind: "endpoint", host: "https://app.gravity.example/#offer=private" }),
  ).not.toContain("private");
});

test("TLS guidance keeps port 80 from the bare endpoint", () => {
  const result = buildDaemonConnectionCommandError({
    target: { kind: "endpoint", host: "example.test:80" },
    error: new Error("Unexpected server response: 400"),
  });
  expect(result.details).toContain("wss://example.test:80/ws");
});
