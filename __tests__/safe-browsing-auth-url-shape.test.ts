/**
 * Google Safe Browsing — "deceptive site" URL shape on the auth surface.
 *
 * THE OUTAGE (recurring; cleared once in July 2026, then flagged again):
 * Chrome showed a full-page red interstitial on rippleugc.com. Search Console
 * → Security Issues → "Deceptive pages" sampled:
 *
 *   /api/oauth/google-drive/callback
 *   /api/auth/callback/google?code=…&state=…&scope=…
 *   /login?callbackUrl=https://www.rippleugc.com&error=OAuthCallback
 *   /login?callbackUrl=https://www.rippleugc.com/posts/create?accounts=1&error=session_expired
 *
 * The chain is the signature: a URL carrying OAuth credentials → 302 → a page
 * with an email + password form → with an ABSOLUTE URL sitting in a redirect
 * query parameter. That is what a credential-harvesting kit looks like. The
 * classifier cannot see that `safeInternalPath` validates the redirect; it
 * only sees the pattern. Safe Browsing also ignores robots.txt and noindex, so
 * the previous clearance removed the flag without removing the cause.
 *
 * This file pins the two shape changes that remove the signal, plus the
 * sign-in happy paths they must not break:
 *   1. NOTHING emits an absolute callbackUrl; an inbound one is collapsed.
 *   2. An OAuth failure never lands on a page with a password field.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import {
  relativizeInternalCallback,
  safeInternalPath,
} from "@/lib/safe-redirect";
import { sessionExpiredResponse } from "@/lib/oauth-callback";
import { GOOGLE_SIGNIN_RETRY_REDIRECT } from "@/lib/auth";
import { classifyRoute, isShellLessRoute } from "@/lib/route-classification";

const mockGetToken = vi.hoisted(() => vi.fn());
vi.mock("next-auth/jwt", () => ({
  getToken: (...args: unknown[]) => mockGetToken(...args),
}));

import { middleware } from "@/middleware";

const ORIGIN = "https://app.test";
const reqFor = (path: string) => new NextRequest(new Request(`${ORIGIN}${path}`));

// ───────────────────────────────────────────────────────────────────────────
// 1. relativizeInternalCallback — the shared collapse rule
// ───────────────────────────────────────────────────────────────────────────
describe("relativizeInternalCallback", () => {
  it("returns an already-relative path UNCHANGED (so callers never loop)", () => {
    expect(relativizeInternalCallback("/posts/create", ORIGIN)).toBe(
      "/posts/create",
    );
    expect(
      relativizeInternalCallback("/posts/create?accounts=1", ORIGIN),
    ).toBe("/posts/create?accounts=1");
  });

  it("collapses a same-origin ABSOLUTE URL to path + query + hash", () => {
    expect(
      relativizeInternalCallback(`${ORIGIN}/posts/create?accounts=1`, ORIGIN),
    ).toBe("/posts/create?accounts=1");
    expect(relativizeInternalCallback(`${ORIGIN}`, ORIGIN)).toBe("/");
    expect(relativizeInternalCallback(`${ORIGIN}/a#b`, ORIGIN)).toBe("/a#b");
  });

  it("rejects an EXTERNAL target — safeInternalPath is not weakened", () => {
    expect(relativizeInternalCallback("https://evil.com/x", ORIGIN)).toBeNull();
    expect(relativizeInternalCallback("//evil.com", ORIGIN)).toBeNull();
    expect(relativizeInternalCallback("/\\evil.com", ORIGIN)).toBeNull();
    expect(relativizeInternalCallback("javascript:alert(1)", ORIGIN)).toBeNull();
    expect(relativizeInternalCallback("/a@evil.com", ORIGIN)).toBeNull();
  });

  it("returns null for empty / missing input", () => {
    expect(relativizeInternalCallback(null, ORIGIN)).toBeNull();
    expect(relativizeInternalCallback(undefined, ORIGIN)).toBeNull();
    expect(relativizeInternalCallback("   ", ORIGIN)).toBeNull();
  });

  it("never returns a protocol-relative path even from a same-origin URL", () => {
    // new URL("https://app.test//evil.com").pathname === "//evil.com"
    const out = relativizeInternalCallback(`${ORIGIN}//evil.com`, ORIGIN);
    expect(out === null || !out.startsWith("//")).toBe(true);
  });
});

// ───────────────────────────────────────────────────────────────────────────
// 2. Middleware — /login URL shape (anonymous visitors only)
// ───────────────────────────────────────────────────────────────────────────
describe("middleware — /login never serves a phishing-shaped URL", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetToken.mockResolvedValue(null);
  });

  it("HAPPY PATH: a plain /login still renders the form (no redirect)", async () => {
    const res = await middleware(reqFor("/login"));
    expect(res.headers.get("location")).toBeNull();
    expect(res.status).toBe(200);
  });

  it("HAPPY PATH: an already-relative callbackUrl is left alone", async () => {
    const res = await middleware(
      reqFor(`/login?callbackUrl=${encodeURIComponent("/posts/create")}`),
    );
    expect(res.headers.get("location")).toBeNull();
    expect(res.status).toBe(200);
  });

  it("collapses an ABSOLUTE same-origin callbackUrl to a relative path", async () => {
    const res = await middleware(
      reqFor(
        `/login?callbackUrl=${encodeURIComponent(`${ORIGIN}/posts/create?accounts=1`)}`,
      ),
    );
    expect(res.status).toBe(302);
    const loc = new URL(res.headers.get("location")!);
    expect(loc.pathname).toBe("/login");
    expect(loc.searchParams.get("callbackUrl")).toBe(
      "/posts/create?accounts=1",
    );
    // The whole point: no absolute URL left anywhere in the query string.
    expect(loc.search).not.toContain("http");
  });

  it("is idempotent — the collapsed URL does not redirect again", async () => {
    const first = await middleware(
      reqFor(
        `/login?callbackUrl=${encodeURIComponent(`${ORIGIN}/posts/create`)}`,
      ),
    );
    const second = await middleware(
      reqFor(new URL(first.headers.get("location")!).pathname +
        new URL(first.headers.get("location")!).search),
    );
    expect(second.headers.get("location")).toBeNull();
  });

  it("DROPS an external callbackUrl rather than reflecting it", async () => {
    const res = await middleware(
      reqFor(`/login?callbackUrl=${encodeURIComponent("https://evil.com")}`),
    );
    expect(res.status).toBe(302);
    const loc = new URL(res.headers.get("location")!);
    expect(loc.pathname).toBe("/login");
    expect(loc.searchParams.get("callbackUrl")).toBeNull();
    expect(loc.search).not.toContain("evil.com");
  });

  it("routes a FAILED OAuth round trip to /auth/notice, not the password form", async () => {
    // The exact flagged URL: NextAuth's /api/auth/signin error redirect.
    const res = await middleware(
      reqFor(
        `/login?callbackUrl=${encodeURIComponent(ORIGIN)}&error=OAuthCallback`,
      ),
    );
    expect(res.status).toBe(302);
    const loc = new URL(res.headers.get("location")!);
    expect(loc.pathname).toBe("/auth/notice");
    expect(loc.searchParams.get("reason")).toBe("OAuthCallback");
    expect(loc.searchParams.get("callbackUrl")).toBe("/");
    expect(loc.search).not.toContain("http");
  });

  it("routes error=session_expired to /auth/notice too", async () => {
    const res = await middleware(reqFor("/login?error=session_expired"));
    expect(res.status).toBe(302);
    expect(new URL(res.headers.get("location")!).pathname).toBe(
      "/auth/notice",
    );
  });

  it("HAPPY PATH: a wrong password (CredentialsSignin) STAYS on /login", async () => {
    // The user must be able to retry on the form they are already looking at.
    const res = await middleware(reqFor("/login?error=CredentialsSignin"));
    expect(res.headers.get("location")).toBeNull();
    expect(res.status).toBe(200);
  });

  it("applies to /login/brand as well", async () => {
    const res = await middleware(
      reqFor(
        `/login/brand?callbackUrl=${encodeURIComponent(`${ORIGIN}/brand/dashboard`)}`,
      ),
    );
    expect(res.status).toBe(302);
    expect(
      new URL(res.headers.get("location")!).searchParams.get("callbackUrl"),
    ).toBe("/brand/dashboard");
  });
});

// ───────────────────────────────────────────────────────────────────────────
// 3. Middleware — the sign-in bounce emits a RELATIVE callbackUrl
// ───────────────────────────────────────────────────────────────────────────
describe("middleware — anonymous bounce to /login", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetToken.mockResolvedValue(null);
  });

  it.each([
    ["/posts/create?accounts=1", "/posts/create?accounts=1"],
    ["/dashboard", "/dashboard"],
    ["/brand/dashboard", "/brand/dashboard"],
    ["/admin/users", "/admin/users"],
  ])("%s bounces with a relative callbackUrl (%s)", async (from, expected) => {
    const res = await middleware(reqFor(from));
    const loc = new URL(res.headers.get("location")!);
    expect(loc.pathname).toBe("/login");
    expect(loc.searchParams.get("callbackUrl")).toBe(expected);
    // Regression: this used to be req.url — an absolute URL. That both fed the
    // Safe Browsing signal AND silently broke resume, because safeInternalPath
    // rejects absolute values on read and fell back to /posts/create.
    expect(loc.search).not.toContain("http");
  });

  it("the emitted callbackUrl SURVIVES safeInternalPath on read (resume works)", async () => {
    const res = await middleware(reqFor("/posts/create?accounts=1"));
    const emitted = new URL(res.headers.get("location")!).searchParams.get(
      "callbackUrl",
    );
    expect(safeInternalPath(emitted, "/posts/create")).toBe(
      "/posts/create?accounts=1",
    );
  });
});

// ───────────────────────────────────────────────────────────────────────────
// 4. OAuth failure destinations carry no password field
// ───────────────────────────────────────────────────────────────────────────
describe("OAuth failure destinations", () => {
  it("sessionExpiredResponse (redirect transport) lands on /auth/notice and RESUMES", () => {
    const startPath = "/api/oauth/instagram?campaignId=c1&transport=redirect";
    const res = sessionExpiredResponse(
      new NextRequest(
        new Request(`${ORIGIN}/api/oauth/instagram/callback?code=x&state=y`, {
          headers: { cookie: "oauth_transport=redirect" },
        }),
      ),
      "instagram",
      startPath,
    );
    const loc = new URL(res.headers.get("location")!);
    expect(loc.pathname).toBe("/auth/notice");
    expect(loc.pathname).not.toBe("/login");
    // Resume capability preserved (lib/oauth-callback.ts:327) — the notice page
    // links to /login with this exact callbackUrl.
    expect(loc.searchParams.get("callbackUrl")).toBe(startPath);
    expect(loc.searchParams.get("reason")).toBe("session_expired");
  });

  it("GOOGLE_SIGNIN_RETRY_REDIRECT points at the notice page, relative", () => {
    expect(GOOGLE_SIGNIN_RETRY_REDIRECT.startsWith("/auth/notice")).toBe(true);
    expect(GOOGLE_SIGNIN_RETRY_REDIRECT).not.toContain("/login");
    expect(GOOGLE_SIGNIN_RETRY_REDIRECT).not.toContain("http");
  });
});

// ───────────────────────────────────────────────────────────────────────────
// 5. The notice page must actually RENDER for a logged-out visitor
// ───────────────────────────────────────────────────────────────────────────
describe("/auth/notice is reachable while signed out", () => {
  it("classifies as a public, shell-less auth page", () => {
    // Caught by rendering it: without this, AppLayout's client guard pushes an
    // anonymous visitor to /login — which recreates the exact
    // credential-bearing-URL → password-form chain the page exists to break.
    // The whole fix inverts if this regresses.
    const route = classifyRoute("/auth/notice");
    expect(route.isPublicPage).toBe(true);
    expect(isShellLessRoute(route, "unauthenticated")).toBe(true);
    expect(isShellLessRoute(route, "authenticated")).toBe(true);
  });

  it("no middleware guard bounces /auth/notice to /login", async () => {
    mockGetToken.mockResolvedValue(null);
    const res = await middleware(reqFor("/auth/notice?reason=session_expired"));
    expect(res.headers.get("location")).toBeNull();
    expect(res.status).toBe(200);
  });
});

// ───────────────────────────────────────────────────────────────────────────
// 6. Source guard — stop the cause from growing back
// ───────────────────────────────────────────────────────────────────────────
describe("source guard — no absolute callbackUrl may be emitted", () => {
  it("middleware.ts never sets callbackUrl from an absolute URL", () => {
    const src = readFileSync(join(process.cwd(), "middleware.ts"), "utf8");
    // `req.url` and `req.nextUrl.href` are absolute. This is the exact line
    // that was there for months and produced the flagged samples.
    expect(src).not.toMatch(/callbackUrl["']\s*,\s*req\.(url|nextUrl\.href)/);
  });

  it("every /api/* route is X-Robots-Tag noindex, not just /api/auth/*", () => {
    const src = readFileSync(join(process.cwd(), "next.config.ts"), "utf8");
    expect(src).toContain('source: "/api/:path*"');
    expect(src).toMatch(/X-Robots-Tag/);
  });
});
