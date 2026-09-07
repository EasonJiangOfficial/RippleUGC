import { beforeEach, expect, it, vi } from "vitest";

const options = vi.hoisted(() => [] as Record<string, unknown>[]);
vi.mock("ioredis", () => ({ default: class {
  constructor(value: Record<string, unknown>) { options.push(value); }
  async hgetall() { return {}; }
} }));

beforeEach(() => { options.length = 0; vi.resetModules(); });

it("bounds a heartbeat read even when Redis accepts a socket but never responds", async () => {
  const { readAllHeartbeats } = await import("@/lib/worker-heartbeat");
  await readAllHeartbeats();
  expect(options).toHaveLength(1);
  expect(options[0].commandTimeout).toEqual(expect.any(Number));
  expect(options[0].commandTimeout).toBeGreaterThan(0);
  expect(options[0].commandTimeout).toBeLessThanOrEqual(5_000);
});
