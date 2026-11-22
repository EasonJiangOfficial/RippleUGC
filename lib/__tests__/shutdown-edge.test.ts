import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({ getToken: vi.fn() }));
vi.mock("next-auth/jwt", () => ({ getToken: mocks.getToken }));

import { __resetShutdownEdgeCache, shutdownGate, SHUTDOWN_MESSAGE } from "@/lib/shutdown-edge";
import { GET as serveVideo } from "@/app/api/videos/serve/route";

const ORIGIN = "https://www.rippleugc.com";
const on = vi.fn(async () => true);
const off = vi.fn(async () => false);

function req(path: string, init: { method?: string; cookie?: string } = {}) {
  return new NextRequest(`${ORIGIN}${path}`, {
    method: init.method ?? "GET",
    headers: init.cookie ? { cookie: init.cookie } : {},
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  __resetShutdownEdgeCache();
  mocks.getToken.mockResolvedValue(null);
});

describe("shutdownGate", () => {
  it("does nothing while Ripple runs, without decoding the cookie", async () => {
    expect(await shutdownGate(req("/dashboard"), off)).toBeNull();
    expect(mocks.getToken).not.toHaveBeenCalled();
  });

  it("caches the flag per isolate", async () => {
    await shutdownGate(req("/"), on, 1_000);
    await shutdownGate(req("/"), on, 2_000);
    expect(on).toHaveBeenCalledTimes(1);
  });

  const boom = vi.fn(async () => {
    throw new Error("timeout");
  });

  it("a cold isolate whose status read fails closes the edge-only paths", async () => {
    mocks.getToken.mockResolvedValue({ id: "u1", adminRole: "USER" });
    const res = await shutdownGate(req("/api/videos/serve?path=u1/a.mp4", { cookie: "next-auth.session-token=abc" }), boom);
    expect(res?.status).toBe(503);
    // Unknown is not a confirmed shutdown: the cookie is kept.
    expect(res?.headers.get("set-cookie")).toBeNull();
    mocks.getToken.mockResolvedValue(null);
    expect((await shutdownGate(req("/api/portfolio/p1/regenerate", { method: "POST" }), boom))?.status).toBe(503);
    // Anonymous public reads and full admins still pass.
    expect(await shutdownGate(req("/"), boom)).toBeNull();
    mocks.getToken.mockResolvedValue({ id: "a1", adminRole: "ADMIN" });
    expect(await shutdownGate(req("/admin"), boom)).toBeNull();
  });

  it("a failed read after a good one keeps the last value", async () => {
    mocks.getToken.mockResolvedValue({ id: "u1", adminRole: "USER" });
    expect(await shutdownGate(req("/dashboard"), off, 0)).toBeNull();
    expect(await shutdownGate(req("/dashboard"), boom, 60_000)).toBeNull();
  });

  it("sends a non-admin cookie holder to /shutdown and clears the session cookie", async () => {
    mocks.getToken.mockResolvedValue({ id: "u1", adminRole: "USER" });
    const res = await shutdownGate(
      req("/login", { cookie: "__Secure-next-auth.session-token=abc; other=1" }),
      on,
    );
    expect(res?.status).toBe(302);
    expect(res?.headers.get("location")).toBe(`${ORIGIN}/shutdown`);
    const setCookie = res?.headers.get("set-cookie") ?? "";
    expect(setCookie).toContain("__Secure-next-auth.session-token=;");
    expect(setCookie).toMatch(/Max-Age=0/i);
    expect(setCookie).toMatch(/Secure/i);
    expect(setCookie).not.toContain("other=");
  });

  it("answers a non-admin API call with 503", async () => {
    mocks.getToken.mockResolvedValue({ id: "u1", adminRole: "USER" });
    const res = await shutdownGate(req("/api/posts"), on);
    expect(res?.status).toBe(503);
    expect(await res?.json()).toEqual({ error: SHUTDOWN_MESSAGE });
  });

  it("lets a full admin through everywhere", async () => {
    mocks.getToken.mockResolvedValue({ id: "a1", adminRole: "ADMIN" });
    expect(await shutdownGate(req("/admin"), on)).toBeNull();
    expect(await shutdownGate(req("/api/admin/settings", { method: "PATCH" }), on)).toBeNull();
  });

  it("keeps NextAuth, 2FA, webhooks, crons and the shutdown page open", async () => {
    for (const [path, method] of [
      ["/api/auth/callback/credentials", "POST"],
      ["/api/auth/2fa/start", "POST"],
      ["/api/auth/session", "GET"],
      ["/api/webhooks/post-for-me", "POST"],
      ["/api/stripe/webhook", "POST"],
      ["/api/cron/worker-observer", "GET"],
      ["/shutdown", "GET"],
      ["/api/public/shutdown", "GET"],
    ]) {
      expect(await shutdownGate(req(path, { method }), on)).toBeNull();
    }
    expect(on).not.toHaveBeenCalled();
  });

  it("refuses signup, and every cookie-less mutation", async () => {
    expect((await shutdownGate(req("/api/auth/register", { method: "POST" }), on))?.status).toBe(503);
    expect((await shutdownGate(req("/api/contact", { method: "POST" }), on))?.status).toBe(503);
    expect((await shutdownGate(req("/register"), on))?.headers.get("location")).toBe(`${ORIGIN}/shutdown`);
    expect((await shutdownGate(req("/team-invite/abc123"), on))?.status).toBe(302);
    expect((await shutdownGate(req("/review/0123456789abcdef0123456789abcdef"), on))?.status).toBe(302);
    expect((await shutdownGate(req("/api/oauth/youtube/callback"), on))?.status).toBe(503);
  });

  it("leaves public reads up for a visitor with no cookie", async () => {
    for (const path of ["/", "/login", "/privacy", "/terms", "/creators/someone", "/review/harness/x"]) {
      expect(await shutdownGate(req(path), on)).toBeNull();
    }
  });
});

describe("/api/videos/serve (edge, getToken only)", () => {
  it("refuses a cookie the jwt callback stamped shutDown", async () => {
    mocks.getToken.mockResolvedValue({ sub: "u1", shutDown: true });
    const res = await serveVideo(req("/api/videos/serve?path=u1/clip.mp4"));
    expect(res.status).toBe(401);
  });
});
