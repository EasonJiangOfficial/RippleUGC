/**
 * app/api/va/calendar/__tests__/token-auth.route.test.ts — adversarial
 * token-AUTH tests for Increment 7 (§4b), spanning the three surfaces the
 * existing lib unit tests do NOT cover end-to-end:
 *
 *   1. The public ICS feed route  GET /api/va/calendar/[token]
 *      — a forged / wrong-secret / empty / demoted-VA token → 404 with a
 *        byte-identical "Not Found" body (NO enumeration; never 403), a valid
 *        token → 200 text/calendar. Uses the REAL HMAC verify so token forgery
 *        is genuinely exercised through the handler.
 *   2. The middleware exemption boundary — a SESSION-LESS request (calendar
 *      apps send no auth headers) is let through ONLY for /api/va/calendar/*;
 *      every other /api/va path (incl. the look-alike /api/va/calendar-url and
 *      the prefix-adjacent /api/va/calendarX) still 401s.
 *   3. The authed token-minting route GET /api/va/calendar-url — mints the
 *      caller's OWN token (IDOR: the URL round-trips back to the same vaUserId)
 *      and is refused for a non-VA.
 *
 * These assert EXACT status / headers / body / call args — never
 * does-not-throw. A should-pass assertion that fails on real code = a real bug.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

// buildWarmupIcs is mocked so the route test never touches Prisma; the token
// verify inside the route stays REAL (calendar-token.ts is NOT mocked).
const mockBuildIcs = vi.hoisted(() => vi.fn());
vi.mock("@/lib/va/calendar", () => ({
  buildWarmupIcs: (...args: unknown[]) => mockBuildIcs(...args),
}));

// calendar-url's requireVa is mocked (no session/Prisma in unit env); the token
// it mints via signCalendarToken stays REAL so we can round-trip it.
const mockRequireVa = vi.hoisted(() => vi.fn());
vi.mock("@/lib/va/auth", () => ({ requireVa: () => mockRequireVa() }));

// middleware's only external dependency we control is the JWT reader.
const mockGetToken = vi.hoisted(() => vi.fn());
vi.mock("next-auth/jwt", () => ({
  getToken: (...args: unknown[]) => mockGetToken(...args),
}));

import { signCalendarToken, verifyCalendarToken } from "@/lib/va/calendar-token";
import { GET as feedGet } from "../[token]/route";
import { GET as urlGet } from "../../calendar-url/route";
import { middleware } from "@/middleware";

const SECRET = "test-nextauth-secret-inc7";

beforeEach(() => {
  vi.clearAllMocks();
  process.env.NEXTAUTH_SECRET = SECRET;
  delete process.env.CALENDAR_TOKEN_SECRET;
  process.env.NEXTAUTH_URL = "https://rippleugc.com";
});

/** Invoke the feed route the way Next's App Router does (params is a Promise). */
function callFeed(token: string) {
  return feedGet(new Request("https://rippleugc.com/api/va/calendar/x"), {
    params: Promise.resolve({ token }),
  });
}

// ───────────────────────────────────────────────────────────────────────────
// 1. GET /api/va/calendar/[token] — the public, token-guarded ICS feed
// ───────────────────────────────────────────────────────────────────────────
describe("GET /api/va/calendar/[token] — token-guarded ICS feed", () => {
  const ICS = "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nEND:VCALENDAR\r\n";

  it("200 text/calendar for a VALID token, scoped to the token's vaUserId", async () => {
    mockBuildIcs.mockResolvedValue(ICS);
    const res = await callFeed(signCalendarToken("va-777"));

    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("text/calendar; charset=utf-8");
    expect(await res.text()).toBe(ICS);
    // IDOR: the feed is built for EXACTLY the id the token verified to — never
    // an attacker-chosen id.
    expect(mockBuildIcs).toHaveBeenCalledTimes(1);
    expect(mockBuildIcs).toHaveBeenCalledWith({ vaUserId: "va-777" });
  });

  it("a DIFFERENT VA's token resolves to THAT VA, not the first (no cross-scope)", async () => {
    mockBuildIcs.mockResolvedValue(ICS);
    await callFeed(signCalendarToken("va-AAA"));
    await callFeed(signCalendarToken("va-BBB"));
    expect(mockBuildIcs).toHaveBeenNthCalledWith(1, { vaUserId: "va-AAA" });
    expect(mockBuildIcs).toHaveBeenNthCalledWith(2, { vaUserId: "va-BBB" });
  });

  it("404 (NOT 403) with a bare 'Not Found' body on a TAMPERED signature — and never builds", async () => {
    const good = signCalendarToken("va-777");
    const [body] = good.split(".");
    const forged = `${body}.${"A".repeat(43)}`; // plausible-length but wrong sig

    const res = await callFeed(forged);
    expect(res.status).toBe(404);
    expect(res.status).not.toBe(403); // no VA-blanket leak; no enumeration
    expect(await res.text()).toBe("Not Found");
    expect(mockBuildIcs).not.toHaveBeenCalled();
  });

  it("404 on a token whose payload was swapped to another VA (IDOR forge attempt)", async () => {
    // Attacker keeps va-777's signature but rewrites the body to va-victim.
    const good = signCalendarToken("va-777");
    const [, sig] = good.split(".");
    const victimBody = Buffer.from(JSON.stringify({ v: "va-victim" })).toString(
      "base64url",
    );
    const res = await callFeed(`${victimBody}.${sig}`);
    expect(res.status).toBe(404);
    expect(mockBuildIcs).not.toHaveBeenCalled();
  });

  it("404 on a token signed under a DIFFERENT secret (key mismatch)", async () => {
    process.env.NEXTAUTH_SECRET = "attacker-secret";
    const foreign = signCalendarToken("va-777");
    process.env.NEXTAUTH_SECRET = SECRET; // server's real secret

    const res = await callFeed(foreign);
    expect(res.status).toBe(404);
    expect(mockBuildIcs).not.toHaveBeenCalled();
  });

  it("404 on empty and structurally-malformed tokens (no throw, no build)", async () => {
    for (const t of ["", "nodot", ".", "abc.", ".abc"]) {
      const res = await callFeed(t);
      expect(res.status).toBe(404);
    }
    expect(mockBuildIcs).not.toHaveBeenCalled();
  });

  it("404 for a since-DEMOTED VA — and its body is BYTE-IDENTICAL to the bad-token 404", async () => {
    // Valid token, but the VA no longer resolves any scope → builder returns null.
    mockBuildIcs.mockResolvedValue(null);
    const demoted = await callFeed(signCalendarToken("ex-va"));
    expect(demoted.status).toBe(404);
    const demotedBody = await demoted.text();

    // Bad token 404 (builder never called).
    mockBuildIcs.mockClear();
    const bad = await callFeed("garbage.sig");
    expect(bad.status).toBe(404);
    const badBody = await bad.text();

    // Enumeration guard: a valid-token-but-not-a-VA response must be
    // indistinguishable from a forged-token response.
    expect(demotedBody).toBe(badBody);
  });
});

// ───────────────────────────────────────────────────────────────────────────
// 2. middleware — the calendar feed is the ONLY session-less /api/va exemption
// ───────────────────────────────────────────────────────────────────────────
function req(path: string, method = "GET") {
  return new NextRequest(new Request(`https://rippleugc.com${path}`, { method }));
}

describe("middleware — VA session blanket vs. calendar-feed exemption", () => {
  it("LETS a session-less request through /api/va/calendar/* (calendar apps send no auth)", async () => {
    mockGetToken.mockResolvedValue(null); // no session, like Google/Apple's fetch
    const token = signCalendarToken("va-1");
    const res = await middleware(req(`/api/va/calendar/${token}`));
    // Pass-through (NextResponse.next) — NOT the 401/403 the blanket would issue.
    expect(res.status).toBe(200);
    expect(res.status).not.toBe(401);
    expect(res.status).not.toBe(403);
  });

  it("still 401s a session-less request to a NORMAL /api/va route (blanket intact)", async () => {
    mockGetToken.mockResolvedValue(null);
    const res = await middleware(req("/api/va/today"));
    expect(res.status).toBe(401);
  });

  it("still 401s the AUTHED /api/va/calendar-url (look-alike is NOT exempted)", async () => {
    // The exemption uses the trailing-slash form "/api/va/calendar/", so the
    // token-minting endpoint (different segment) stays behind the blanket.
    mockGetToken.mockResolvedValue(null);
    const res = await middleware(req("/api/va/calendar-url"));
    expect(res.status).toBe(401);
  });

  it("still 401s a prefix-adjacent path /api/va/calendarX (no over-broad startsWith)", async () => {
    mockGetToken.mockResolvedValue(null);
    const res = await middleware(req("/api/va/calendarXhijack"));
    expect(res.status).toBe(401);
  });

  it("session-less POST to the feed path is BLOCKED 401 by the VA blanket — the exemption is GET-only", async () => {
    // The public-feed exemption is GET-only: middleware.ts:99 gates it on
    // `req.method === "GET"`. A session-less POST therefore does NOT match the
    // exemption (`isPublicCalendarFeed` is false), so it stays behind the VA
    // blanket and, with no session token, is rejected 401
    // (middleware.ts:310 → :314). The route only exports GET; this proves the
    // middleware opens no non-GET hole for the feed path.
    mockGetToken.mockResolvedValue(null);
    const token = signCalendarToken("va-1");
    // No impersonation cookie → the always-on mutation guard passes, so the
    // request reaches the VA blanket and is refused THERE (401), not earlier.
    const res = await middleware(req(`/api/va/calendar/${token}`, "POST"));
    expect(res.status).toBe(401);
  });

  it("a LOGGED-IN VA hitting the feed path passes the blanket; the route self-authorizes by token", async () => {
    // The exemption is deliberately session-agnostic for the EXACT GET feed
    // path: a session that IS a VA opening the URL in-browser is let through the
    // VA blanket exactly like a session-less calendar client, because
    // middleware.ts:295 `isVa && !isPublicCalendarFeed` is `true && !true` =
    // false. The route then does its OWN HMAC-token auth — there is no bug.
    mockGetToken.mockResolvedValue({ role: "CREATOR", teamMemberships: [{ role: "VA" }] });
    const token = signCalendarToken("va-1");
    const res = await middleware(req(`/api/va/calendar/${token}`));
    expect(res.status).toBe(200);
  });

  it("a FORGED-token GET is passed by the middleware but 404'd by the route — the exemption is token-blind; the route is the guard", async () => {
    // The middleware exemption matches on path SHAPE (single segment) + GET
    // only — it cannot verify the HMAC, so it lets ANY token-shaped GET through
    // (middleware.ts:98-99). Authorization is the ROUTE's job: a forged token
    // verifies to null → 404 and the ICS builder is never reached. This proves
    // the pass-through is NOT itself an authorization: the exemption does not
    // short-circuit a bad token to a served 200.
    mockGetToken.mockResolvedValue(null); // calendar clients send no session
    const good = signCalendarToken("va-1");
    const [body] = good.split(".");
    const forged = `${body}.${"A".repeat(43)}`; // valid shape, wrong signature

    // Middleware: token-blind pass-through (NextResponse.next), never 401/403.
    const mwRes = await middleware(req(`/api/va/calendar/${forged}`));
    expect(mwRes.status).toBe(200);
    expect(mwRes.status).not.toBe(401);
    expect(mwRes.status).not.toBe(403);

    // Route: the real guard rejects the forged token — 404, builder untouched.
    mockBuildIcs.mockResolvedValue("BEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n");
    const routeRes = await callFeed(forged);
    expect(routeRes.status).toBe(404);
    expect(mockBuildIcs).not.toHaveBeenCalled();
  });

  it("a SUB-PATH GET /api/va/calendar/<token>/extra does NOT match the single-segment exemption and stays gated (401)", async () => {
    // The exemption regex is single-segment (`[^/]+$`, middleware.ts:99): an
    // extra path segment does not match, so `isPublicCalendarFeed` is false and
    // the request falls under the VA blanket. Session-less → 401
    // (middleware.ts:310 → :314). Guards against a broadened/`startsWith`
    // exemption that would leak calendar sub-paths past the role gate.
    mockGetToken.mockResolvedValue(null);
    const token = signCalendarToken("va-1");
    const res = await middleware(req(`/api/va/calendar/${token}/extra`));
    expect(res.status).toBe(401);
  });
});

// ───────────────────────────────────────────────────────────────────────────
// 3. GET /api/va/calendar-url — authed token minting (round-trips to caller)
// ───────────────────────────────────────────────────────────────────────────
describe("GET /api/va/calendar-url — signed feed URL for the logged-in VA", () => {
  it("returns URLs whose embedded token round-trips to the CALLER's own vaUserId", async () => {
    mockRequireVa.mockResolvedValue({
      vaUserId: "va-self-42",
      brandId: "b1",
      creatorIds: [],
      error: null,
    });

    const res = await urlGet();
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      httpsUrl: string;
      webcalUrl: string;
      googleAddUrl: string;
    };

    expect(body.httpsUrl).toMatch(
      /^https:\/\/rippleugc\.com\/api\/va\/calendar\/[^/]+$/,
    );
    expect(body.webcalUrl.startsWith("webcal://rippleugc.com/api/va/calendar/")).toBe(
      true,
    );
    expect(body.googleAddUrl).toContain("calendar.google.com");

    // IDOR: the minted token verifies back to the VA who asked — no other id.
    const token = body.httpsUrl.split("/api/va/calendar/")[1];
    expect(verifyCalendarToken(token)).toBe("va-self-42");
  });

  it("propagates requireVa's refusal for a non-VA and mints NO token", async () => {
    const { NextResponse } = await import("next/server");
    mockRequireVa.mockResolvedValue({
      vaUserId: null,
      brandId: null,
      creatorIds: null,
      error: NextResponse.json({ error: "VA access required" }, { status: 403 }),
    });

    const res = await urlGet();
    expect(res.status).toBe(403);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.httpsUrl).toBeUndefined();
    expect(body.webcalUrl).toBeUndefined();
    expect(body.error).toBe("VA access required");
  });
});
