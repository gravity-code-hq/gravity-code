import { describe, expect, test } from "vitest";

import { isWebSocketSameOrigin } from "./websocket-server.js";

describe("isWebSocketSameOrigin", () => {
  test("accepts exact same-origin websocket upgrades", () => {
    expect(isWebSocketSameOrigin("http://localhost:6767", "localhost:6767")).toBe(true);
    expect(isWebSocketSameOrigin("https://gravity.example.com", "gravity.example.com")).toBe(true);
    expect(isWebSocketSameOrigin("http://evil.localhost:32775", "evil.localhost:32775")).toBe(true);
    expect(isWebSocketSameOrigin("http://127.0.0.2:32775", "127.0.0.2:32775")).toBe(true);
  });

  test("accepts canonical loopback aliases on the same port", () => {
    expect(isWebSocketSameOrigin("http://127.0.0.1:32775", "localhost:32775")).toBe(true);
    expect(isWebSocketSameOrigin("http://localhost:32775", "127.0.0.1:32775")).toBe(true);
    expect(isWebSocketSameOrigin("http://[::1]:32775", "localhost:32775")).toBe(true);
    expect(isWebSocketSameOrigin("http://[0:0:0:0:0:0:0:1]:32775", "localhost:32775")).toBe(true);
    expect(isWebSocketSameOrigin("http://localhost:32775", "[0:0:0:0:0:0:0:1]:32775")).toBe(true);
  });

  test("rejects loopback aliases on different ports", () => {
    expect(isWebSocketSameOrigin("http://127.0.0.1:32775", "localhost:6767")).toBe(false);
  });

  test("rejects non-loopback cross-origin upgrades", () => {
    expect(isWebSocketSameOrigin("http://evil.example:32775", "localhost:32775")).toBe(false);
    expect(isWebSocketSameOrigin("http://127.0.0.1:32775", "gravity.example.com:32775")).toBe(
      false,
    );
  });

  test("rejects .localhost subdomains as loopback aliases", () => {
    expect(isWebSocketSameOrigin("http://evil.localhost:32775", "localhost:32775")).toBe(false);
    expect(isWebSocketSameOrigin("http://evil.localhost:32775", "127.0.0.1:32775")).toBe(false);
    expect(isWebSocketSameOrigin("http://evil.localhost:32775", "[::1]:32775")).toBe(false);
    expect(isWebSocketSameOrigin("http://localhost:32775", "evil.localhost:32775")).toBe(false);
    expect(isWebSocketSameOrigin("http://sub1.localhost:32775", "sub2.localhost:32775")).toBe(
      false,
    );
  });

  test("rejects sibling 127.x.y.z addresses as loopback aliases", () => {
    expect(isWebSocketSameOrigin("http://127.0.0.2:32775", "localhost:32775")).toBe(false);
    expect(isWebSocketSameOrigin("http://127.0.0.2:32775", "127.0.0.1:32775")).toBe(false);
    expect(isWebSocketSameOrigin("http://127.0.0.2:32775", "[::1]:32775")).toBe(false);
    expect(isWebSocketSameOrigin("http://localhost:32775", "127.0.0.2:32775")).toBe(false);
    expect(isWebSocketSameOrigin("http://127.0.0.2:32775", "127.0.0.3:32775")).toBe(false);
  });
});
