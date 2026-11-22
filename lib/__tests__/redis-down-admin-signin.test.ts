/**
 * Proof for 2026-11-22: with Railway's Redis gone, a full admin still signs in
 * (password + emailed 2FA code) and an admin page API still answers, fast.
 *
 * REAL ioredis and REAL BullMQ against a port nothing listens on — the rate
 * limiter, the 2FA store and the queue are not mocked. Only Postgres is faked
 * (in memory), because the point is the Redis path.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import bcrypt from "bcryptjs";

vi.hoisted(() => {
  process.env.REDIS_URL = "redis://127.0.0.1:1";
  process.env.NEXTAUTH_SECRET = "test-secret-redis-down";
  process.env.GOOGLE_CLIENT_ID = "gid";
  process.env.GOOGLE_CLIENT_SECRET = "gsecret";
});

type Row = { identifier: string; token: string; expires: Date };

const db = vi.hoisted(() => ({
  users: new Map<string, Record<string, unknown>>(),
  tokens: [] as { identifier: string; token: string; expires: Date }[],
}));

const mocks = vi.hoisted(() => ({ getServerSession: vi.fn(), sendCode: vi.fn(), enqueueEmail: vi.fn() }));

vi.mock("@/lib/prisma", () => {
  const matches = (r: Row, where: Record<string, unknown>) => {
    const id = where.identifier as string | { in?: string[]; startsWith?: string } | undefined;
    if (typeof id === "string" && r.identifier !== id) return false;
    if (id && typeof id === "object" && id.in && !id.in.includes(r.identifier)) return false;
    if (id && typeof id === "object" && id.startsWith && !r.identifier.startsWith(id.startsWith)) return false;
    const exp = where.expires as { gt?: Date; lt?: Date } | undefined;
    if (exp?.gt && !(r.expires > exp.gt)) return false;
    if (exp?.lt && !(r.expires < exp.lt)) return false;
    return true;
  };
  const verificationToken = {
    deleteMany: async ({ where }: { where: Record<string, unknown> }) => {
      db.tokens = db.tokens.filter((r) => !matches(r, where));
      return { count: 0 };
    },
    create: async ({ data }: { data: Row }) => {
      db.tokens.push({ ...data });
      return data;
    },
    count: async ({ where }: { where: Record<string, unknown> }) =>
      db.tokens.filter((r) => matches(r, where)).length,
    findFirst: async ({ where }: { where: Record<string, unknown> }) =>
      db.tokens.find((r) => matches(r, where)) ?? null,
    findUnique: async ({ where }: { where: { token: string } }) =>
      db.tokens.find((r) => r.token === where.token) ?? null,
    upsert: async ({ where, create, update }: { where: { token: string }; create: Row; update: Partial<Row> }) => {
      const row = db.tokens.find((r) => r.token === where.token);
      if (row) Object.assign(row, update);
      else db.tokens.push({ ...create });
      return row ?? create;
    },
  };
  const prisma = {
    user: {
      findUnique: async ({ where }: { where: { email?: string; id?: string } }) =>
        [...db.users.values()].find((u) => u.email === where.email || u.id === where.id) ?? null,
    },
    siteSettings: { findUnique: async () => ({ maintenanceMode: true }) },
    trustedDevice: {
      findUnique: async () => null,
      findFirst: async () => null,
      upsert: async () => ({}),
      updateMany: async () => ({ count: 0 }),
    },
    verificationToken,
    $transaction: async (ops: Promise<unknown>[]) => Promise.all(ops),
  };
  return { prisma };
});
vi.mock("@/lib/alerts/record", async () =>
  (await import("@/__tests__/helpers/alerts-record-mock")).alertsRecordMock({ recordAlert: vi.fn() }),
);
vi.mock("@/lib/email/two-factor", async (orig) => ({
  ...(await orig<typeof import("@/lib/email/two-factor")>()),
  sendTwoFactorCodeEmail: mocks.sendCode,
}));
vi.mock("@/lib/email/outbox", async (orig) => ({
  ...(await orig<typeof import("@/lib/email/outbox")>()),
  enqueueEmail: mocks.enqueueEmail,
}));
vi.mock("next-auth", async (orig) => ({
  ...(await orig<typeof import("next-auth")>()),
  getServerSession: mocks.getServerSession,
}));

import { authorizeCredentials } from "@/lib/auth";
import { DEVICE_COOKIE, signDeviceToken } from "@/lib/auth/device-cookie";
import { setPassedFlag, storeCode, verifyCode } from "@/lib/auth/two-factor-store";
import { checkRateLimit } from "@/lib/rate-limit";
import { postQueue } from "@/lib/queue";
import { GET as workerStatus } from "@/app/api/admin/worker-status/route";
import { POST as twoFactorStart } from "@/app/api/auth/2fa/start/route";
import { POST as twoFactorVerify } from "@/app/api/auth/2fa/verify/route";
import { NextRequest } from "next/server";

const PASSWORD = "correct horse battery";

function addUser(id: string, adminRole: string) {
  db.users.set(id, {
    id,
    email: `${id}@example.com`,
    name: null,
    image: null,
    role: "CREATOR",
    adminRole,
    adminCapabilities: [],
    onboardingCompleted: true,
    orgType: "BRAND",
    emailVerified: true,
    passwordHash: bcrypt.hashSync(PASSWORD, 4),
  });
}

beforeEach(() => {
  db.users.clear();
  db.tokens = [];
  addUser("admin", "ADMIN");
  addUser("creator", "USER");
  vi.spyOn(console, "error").mockImplementation(() => {});
  mocks.sendCode.mockReset();
  mocks.sendCode.mockResolvedValue(undefined);
  mocks.enqueueEmail.mockReset();
  mocks.enqueueEmail.mockResolvedValue(undefined);
});

afterAll(async () => {
  await postQueue.close().catch(() => {});
});

describe("Redis unreachable", () => {
  it("the sign-in limiter keeps metering in memory instead of locking everyone out", async () => {
    const opts = { maxRequests: 2, windowSec: 60, failClosed: true, memoryFallback: true };
    expect((await checkRateLimit("login:mem@example.com", opts)).allowed).toBe(true);
    expect((await checkRateLimit("login:mem@example.com", opts)).allowed).toBe(true);
    expect((await checkRateLimit("login:mem@example.com", opts)).allowed).toBe(false);
    // A spend ceiling (no memoryFallback) still fails closed.
    expect((await checkRateLimit("spend:x", { maxRequests: 5, windowSec: 60, failClosed: true })).allowed).toBe(false);
  }, 20_000);

  it("a full admin signs in with an emailed 2FA code, all in Postgres, within seconds", async () => {
    const started = Date.now();
    const deviceId = "device-admin-1";
    await storeCode("admin@example.com", deviceId, "123456");
    expect(await verifyCode("admin@example.com", deviceId, "000000")).toEqual({
      status: "invalid",
      attemptsRemaining: 4,
    });
    expect(await verifyCode("admin@example.com", deviceId, "123456")).toEqual({ status: "ok" });
    // Single use.
    expect(await verifyCode("admin@example.com", deviceId, "123456")).toEqual({ status: "expired" });
    await setPassedFlag("admin", deviceId);

    const cookie = `${DEVICE_COOKIE}=${encodeURIComponent(await signDeviceToken(deviceId))}`;
    const user = await authorizeCredentials(
      { email: "admin@example.com", password: PASSWORD },
      { headers: { cookie } },
    );
    expect(user).toMatchObject({ id: "admin", adminRole: "ADMIN" });
    expect(Date.now() - started).toBeLessThan(15_000);
  }, 30_000);

  it("the login form's own routes (2fa/start, 2fa/verify) let a full admin through, real limiters", async () => {
    const post = (path: string, body: object, cookie?: string) =>
      new NextRequest(`https://www.rippleugc.com${path}`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-real-ip": "203.0.113.9", ...(cookie ? { cookie } : {}) },
        body: JSON.stringify(body),
      });
    const started = Date.now();

    const start = await twoFactorStart(post("/api/auth/2fa/start", { email: "admin@example.com", password: PASSWORD }));
    expect(start.status).toBe(200);
    expect(await start.json()).toMatchObject({ status: "2fa_required" });
    const code = mocks.sendCode.mock.calls[0][1] as string;
    const deviceCookie = start.cookies.get(DEVICE_COOKIE)?.value;
    expect(deviceCookie).toBeTruthy();
    const cookie = `${DEVICE_COOKIE}=${encodeURIComponent(deviceCookie!)}`;

    const verify = await twoFactorVerify(
      post("/api/auth/2fa/verify", { email: "admin@example.com", password: PASSWORD, code }, cookie),
    );
    expect(verify.status).toBe(200);

    expect(
      await authorizeCredentials({ email: "admin@example.com", password: PASSWORD }, { headers: { cookie } }),
    ).toMatchObject({ id: "admin", adminRole: "ADMIN" });
    expect(Date.now() - started).toBeLessThan(30_000);
  }, 60_000);

  it("2fa/start answers a non-admin with the shutdown message, whatever the password", async () => {
    const post = (password: string) =>
      new NextRequest("https://www.rippleugc.com/api/auth/2fa/start", {
        method: "POST",
        headers: { "content-type": "application/json", "x-real-ip": "203.0.113.10" },
        body: JSON.stringify({ email: "creator@example.com", password }),
      });
    for (const password of [PASSWORD, "wrong password"]) {
      const res = await twoFactorStart(post(password));
      expect(res.status).toBe(503);
      expect(await res.json()).toEqual({ error: "Ripple has shut down." });
    }
    expect(mocks.sendCode).not.toHaveBeenCalled();
  }, 30_000);

  it("a failed code send asks the admin to retry instead of queueing for a drainer that is gone", async () => {
    mocks.sendCode.mockRejectedValue(new Error("resend down"));
    const res = await twoFactorStart(
      new NextRequest("https://www.rippleugc.com/api/auth/2fa/start", {
        method: "POST",
        headers: { "content-type": "application/json", "x-real-ip": "203.0.113.11" },
        body: JSON.stringify({ email: "admin@example.com", password: PASSWORD }),
      }),
    );
    expect(res.status).toBe(502);
    expect(mocks.enqueueEmail).not.toHaveBeenCalled();
  }, 30_000);

  it("storing a code sweeps expired 2FA rows", async () => {
    const past = new Date(Date.now() - 1_000);
    db.tokens.push(
      { identifier: "2fa:attempts:old@example.com:d", token: "2fa:attempts:old@example.com:d#x", expires: past },
      { identifier: "other:keep", token: "other:keep#1", expires: past },
    );
    await storeCode("admin@example.com", "device-sweep", "654321");
    expect(db.tokens.map((r) => r.identifier).sort()).toEqual(["2fa:code:admin@example.com:device-sweep", "other:keep"]);
  }, 20_000);

  it("the second factor is not skipped: no code, no sign-in", async () => {
    const cookie = `${DEVICE_COOKIE}=${encodeURIComponent(await signDeviceToken("unknown-device"))}`;
    expect(
      await authorizeCredentials({ email: "admin@example.com", password: PASSWORD }, { headers: { cookie } }),
    ).toBeNull();
  }, 30_000);

  it("a non-admin is refused while shut down", async () => {
    await setPassedFlag("creator", "device-c");
    const cookie = `${DEVICE_COOKIE}=${encodeURIComponent(await signDeviceToken("device-c"))}`;
    expect(
      await authorizeCredentials({ email: "creator@example.com", password: PASSWORD }, { headers: { cookie } }),
    ).toBeNull();
  }, 30_000);

  it("a queue operation fails within its bound instead of hanging", async () => {
    const started = Date.now();
    await expect(postQueue.getJobCounts()).rejects.toThrow(/Redis not ready/);
    // A later op on the same queue does not wait the bound again.
    const second = Date.now();
    await expect(postQueue.add("publish", { scheduledPostId: "p1" })).rejects.toThrow(/Redis not ready/);
    expect(Date.now() - second).toBeLessThan(500);
    expect(Date.now() - started).toBeLessThan(8_000);
  }, 20_000);

  it("an admin page API answers", async () => {
    mocks.getServerSession.mockResolvedValue({ user: { id: "admin", adminRole: "ADMIN" } });
    const started = Date.now();
    const res = await workerStatus(new NextRequest("https://www.rippleugc.com/api/admin/worker-status"));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ redisUnavailable: true, services: {} });
    expect(Date.now() - started).toBeLessThan(10_000);
  }, 20_000);
});
