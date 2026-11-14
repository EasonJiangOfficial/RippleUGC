import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const mocks = vi.hoisted(() => ({
  session: vi.fn(), guard: vi.fn(), rate: vi.fn(), compare: vi.fn(), hash: vi.fn(),
  prisma: { user: { findUnique: vi.fn(), update: vi.fn() }, $transaction: vi.fn() },
  tx: { user: { update: vi.fn() }, mcpGrant: { updateMany: vi.fn() }, mcpToken: { deleteMany: vi.fn() } },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("@/lib/session", () => ({ requireSession: mocks.session }));
vi.mock("@/lib/admin/impersonation", () => ({ guardAdminImpersonation: mocks.guard }));
vi.mock("@/lib/rate-limit", () => ({ checkRateLimit: mocks.rate }));
vi.mock("bcryptjs", () => ({ default: { compare: mocks.compare, hash: mocks.hash } }));
import { POST } from "@/app/api/auth/change-password/route";

const now = new Date("2026-11-13T12:00:00Z");
function request(body: unknown = { currentPassword: "old-password", newPassword: "new-password" }) {
  return new NextRequest("http://localhost/api/auth/change-password", {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  });
}
beforeEach(() => {
  vi.resetAllMocks();
  vi.useFakeTimers();
  vi.setSystemTime(now);
  mocks.session.mockResolvedValue({ userId: "owner", error: null });
  mocks.guard.mockResolvedValue(null);
  mocks.rate.mockResolvedValue({ allowed: true });
  mocks.compare.mockResolvedValue(true);
  mocks.hash.mockResolvedValue("new-hash");
  mocks.prisma.user.findUnique.mockResolvedValue({ passwordHash: "old-hash" });
  mocks.prisma.$transaction.mockImplementation(fn => fn(mocks.tx));
  mocks.tx.user.update.mockResolvedValue({});
  mocks.tx.mcpGrant.updateMany.mockResolvedValue({ count: 2 });
  mocks.tx.mcpToken.deleteMany.mockResolvedValue({ count: 4 });
  vi.spyOn(console, "info").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

it("SR-41/C35 changes the hash, revokes all live owner grants and deletes their tokens in ONE transaction without stamping sessionsValidFrom", async () => {
  const grants = [
    { id: "g1", userId: "owner", revokedAt: null as Date | null, revokedReason: null as string | null },
    { id: "g2", userId: "owner", revokedAt: null as Date | null, revokedReason: null as string | null },
    { id: "old", userId: "owner", revokedAt: new Date("2026-11-01"), revokedReason: "user" },
    { id: "other", userId: "other-user", revokedAt: null as Date | null, revokedReason: null as string | null },
  ];
  const tokens = grants.map(grant => ({ grant }));
  mocks.tx.mcpGrant.updateMany.mockImplementation(async ({ where, data }) => {
    const matching = grants.filter(grant => grant.userId === where.userId && grant.revokedAt === where.revokedAt);
    matching.forEach(grant => Object.assign(grant, data));
    return { count: matching.length };
  });
  mocks.tx.mcpToken.deleteMany.mockImplementation(async ({ where }) => {
    const before = tokens.length;
    for (let i = tokens.length - 1; i >= 0; i--) {
      if (tokens[i].grant.userId === where.grant.userId) tokens.splice(i, 1);
    }
    return { count: before - tokens.length };
  });
  const res = await POST(request());
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({ message: "Password updated" });
  expect(mocks.prisma.$transaction).toHaveBeenCalledTimes(1);
  expect(mocks.prisma.user.update).not.toHaveBeenCalled();
  expect(mocks.tx.user.update).toHaveBeenCalledWith({ where: { id: "owner" }, data: { passwordHash: "new-hash" } });
  expect(mocks.tx.mcpGrant.updateMany).toHaveBeenCalledWith({ where: { userId: "owner", revokedAt: null }, data: { revokedAt: now, revokedReason: "password_change" } });
  expect(mocks.tx.mcpToken.deleteMany).toHaveBeenCalledWith({ where: { grant: { userId: "owner" } } });
  expect(grants.slice(0, 2)).toEqual([
    { id: "g1", userId: "owner", revokedAt: now, revokedReason: "password_change" },
    { id: "g2", userId: "owner", revokedAt: now, revokedReason: "password_change" },
  ]);
  expect(grants[2].revokedReason).toBe("user");
  expect(grants[3].revokedAt).toBeNull();
  expect(tokens.map(token => token.grant.id)).toEqual(["other"]);
  expect(console.info).toHaveBeenCalledTimes(1);
  expect(JSON.parse(vi.mocked(console.info).mock.calls[0][0])).toMatchObject({ event: "password_change", userId: "owner" });
});

it.each(["hash", "grants", "tokens"])("returns the existing 500 and logs no success when the %s transaction step fails", async step => {
  const failing = step === "hash" ? mocks.tx.user.update : step === "grants" ? mocks.tx.mcpGrant.updateMany : mocks.tx.mcpToken.deleteMany;
  failing.mockRejectedValue(new Error("database failure"));
  const res = await POST(request());
  expect(res.status).toBe(500);
  expect(await res.json()).toEqual({ error: "Internal server error" });
  expect(mocks.prisma.$transaction).toHaveBeenCalledTimes(1);
  expect(console.info).not.toHaveBeenCalled();
  if (step !== "tokens") expect(mocks.tx.mcpToken.deleteMany).not.toHaveBeenCalled();
});

it.each(["signed_out", "impersonating", "rate_limited", "bad_password", "google", "deleted", "invalid_input"])("preserves %s refusal without starting a transaction", async reason => {
  const expected = { signed_out: 401, impersonating: 403, rate_limited: 429, bad_password: 403, google: 400, deleted: 401, invalid_input: 400 }[reason];
  if (reason === "signed_out") mocks.session.mockResolvedValue({ error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }) });
  if (reason === "impersonating") mocks.guard.mockResolvedValue(NextResponse.json({ error: "Forbidden" }, { status: 403 }));
  if (reason === "rate_limited") mocks.rate.mockResolvedValue({ allowed: false, retryAfterSec: 60 });
  if (reason === "bad_password") mocks.compare.mockResolvedValue(false);
  if (reason === "google") mocks.prisma.user.findUnique.mockResolvedValue({ passwordHash: null });
  if (reason === "deleted") mocks.prisma.user.findUnique.mockResolvedValue(null);
  const res = await POST(request(reason === "invalid_input" ? { currentPassword: "old", newPassword: "short" } : undefined));
  expect(res.status).toBe(expected);
  expect(mocks.prisma.$transaction).not.toHaveBeenCalled();
  expect(console.info).not.toHaveBeenCalled();
});
