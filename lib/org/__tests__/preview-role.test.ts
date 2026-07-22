/**
 * Unit tests for applyPreviewRoleCap — the server enforcement chokepoint for
 * "Preview as a team-member role".
 *
 * Pins every security invariant: monotonic-down only; org+orgKind-bound;
 * precedence (admin/view-as cookies win, no nesting); live-seat + live-audit
 * re-check; fail-closed to no-cap on a DB error or missing request scope;
 * byte-identical off-preview.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  PREVIEW_ROLE_COOKIE,
  type PreviewRoleClaim,
} from "@/lib/org/preview-role-cookie";
import { IMPERSONATION_COOKIE } from "@/lib/community/cookie";
import { ADMIN_IMPERSONATION_COOKIE } from "@/lib/admin/impersonation-cookie";

const mockCookies = vi.hoisted(() => vi.fn());
vi.mock("next/headers", () => ({ cookies: () => mockCookies() }));

const mockPrisma = vi.hoisted(() => ({
  previewRoleSession: { findFirst: vi.fn() },
  brandTeamMember: { findUnique: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

const mockVerify = vi.hoisted(() => vi.fn());
vi.mock("@/lib/org/preview-role-cookie", async (orig) => {
  const actual = (await orig()) as Record<string, unknown>;
  return { ...actual, verifyPreviewRoleToken: (t: unknown) => mockVerify(t) };
});

import { applyPreviewRoleCap } from "@/lib/org/preview-role";

const ORG = "org-1";

const CLAIM: PreviewRoleClaim = {
  previewId: "prev-1",
  orgId: ORG,
  orgKind: "brand",
  role: "VA",
  targetUserId: "member-1",
};

/** Build a cookie store whose .get returns a value for the named cookies. */
function cookieStore(present: Record<string, string>) {
  return {
    get: (name: string) =>
      name in present ? { value: present[name] } : undefined,
  };
}

/** The happy path: only the preview cookie present, verify → CLAIM, live seat. */
function seedLivePreview(claim: PreviewRoleClaim = CLAIM) {
  mockCookies.mockReturnValue(cookieStore({ [PREVIEW_ROLE_COOKIE]: "tok" }));
  mockVerify.mockResolvedValue(claim);
  mockPrisma.previewRoleSession.findFirst.mockResolvedValue({ id: claim.previewId });
  mockPrisma.brandTeamMember.findUnique.mockResolvedValue({ role: "VA" });
}

beforeEach(() => {
  // resetAllMocks (not clearAllMocks) so a prior test's mockResolvedValue does
  // not bleed into the next — each test seeds exactly the mocks it needs.
  vi.resetAllMocks();
});

describe("applyPreviewRoleCap", () => {
  it("caps OWNER → MANAGER for a valid, live preview bound to this org", async () => {
    seedLivePreview();
    expect(await applyPreviewRoleCap(ORG, "BRAND", "OWNER")).toBe("MANAGER");
    expect(mockPrisma.previewRoleSession.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "prev-1", orgId: ORG, endedAt: null } }),
    );
  });

  it("MONOTONIC-DOWN: a non-owner seat is returned unchanged (never escalated, no cookie read)", async () => {
    seedLivePreview();
    expect(await applyPreviewRoleCap(ORG, "BRAND", "MANAGER")).toBe("MANAGER");
    expect(mockCookies).not.toHaveBeenCalled();
  });

  it("OFF-PREVIEW: no cookie → unchanged OWNER", async () => {
    mockCookies.mockReturnValue(cookieStore({}));
    expect(await applyPreviewRoleCap(ORG, "BRAND", "OWNER")).toBe("OWNER");
  });

  it("PRECEDENCE: an admin act-as cookie present → no cap (real impersonation wins)", async () => {
    mockCookies.mockReturnValue(
      cookieStore({
        [PREVIEW_ROLE_COOKIE]: "tok",
        [ADMIN_IMPERSONATION_COOKIE]: "admintok",
      }),
    );
    mockVerify.mockResolvedValue(CLAIM);
    expect(await applyPreviewRoleCap(ORG, "BRAND", "OWNER")).toBe("OWNER");
    // Never even validates the preview claim when a real impersonation is live.
    expect(mockPrisma.previewRoleSession.findFirst).not.toHaveBeenCalled();
  });

  it("PRECEDENCE: a View-as cookie present → no cap", async () => {
    mockCookies.mockReturnValue(
      cookieStore({
        [PREVIEW_ROLE_COOKIE]: "tok",
        [IMPERSONATION_COOKIE]: "viewastok",
      }),
    );
    mockVerify.mockResolvedValue(CLAIM);
    expect(await applyPreviewRoleCap(ORG, "BRAND", "OWNER")).toBe("OWNER");
  });

  it("ORG-BOUND: a cookie minted for a DIFFERENT org does not cap", async () => {
    seedLivePreview({ ...CLAIM, orgId: "other-org" });
    expect(await applyPreviewRoleCap(ORG, "BRAND", "OWNER")).toBe("OWNER");
    expect(mockPrisma.previewRoleSession.findFirst).not.toHaveBeenCalled();
  });

  it("ORGKIND-BOUND: a community cookie does not cap a brand-resolved session", async () => {
    seedLivePreview({ ...CLAIM, orgKind: "community" });
    expect(await applyPreviewRoleCap(ORG, "BRAND", "OWNER")).toBe("OWNER");
  });

  it("orgKind check is skipped when the caller passes no kind (orgId still binds)", async () => {
    seedLivePreview({ ...CLAIM, orgKind: "community" });
    // requireBrandOwner path resolves with no orgKind — orgId binding suffices.
    expect(await applyPreviewRoleCap(ORG, undefined, "OWNER")).toBe("MANAGER");
  });

  it("LIVE-AUDIT: an ENDED preview (no live row) does not cap", async () => {
    seedLivePreview();
    mockPrisma.previewRoleSession.findFirst.mockResolvedValue(null);
    expect(await applyPreviewRoleCap(ORG, "BRAND", "OWNER")).toBe("OWNER");
  });

  it("LIVE-SEAT: a removed target seat does not cap", async () => {
    seedLivePreview();
    mockPrisma.brandTeamMember.findUnique.mockResolvedValue(null);
    expect(await applyPreviewRoleCap(ORG, "BRAND", "OWNER")).toBe("OWNER");
  });

  it("LIVE-SEAT: a target seat that is OWNER does not cap (defensive)", async () => {
    seedLivePreview();
    mockPrisma.brandTeamMember.findUnique.mockResolvedValue({ role: "OWNER" });
    expect(await applyPreviewRoleCap(ORG, "BRAND", "OWNER")).toBe("OWNER");
  });

  it("FAIL-CLOSED: a DB error returns the original OWNER (no spurious cap)", async () => {
    seedLivePreview();
    mockPrisma.previewRoleSession.findFirst.mockRejectedValue(new Error("db down"));
    expect(await applyPreviewRoleCap(ORG, "BRAND", "OWNER")).toBe("OWNER");
  });

  it("NO REQUEST SCOPE: cookies() throwing returns the original OWNER", async () => {
    mockCookies.mockImplementation(() => {
      throw new Error("called outside a request scope");
    });
    expect(await applyPreviewRoleCap(ORG, "BRAND", "OWNER")).toBe("OWNER");
  });
});
