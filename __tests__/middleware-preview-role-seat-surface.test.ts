/**
 * Middleware exemption letting an org OWNER reach the SURFACE of the team-member
 * seat they are previewing (`rc_preview_role`).
 *
 * An owner's JWT carries no EDITOR/VA team-membership claim, so the coarse
 * /editor and /va gates ejected them to /dashboard the instant a preview
 * started — the preview began, the banner appeared, and the workspace never
 * loaded. That is the reported "view-as is super inaccurate".
 *
 * ⚠️ VERIFIED, NOT MERELY PRESENT. This flag is an AUTHORIZATION input, so a
 * cookie any logged-in staff seat could mint with
 * `document.cookie = "rc_preview_role=x"` must exempt NOTHING — the same
 * escalation class as __tests__/middleware-admin-impersonation-forgery.test.ts.
 * These tests therefore carry REAL signed tokens, and pin that a forged one and
 * a token minted for a DIFFERENT audience both fail.
 *
 * Middleware is the COARSE gate only: it proves the cookie is ours and names
 * the seat role. Who holds it, whether they own that org, whether the audit row
 * is live and whether the seat still exists are re-checked server-side on every
 * request (lib/org/preview-role-session.ts). Edge has no Prisma.
 */
import { describe, it, expect, vi, beforeEach, beforeAll } from "vitest";
import { NextRequest } from "next/server";

process.env.NEXTAUTH_SECRET = "test-secret-for-middleware-preview-role-tests";

import {
  PREVIEW_ROLE_COOKIE,
  signPreviewRoleToken,
  type PreviewRole,
} from "@/lib/org/preview-role-cookie";
import { signAdminImpersonationToken } from "@/lib/admin/impersonation-cookie";

const mockGetToken = vi.hoisted(() => vi.fn());
vi.mock("next-auth/jwt", () => ({
  getToken: (...args: unknown[]) => mockGetToken(...args),
}));

import { middleware } from "@/middleware";

const tokens: Partial<Record<PreviewRole, string>> = {};
/** A validly signed token for the WRONG surface (admin act-as audience). */
let WRONG_AUDIENCE = "";

beforeAll(async () => {
  for (const role of ["EDITOR", "HEAD_EDITOR", "VA", "MANAGER"] as const) {
    tokens[role] = await signPreviewRoleToken({
      previewId: "prev-1",
      orgId: "org-a",
      orgKind: "brand",
      role,
      targetUserId: "member-1",
    });
  }
  WRONG_AUDIENCE = await signAdminImpersonationToken({
    sessionId: "audit-1",
    adminId: "admin-1",
    targetUserId: "member-1",
  });
});

function reqFor(path: string, cookie?: string): NextRequest {
  const headers = cookie ? { cookie } : undefined;
  return new NextRequest(new Request(`https://app.test${path}`, { headers }));
}

const previewCookie = (role: PreviewRole) =>
  `${PREVIEW_ROLE_COOKIE}=${tokens[role]}`;

describe("middleware — previewed seat surface", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // An org owner: role BRAND, no staff seats of their own.
    mockGetToken.mockResolvedValue({ role: "BRAND", teamMemberships: [] });
  });

  it("BASELINE: an owner with no preview is still ejected from /editor", async () => {
    const res = await middleware(reqFor("/editor"));
    expect(res.status).toBe(307);
    expect(res.headers.get("location") ?? "").toContain("/dashboard");
  });

  it("BASELINE: an owner with no preview is still ejected from /va", async () => {
    const res = await middleware(reqFor("/va"));
    expect(res.status).toBe(307);
    expect(res.headers.get("location") ?? "").toContain("/dashboard");
  });

  it.each(["EDITOR", "HEAD_EDITOR"] as const)(
    "lets an owner previewing a %s seat through /editor",
    async (role) => {
      const res = await middleware(reqFor("/editor", previewCookie(role)));
      expect(res.headers.get("location")).toBeNull();
      expect(res.status).toBe(200);
    },
  );

  it("lets an owner previewing an EDITOR seat through GET /api/editor", async () => {
    const res = await middleware(
      reqFor("/api/editor/planner", previewCookie("EDITOR")),
    );
    expect(res.headers.get("location")).toBeNull();
    expect(res.status).toBe(200);
  });

  it("lets an owner previewing a VA seat through /va", async () => {
    const res = await middleware(reqFor("/va", previewCookie("VA")));
    expect(res.headers.get("location")).toBeNull();
    expect(res.status).toBe(200);
  });

  it("lets an owner previewing a VA seat through GET /api/va", async () => {
    const res = await middleware(
      reqFor("/api/va/creators", previewCookie("VA")),
    );
    expect(res.headers.get("location")).toBeNull();
    expect(res.status).toBe(200);
  });

  // ── The role filter is a boundary, not a nicety ────────────────────────────
  it("ROLE FILTER: a VA preview does NOT open /editor", async () => {
    const res = await middleware(reqFor("/editor", previewCookie("VA")));
    expect(res.status).toBe(307);
    expect(res.headers.get("location") ?? "").toContain("/dashboard");
  });

  it("ROLE FILTER: an EDITOR preview does NOT open /va", async () => {
    const res = await middleware(reqFor("/va", previewCookie("EDITOR")));
    expect(res.status).toBe(307);
    expect(res.headers.get("location") ?? "").toContain("/dashboard");
  });

  it("ROLE FILTER: a MANAGER preview opens neither staff workspace", async () => {
    for (const path of ["/editor", "/va"]) {
      const res = await middleware(reqFor(path, previewCookie("MANAGER")));
      expect(res.status).toBe(307);
    }
  });

  // ── Forgery ───────────────────────────────────────────────────────────────
  it("FORGED: a hand-written cookie value exempts nothing", async () => {
    const res = await middleware(
      reqFor("/editor", `${PREVIEW_ROLE_COOKIE}=not-a-real-token`),
    );
    expect(res.status).toBe(307);
    expect(res.headers.get("location") ?? "").toContain("/dashboard");
  });

  it("WRONG AUDIENCE: an admin act-as token replayed under this name exempts nothing", async () => {
    const res = await middleware(
      reqFor("/editor", `${PREVIEW_ROLE_COOKIE}=${WRONG_AUDIENCE}`),
    );
    expect(res.status).toBe(307);
  });

  // ── Read-only stays read-only ─────────────────────────────────────────────
  it("READ-ONLY: a non-GET is still refused 403 while previewing", async () => {
    const req = new NextRequest(
      new Request("https://app.test/api/editor/planner", {
        method: "POST",
        headers: { cookie: previewCookie("EDITOR") },
      }),
    );
    const res = await middleware(req);
    expect(res.status).toBe(403);
  });

  it("does not disturb a REAL editor's own confinement", async () => {
    mockGetToken.mockResolvedValue({
      role: "CREATOR",
      teamMemberships: [{ role: "EDITOR" }],
    });
    const res = await middleware(reqFor("/brand/dashboard"));
    expect(res.status).toBe(307);
    expect(res.headers.get("location") ?? "").toContain("/editor");
  });
});
