/**
 * Middleware — TEAM-invite accept-surface exemption (multi-seat, 2026-08-18).
 *
 * Owner: "Editors should be able to have a platform pool seat and a brand seat
 * and Community seat. It's not that any seat loses. They can co-exist."
 *
 * Without this exemption they cannot co-exist in practice. An account that
 * already holds an editor seat is confined to /editor, and /team-invite/[token]
 * is outside that surface — so an existing editor clicking a SECOND org's
 * invite link was silently redirected to /editor and could never accept it.
 * That also made the join-time disclosure of an org's `editorsExclusive`
 * setting unreachable, since it lives on exactly that screen and must be read
 * BEFORE acceptance.
 *
 * Scoped exactly like the isVaInviteAcceptSurface precedent (method + a single
 * token segment): the landing page, its metadata GET and the accept POST. The
 * invite-MANAGEMENT surfaces stay confined.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mockGetToken = vi.hoisted(() => vi.fn());

vi.mock("next-auth/jwt", () => ({
  getToken: (...args: unknown[]) => mockGetToken(...args),
}));

import { middleware } from "@/middleware";

/** An account that already holds ONE editor seat — the confined case. */
const EDITOR_TOKEN = {
  role: "CREATOR",
  teamMemberships: [{ role: "EDITOR", orgType: "COMMUNITY" }],
};

/** An account already holding TWO editor seats, going for a third. */
const MULTI_SEAT_EDITOR_TOKEN = {
  role: "CREATOR",
  teamMemberships: [
    { role: "EDITOR", orgType: "COMMUNITY" },
    { role: "HEAD_EDITOR", orgType: "BRAND" },
  ],
};

function reqFor(path: string, method = "GET"): NextRequest {
  return new NextRequest(new Request(`https://app.test${path}`, { method }));
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("middleware — team-invite accept surface, EXISTING editor (second seat)", () => {
  beforeEach(() => {
    mockGetToken.mockResolvedValue(EDITOR_TOKEN);
  });

  it("REGRESSION: does not bounce a logged-in editor off the /team-invite landing page", async () => {
    const res = await middleware(reqFor("/team-invite/rawTok123"));
    // A redirect here is the bug: the editor lands back on /editor and the
    // second org's invite is unusable.
    expect(res.headers.get("location")).toBeNull();
    expect(res.status).toBe(200);
  });

  it("lets a logged-in editor GET the invite metadata (which carries the disclosure)", async () => {
    const res = await middleware(reqFor("/api/team-invite/rawTok123"));
    expect(res.status).toBe(200);
  });

  it("lets a logged-in editor POST the accept API", async () => {
    const res = await middleware(
      reqFor("/api/team-invite/rawTok123/accept", "POST"),
    );
    expect(res.status).toBe(200);
  });

  it("works for an editor who ALREADY holds two seats (a third is still allowed)", async () => {
    mockGetToken.mockResolvedValue(MULTI_SEAT_EDITOR_TOKEN);
    expect(
      (await middleware(reqFor("/team-invite/rawTok123"))).status,
    ).toBe(200);
    expect(
      (await middleware(reqFor("/api/team-invite/rawTok123/accept", "POST")))
        .status,
    ).toBe(200);
  });
});

/** A VA seat holder: confined to /va by the VA block, which BUG 2 had missed. */
const VA_TOKEN = {
  role: "CREATOR",
  teamMemberships: [{ role: "VA", orgType: "BRAND" }],
};

describe("middleware — team-invite accept surface, EXISTING VA", () => {
  beforeEach(() => {
    mockGetToken.mockResolvedValue(VA_TOKEN);
  });

  it("REGRESSION: a VA reaches the /team-invite landing page", async () => {
    const res = await middleware(reqFor("/team-invite/rawTok123"));
    expect(res.headers.get("location")).toBeNull();
    expect(res.status).toBe(200);
  });

  it("admits a VA to the invite metadata GET", async () => {
    expect((await middleware(reqFor("/api/team-invite/rawTok123"))).status).toBe(
      200,
    );
  });

  it("admits a VA to the accept POST", async () => {
    const res = await middleware(
      reqFor("/api/team-invite/rawTok123/accept", "POST"),
    );
    expect(res.status).toBe(200);
  });

  it("keeps a VA confined everywhere else (invite MANAGEMENT, nested path)", async () => {
    expect(
      (await middleware(reqFor("/api/brand/team/invite-link", "POST"))).status,
    ).toBe(403);
    const nested = await middleware(reqFor("/team-invite/rawTok123/extra"));
    expect(nested.headers.get("location")).toContain("/va");
  });
});

describe("middleware — the exemption stays TIGHTLY scoped", () => {
  beforeEach(() => {
    mockGetToken.mockResolvedValue(EDITOR_TOKEN);
  });

  it("keeps invite MANAGEMENT confined (POST /api/brand/team/invite-link)", async () => {
    const res = await middleware(
      reqFor("/api/brand/team/invite-link", "POST"),
    );
    expect(res.status).toBe(403);
  });

  it("keeps the team collection confined (GET /api/brand/team)", async () => {
    const res = await middleware(reqFor("/api/brand/team"));
    expect(res.status).toBe(403);
  });

  it("does NOT exempt POST to the metadata path (method-scoped)", async () => {
    const res = await middleware(reqFor("/api/team-invite/rawTok123", "POST"));
    expect(res.status).toBe(403);
  });

  it("does NOT exempt a nested path beyond one token segment", async () => {
    const res = await middleware(reqFor("/team-invite/rawTok123/extra"));
    expect(res.headers.get("location")).toContain("/editor");
  });

  it("does NOT exempt an arbitrary sub-route under the accept path", async () => {
    const res = await middleware(
      reqFor("/api/team-invite/rawTok123/accept/elevate", "POST"),
    );
    expect(res.status).toBe(403);
  });
});
