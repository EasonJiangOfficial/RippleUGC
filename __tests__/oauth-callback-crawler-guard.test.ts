/**
 * Google Safe Browsing "Deceptive pages" — the crawler must never get a
 * document out of an OAuth callback URL.
 *
 * WHAT THE CLASSIFIER MATCHES ON (the part everyone gets wrong): it is not a
 * password form — that was the FIRST flagging and it is fixed (/auth/notice,
 * see lib/oauth-callback.ts sessionExpiredResponse). The still-live shape is
 * `popupCloseOrRedirect`: a credential-bearing URL (`?code=…&state=…`) that
 * answers ANY anonymous GET with a full text/html document whose inline
 * <script> navigates the visitor. That is the phishing-kit signature.
 *
 * Safe Browsing carries no cookies and no OAuth params, so it always landed in
 * that HTML branch. robots.txt Disallow and X-Robots-Tag do not help — Safe
 * Browsing is a SECURITY crawler and ignores both.
 *
 * The guard lives in middleware.ts, so it covers every /api/oauth/**\/callback
 * path — including one added tomorrow — and the bare /api/oauth/ path that has
 * no route file at all. This test enumerates the callback routes FROM DISK, so
 * a new callback is covered the moment it exists.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";
import { readdirSync } from "node:fs";
import path from "node:path";

const mockGetToken = vi.hoisted(() => vi.fn());
vi.mock("next-auth/jwt", () => ({
  getToken: (...args: unknown[]) => mockGetToken(...args),
}));

import { middleware } from "@/middleware";

const OAUTH_DIR = path.join(process.cwd(), "app", "api", "oauth");

/** Every `/api/oauth/**\/callback` URL path that has a route.ts on disk. */
function discoverCallbackPaths(dir = OAUTH_DIR, prefix = "/api/oauth"): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name === "__tests__") continue;
    const childDir = path.join(dir, entry.name);
    const childPath = `${prefix}/${entry.name}`;
    if (
      entry.name === "callback" &&
      readdirSync(childDir).includes("route.ts")
    ) {
      out.push(childPath);
    }
    out.push(...discoverCallbackPaths(childDir, childPath));
  }
  return out;
}

const CALLBACK_PATHS = discoverCallbackPaths();

function reqFor(
  urlPath: string,
  cookies: Record<string, string> = {},
): NextRequest {
  const cookie = Object.entries(cookies)
    .map(([k, v]) => `${k}=${v}`)
    .join("; ");
  return new NextRequest(
    new Request(`https://www.rippleugc.com${urlPath}`, {
      method: "GET",
      headers: cookie ? { cookie } : {},
    }),
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  // An anonymous crawler: no session at all.
  mockGetToken.mockResolvedValue(null);
});

describe("OAuth callbacks answer a crawler with no document at all", () => {
  it("found the callback routes on disk (guards against a silent empty suite)", () => {
    expect(CALLBACK_PATHS.length).toBeGreaterThanOrEqual(8);
  });

  it.each(CALLBACK_PATHS)(
    "%s — bare GET (no code, no error, no cookies) is a plain-text 404",
    async (urlPath) => {
      const res = await middleware(reqFor(urlPath));
      expect(res.status).toBe(404);
      const body = await res.text();
      expect(body).not.toContain("<");
      expect(res.headers.get("content-type") ?? "").not.toContain("text/html");
      // next.config.ts's /api/:path* X-Robots-Tag does NOT decorate a
      // middleware short-circuit, so the guard sets it itself.
      expect(res.headers.get("x-robots-tag")).toBe("noindex, nofollow");
    },
  );

  it("the bare /api/oauth/ path (in Google's flagged sample) is a plain-text 404", async () => {
    for (const p of ["/api/oauth", "/api/oauth/"]) {
      const res = await middleware(reqFor(p));
      expect(res.status).toBe(404);
      expect(await res.text()).not.toContain("<");
    }
  });
});

describe("a REAL callback still reaches its route handler", () => {
  it.each(CALLBACK_PATHS)("%s — carrying ?code= is not blocked", async (urlPath) => {
    const res = await middleware(reqFor(`${urlPath}?code=abc&state=xyz`));
    expect(res.status).not.toBe(404);
  });

  it.each(CALLBACK_PATHS)("%s — carrying ?error= is not blocked", async (urlPath) => {
    const res = await middleware(reqFor(`${urlPath}?error=access_denied`));
    expect(res.status).not.toBe(404);
  });

  it.each(CALLBACK_PATHS)(
    "%s — Post-for-Me Quickstart (NO params) is not blocked while the OAuth cookies are live",
    async (urlPath) => {
      // PFM's hosted Quickstart strips per-request query params, so a genuine
      // PFM callback can arrive with neither `code` nor `error`. The OAuth
      // start route always stamps oauth_transport + pfm_return on the same
      // redirect, and those are what tell a real in-flight user from a crawler.
      const cases: Record<string, string>[] = [
        { oauth_transport: "popup" },
        { oauth_transport: "redirect" },
        { pfm_return: "whatever" },
      ];
      for (const cookies of cases) {
        const res = await middleware(reqFor(urlPath, cookies));
        expect(res.status).not.toBe(404);
      }
    },
  );
});
