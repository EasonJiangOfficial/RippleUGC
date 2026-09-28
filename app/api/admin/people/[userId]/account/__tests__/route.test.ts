import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const mock = vi.hoisted(() => ({
  requireAdmin: vi.fn(),
  guard: vi.fn(),
  rateLimit: vi.fn(),
  sendReset: vi.fn(),
  stored: { passwordHash: null as string | null },
  prisma: {
    user: { findUnique: vi.fn(), update: vi.fn() },
    trustedDevice: { deleteMany: vi.fn() },
    $transaction: vi.fn(),
  },
}));
vi.mock("@/lib/admin-auth", () => ({ requireAdmin: mock.requireAdmin }));
vi.mock("@/lib/admin/impersonation", () => ({ guardAdminImpersonation: mock.guard }));
vi.mock("@/lib/rate-limit", () => ({ checkRateLimit: mock.rateLimit, peekRateLimit: mock.rateLimit, getClientIp: () => "127.0.0.1" }));
vi.mock("@/lib/notifications", () => ({ sendPasswordResetEmail: mock.sendReset }));
vi.mock("@/lib/prisma", () => ({ prisma: mock.prisma }));

import { GET, POST } from "../route";
import { verifyCredentials } from "@/lib/auth/credentials";

const context = { params: Promise.resolve({ userId: "editor1" }) };
const post = (action: unknown) => new NextRequest("http://localhost/api/admin/people/editor1/account", { method: "POST", body: JSON.stringify({ action }) });
const get = () => new NextRequest("http://localhost/api/admin/people/editor1/account");
const forbidden = () => ({ userId: null, error: NextResponse.json({ error: "Forbidden" }, { status: 403 }) });
const editorRow = { id: "editor1", email: "editor@example.test", emailVerified: true, adminRole: "USER", adminCapabilities: [], passwordResetLockedUntil: null, editorProfile: { id: "ep1" } };

describe("admin editor account route", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mock.stored.passwordHash = null;
    mock.requireAdmin.mockResolvedValue({ userId: "admin1", error: null });
    mock.guard.mockResolvedValue(null);
    mock.rateLimit.mockResolvedValue({ allowed: true, retryAfterSec: 0 });
    mock.prisma.user.findUnique.mockResolvedValue(editorRow);
    mock.prisma.user.update.mockImplementation(async ({ data }: { data: { passwordHash?: string } }) => {
      if (data.passwordHash) mock.stored.passwordHash = data.passwordHash;
      return {};
    });
    mock.prisma.$transaction.mockImplementation(async (ops: Promise<unknown>[]) => Promise.all(ops));
  });

  it("refuses a non-admin on read and on reset", async () => {
    mock.requireAdmin.mockResolvedValue(forbidden());
    expect((await GET(get(), context)).status).toBe(403);
    expect(mock.requireAdmin).toHaveBeenCalledWith("page:editors");
    expect((await POST(post("temporary"), context)).status).toBe(403);
    expect(mock.prisma.user.update).not.toHaveBeenCalled();
  });

  it("refuses a scoped page:editors admin on reset (full admin only)", async () => {
    mock.requireAdmin.mockImplementation(async (grant?: string) => (grant === "page:editors" ? { userId: "p1", error: null } : forbidden()));
    expect((await POST(post("temporary"), context)).status).toBe(403);
    expect(mock.prisma.user.update).not.toHaveBeenCalled();
  });

  it("refuses under admin impersonation", async () => {
    mock.guard.mockResolvedValue(NextResponse.json({ error: "impersonating" }, { status: 403 }));
    expect((await POST(post("temporary"), context)).status).toBe(403);
    expect(mock.prisma.user.update).not.toHaveBeenCalled();
  });

  it("refuses non-editors and admin targets", async () => {
    mock.prisma.user.findUnique.mockResolvedValue({ ...editorRow, editorProfile: null });
    expect((await POST(post("temporary"), context)).status).toBe(409);
    mock.prisma.user.findUnique.mockResolvedValue({ ...editorRow, adminRole: "ADMIN" });
    expect((await POST(post("temporary"), context)).status).toBe(409);
    mock.prisma.user.findUnique.mockResolvedValue({ ...editorRow, adminCapabilities: ["page:editors"] });
    expect((await POST(post("temporary"), context)).status).toBe(409);
    expect(mock.prisma.user.update).not.toHaveBeenCalled();
  });

  it("writes a hash the login verifies, revokes sessions, and never persists or logs the plaintext", async () => {
    const logs = [vi.spyOn(console, "info"), vi.spyOn(console, "log"), vi.spyOn(console, "error"), vi.spyOn(console, "warn")];
    const response = await POST(post("temporary"), context);
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    const { temporaryPassword } = await response.json();
    expect(temporaryPassword).toMatch(/^.{20}$/);

    const write = mock.prisma.user.update.mock.calls[0][0];
    expect(JSON.stringify(write)).not.toContain(temporaryPassword);
    expect(write.data.passwordHash).not.toBe(temporaryPassword);
    expect(write.data.sessionsValidFrom).toBeInstanceOf(Date);
    expect(mock.prisma.trustedDevice.deleteMany).toHaveBeenCalledWith({ where: { userId: "editor1" } });
    for (const spy of logs) for (const call of spy.mock.calls) expect(JSON.stringify(call)).not.toContain(temporaryPassword);

    // The login's own verify function accepts the new password against the stored hash.
    mock.prisma.user.findUnique.mockResolvedValue({ ...editorRow, role: "CREATOR", name: null, image: null, onboardingCompleted: true, passwordHash: mock.stored.passwordHash });
    expect((await verifyCredentials("editor@example.test", temporaryPassword)).ok).toBe(true);
    expect((await verifyCredentials("editor@example.test", "not-it")).ok).toBe(false);
  });

  it("emails a reset code through the existing reset-code columns", async () => {
    const response = await POST(post("email"), context);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, emailedTo: "editor@example.test" });
    const code = mock.prisma.user.update.mock.calls[0][0].data.passwordResetCode;
    expect(code).toMatch(/^\d{6}$/);
    expect(mock.sendReset).toHaveBeenCalledWith("editor@example.test", code);
  });

  it("rate-limits resets and rejects unknown actions", async () => {
    expect((await POST(post("reveal"), context)).status).toBe(400);
    mock.rateLimit.mockResolvedValue({ allowed: false, retryAfterSec: 30 });
    expect((await POST(post("temporary"), context)).status).toBe(429);
    expect(mock.prisma.user.update).not.toHaveBeenCalled();
  });

  it("reads account details without the password hash", async () => {
    mock.requireAdmin.mockImplementation(async (grant?: string) => (grant === "page:editors" ? { userId: "p1", error: null } : forbidden()));
    mock.prisma.user.findUnique.mockResolvedValue({
      id: "editor1", name: "Jamie", email: "editor@example.test", emailVerified: true, role: "CREATOR", adminRole: "USER", adminCapabilities: [],
      createdAt: new Date("2026-09-01"), passwordHash: "$2a$12$secret", sessionsValidFrom: null, passwordResetExpiry: null, passwordResetLockedUntil: null,
      discordUserId: null, discordLinkedAt: null, editorCountry: null, editorLocale: null, accounts: [{ provider: "google" }],
      editorProfile: { status: "APPROVED", active: true, globalScope: true, approvedAt: new Date("2026-09-02"), appliedAt: new Date("2026-09-01"), grantedAt: new Date("2026-09-02"), onboardingCompletedAt: null },
      editorPayoutAccount: null, editorTaxForms: [], trustedDevices: [],
    });
    const response = await GET(get(), context);
    const body = await response.json();
    expect(response.status).toBe(200);
    expect(body.canResetPassword).toBe(false);
    expect(body.account).toMatchObject({ passwordSet: true, signInProviders: ["google"], editor: { state: "active" } });
    expect(JSON.stringify(body)).not.toContain("secret");
  });
});
