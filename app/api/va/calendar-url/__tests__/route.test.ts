/**
 * app/api/va/calendar-url/__tests__/route.test.ts — adversarial tests for
 * GET /api/va/calendar-url (Increment 7 / §4b).
 *
 * This authed endpoint mints and returns the per-VA subscribable feed URL ONLY
 * to the logged-in VA. It is the counterpart to the token-guarded public feed:
 * it STAYS behind `requireVa` (session blanket) and hands the caller a URL whose
 * embedded HMAC token verifies back to THAT VA — never another's.
 *
 * FOCUS (what a wrong implementation must FAIL on):
 *  - Non-VA / unauthenticated → the requireVa error response verbatim (401/403),
 *    and CRUCIALLY no token or feed URL leaked in the error body.
 *  - Logged-in VA → 200 with { httpsUrl, webcalUrl, googleAddUrl }; the token in
 *    the URL verifies (real HMAC) back to the SAME vaUserId.
 *  - IDOR: VA-A's URL must never contain VA-B's token; distinct VAs → distinct
 *    tokens; the token decodes/verifies to the acting VA only.
 *  - URL shape: base from NEXTAUTH_URL (trailing slash stripped), feed path under
 *    the `/api/va/calendar/` exemption, webcal:// scheme swap, google cid encode.
 *  - A zero-assignment (freshly invited) VA is NOT gated — still gets a URL.
 *
 * The real calendar-token module is used (NOT mocked) so the token round-trip is
 * a genuine HMAC verification, not a stub. Only requireVa (session + Prisma) is
 * mocked, matching the existing editor route tests.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { NextResponse } from "next/server";

const mockRequireVa = vi.hoisted(() => vi.fn());
vi.mock("@/lib/va/auth", () => ({ requireVa: () => mockRequireVa() }));

import { GET } from "../route";
import {
  signCalendarToken,
  verifyCalendarToken,
} from "@/lib/va/calendar-token";

const SECRET = "test-nextauth-secret";

function vaSuccess(vaUserId: string, creatorIds: string[] = ["c-1"]) {
  return { vaUserId, brandId: "brand-1", creatorIds, error: null };
}

/** Pull the raw feed token out of the returned https feed URL. */
function tokenFromUrl(httpsUrl: string): string {
  const marker = "/api/va/calendar/";
  const idx = httpsUrl.indexOf(marker);
  return idx === -1 ? "" : httpsUrl.slice(idx + marker.length);
}

beforeEach(() => {
  vi.clearAllMocks();
  process.env.NEXTAUTH_SECRET = SECRET;
  delete process.env.CALENDAR_TOKEN_SECRET;
  process.env.NEXTAUTH_URL = "https://app.rippleugc.com";
});

afterEach(() => {
  delete process.env.CALENDAR_TOKEN_SECRET;
});

describe("GET /api/va/calendar-url — authorization gate", () => {
  it("returns the requireVa 401 verbatim and leaks NO feed URL/token", async () => {
    mockRequireVa.mockResolvedValue({
      vaUserId: null,
      brandId: null,
      creatorIds: null,
      error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
    });

    const res = await GET();
    expect(res.status).toBe(401);

    const body = await res.json();
    expect(body).toEqual({ error: "Unauthorized" });
    // The unauthenticated caller must NOT receive a mintable feed URL/token.
    expect(body).not.toHaveProperty("httpsUrl");
    expect(body).not.toHaveProperty("webcalUrl");
    expect(body).not.toHaveProperty("googleAddUrl");
    expect(JSON.stringify(body)).not.toContain("/api/va/calendar/");
  });

  it("returns 403 for an authenticated NON-VA (creator/manager) with no token", async () => {
    mockRequireVa.mockResolvedValue({
      vaUserId: null,
      brandId: null,
      creatorIds: null,
      error: NextResponse.json({ error: "VA access required" }, { status: 403 }),
    });

    const res = await GET();
    expect(res.status).toBe(403);

    const body = await res.json();
    expect(body).toEqual({ error: "VA access required" });
    expect(body).not.toHaveProperty("httpsUrl");
    expect(JSON.stringify(body)).not.toContain("webcal://");
  });
});

describe("GET /api/va/calendar-url — signed URL for the logged-in VA", () => {
  it("returns 200 with a feed URL whose token verifies back to THIS VA", async () => {
    mockRequireVa.mockResolvedValue(vaSuccess("va-alice"));

    const res = await GET();
    expect(res.status).toBe(200);

    const body = await res.json();
    expect(body).toHaveProperty("httpsUrl");
    expect(body).toHaveProperty("webcalUrl");
    expect(body).toHaveProperty("googleAddUrl");

    // Feed lives under the middleware-EXEMPT `/api/va/calendar/` prefix.
    expect(body.httpsUrl).toContain("/api/va/calendar/");

    const token = tokenFromUrl(body.httpsUrl);
    expect(token.length).toBeGreaterThan(0);
    // A path token must never contain a slash (would break routing / the exempt
    // prefix match). base64url + "." only.
    expect(token).not.toContain("/");

    // The load-bearing assertion: the embedded HMAC token resolves to the SAME
    // vaUserId requireVa authenticated — not a forgery, not another VA.
    expect(verifyCalendarToken(token)).toBe("va-alice");
    expect(verifyCalendarToken(token)).not.toBe("va-bob");
  });

  it("embeds the DETERMINISTIC token — matches an independent sign() of this VA", async () => {
    mockRequireVa.mockResolvedValue(vaSuccess("va-alice"));

    const res = await GET();
    const body = await res.json();
    // The URL must carry EXACTLY signCalendarToken(vaUserId), not some other
    // derivation, so a re-subscribe produces the identical stable URL.
    expect(tokenFromUrl(body.httpsUrl)).toBe(signCalendarToken("va-alice"));
  });

  it("does NOT expose another VA's token (IDOR): distinct VAs → distinct tokens", async () => {
    mockRequireVa.mockResolvedValue(vaSuccess("va-alice"));
    const aliceBody = await (await GET()).json();

    mockRequireVa.mockResolvedValue(vaSuccess("va-bob"));
    const bobBody = await (await GET()).json();

    const aliceToken = tokenFromUrl(aliceBody.httpsUrl);
    const bobToken = tokenFromUrl(bobBody.httpsUrl);

    expect(aliceToken).not.toBe(bobToken);
    // Alice's URL must contain NEITHER Bob's token NOR resolve to Bob.
    expect(aliceBody.httpsUrl).not.toContain(bobToken);
    expect(verifyCalendarToken(aliceToken)).toBe("va-alice");
    expect(verifyCalendarToken(bobToken)).toBe("va-bob");
  });

  it("does NOT gate a zero-assignment (freshly invited) VA — still returns a URL", async () => {
    mockRequireVa.mockResolvedValue(vaSuccess("va-fresh", []));

    const res = await GET();
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(verifyCalendarToken(tokenFromUrl(body.httpsUrl))).toBe("va-fresh");
  });
});

describe("GET /api/va/calendar-url — URL construction", () => {
  it("uses NEXTAUTH_URL as the base and strips a trailing slash (no //)", async () => {
    process.env.NEXTAUTH_URL = "https://app.example.com/";
    mockRequireVa.mockResolvedValue(vaSuccess("va-alice"));

    const body = await (await GET()).json();
    expect(body.httpsUrl).toMatch(
      /^https:\/\/app\.example\.com\/api\/va\/calendar\/[^/]+$/,
    );
    // No accidental double slash from the trailing-slash base.
    expect(body.httpsUrl).not.toContain("com//api");
  });

  it("falls back to https://rippleugc.com when NEXTAUTH_URL is unset", async () => {
    delete process.env.NEXTAUTH_URL;
    mockRequireVa.mockResolvedValue(vaSuccess("va-alice"));

    const body = await (await GET()).json();
    expect(body.httpsUrl.startsWith("https://rippleugc.com/api/va/calendar/")).toBe(
      true,
    );
    expect(body.webcalUrl.startsWith("webcal://rippleugc.com/api/va/calendar/")).toBe(
      true,
    );
  });

  it("derives webcalUrl by swapping the http(s) scheme for webcal://", async () => {
    mockRequireVa.mockResolvedValue(vaSuccess("va-alice"));

    const body = await (await GET()).json();
    expect(body.webcalUrl.startsWith("webcal://")).toBe(true);
    // Same host + path + token, only the scheme differs.
    expect(body.webcalUrl).toBe(
      body.httpsUrl.replace(/^https?:\/\//, "webcal://"),
    );
    // The webcal URL must still carry the SAME verifiable token.
    expect(verifyCalendarToken(tokenFromUrl(body.webcalUrl))).toBe("va-alice");
  });

  it("percent-encodes the webcal URL inside the Google add-by-URL cid param", async () => {
    mockRequireVa.mockResolvedValue(vaSuccess("va-alice"));

    const body = await (await GET()).json();
    expect(body.googleAddUrl).toBe(
      `https://calendar.google.com/calendar/r?cid=${encodeURIComponent(
        body.webcalUrl,
      )}`,
    );
    // The raw `webcal://` scheme colon+slashes MUST be encoded, not literal, so
    // Google parses the cid as a single value.
    expect(body.googleAddUrl).toContain("cid=webcal%3A%2F%2F");
    expect(body.googleAddUrl).not.toContain("cid=webcal://");
  });
});

describe("GET /api/va/calendar-url — secret sourcing", () => {
  it("mints a token verifiable under a dedicated CALENDAR_TOKEN_SECRET", async () => {
    process.env.CALENDAR_TOKEN_SECRET = "dedicated-secret";
    mockRequireVa.mockResolvedValue(vaSuccess("va-alice"));

    const body = await (await GET()).json();
    const token = tokenFromUrl(body.httpsUrl);
    // Verifies while the dedicated secret is present...
    expect(verifyCalendarToken(token)).toBe("va-alice");
    // ...and STOPS verifying once only NEXTAUTH_SECRET remains (proves the mint
    // used the dedicated secret, not the fallback).
    delete process.env.CALENDAR_TOKEN_SECRET;
    expect(verifyCalendarToken(token)).toBeNull();
  });
});
