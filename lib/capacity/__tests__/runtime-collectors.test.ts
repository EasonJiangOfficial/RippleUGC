import { describe, it, expect, vi } from "vitest";
const mocks = vi.hoisted(() => ({ findFirst: vi.fn(), transaction: vi.fn(), raw: vi.fn(), execute: vi.fn() }));
vi.mock("@/lib/prisma", () => ({ prisma: { editRequest: { findFirst: mocks.findFirst }, $transaction: mocks.transaction } }));
import { collectEditingBacklog, collectPostgresConnections, redisMemoryMetric } from "../runtime-collectors";
describe("runtime shared collectors", () => {
  it("Redis reports missing/unbounded capacity unknown and real pressure against server maxmemory", () => {
    expect(redisMemoryMetric("used_memory:850\r\nmaxmemory:1000\r\n")).toMatchObject({ used: 850, limit: 1000 });
    expect(redisMemoryMetric(null)).toMatchObject({ used: null, limit: null });
    expect(redisMemoryMetric("used_memory:100\nmaxmemory:0\n").limit).toBe(0);
  });
  it("uses the verified container ceiling when Redis maxmemory is unbounded", () => {
    expect(redisMemoryMetric("used_memory:100\nmaxmemory:0\n", 8 * 1024 ** 3)).toMatchObject({
      used: 100,
      limit: 8 * 1024 ** 3,
    });
    expect(redisMemoryMetric("used_memory:100\nmaxmemory:1000\n", 8 * 1024 ** 3).limit).toBe(1000);
  });
  it("queries backend connections with database-local statement timeout", async () => {
    mocks.raw.mockResolvedValue([{ used: BigInt(85), maximum: 100 }]);
    mocks.transaction.mockImplementation(fn => fn({ $executeRawUnsafe: mocks.execute, $queryRaw: mocks.raw }));
    expect(await collectPostgresConnections()).toMatchObject({ used: 85, limit: 100 });
    expect(mocks.execute).toHaveBeenCalledWith("SET LOCAL statement_timeout = '2000ms'");
    expect(mocks.transaction.mock.calls[0][1]).toEqual({ maxWait: 2000, timeout: 3000 });
    mocks.transaction.mockRejectedValueOnce(new Error("denied"));
    expect(await collectPostgresConnections()).toMatchObject({ used: null, limit: null });
  });
  it("uses current pool start so re-pooling doesn't inherit the original request age", async () => {
    const now = Date.now();
    mocks.findFirst.mockResolvedValue({ claimDeadlineAt: new Date(now + 24 * 3600_000 - 10 * 60_000) });
    expect((await collectEditingBacklog(now)).used).toBe(10);
    expect(mocks.findFirst).toHaveBeenCalledWith(expect.objectContaining({ orderBy: { claimDeadlineAt: "asc" }, where: { status: "AVAILABLE", editorUserId: null, creatorUserId: { not: null } } }));
    mocks.findFirst.mockResolvedValue(null); expect((await collectEditingBacklog(now)).used).toBe(0);
    mocks.findFirst.mockRejectedValue(new Error("timeout")); expect((await collectEditingBacklog(now)).used).toBeNull();
  });
});
