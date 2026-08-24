/**
 * Unit tests for `resolveLivePreviewRole` — the authorisation boundary that
 * lets an org owner open a team member's OWN workspace (/editor, /va) under the
 * existing read-only "Preview as a team-member role" cookie.
 *
 * This resolver decides whether a request ACTS AS another user's seat, so every
 * test here is a security test. The headline one is the CROSS-ORG NEGATIVE
 * CONTROL: a leader of org B holding a (validly signed) cookie minted for org A
 * must resolve to nothing. A happy path alone would not prove that.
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
  user: { findUnique: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

const mockVerify = vi.hoisted(() => vi.fn());
vi.mock("@/lib/org/preview-role-cookie", async (orig) => {
  const actual = (await orig()) as Record<string, unknown>;
  return { ...actual, verifyPreviewRoleToken: (t: unknown) => mockVerify(t) };
});

import { resolveLivePreviewRole } from "@/lib/org/preview-role-session";

const ORG_A = "org-a";
const ORG_B = "org-b";
/** The org's OWN login — `userId === orgId` is how an org account owns itself. */
const OWNER_A = ORG_A;
const EDITOR_ROLES = ["EDITOR", "HEAD_EDITOR"] as const;

const EDITOR_CLAIM: PreviewRoleClaim = {
  previewId: "prev-1",
  orgId: ORG_A,
  orgKind: "brand",
  role: "EDITOR",
  targetUserId: "editor-1",
};

function cookieStore(present: Record<string, string>) {
  return {
    get: (name: string) =>
      name in present ? { value: present[name] } : undefined,
  };
}

/**
 * Seed the fully-valid path: only the preview cookie present, the token
 * verifies to `claim`, the audit row is live, the org is a real BRAND-role org,
 * and the target still holds the claimed seat.
 *
 * `viewerSeat` is what `brandTeamMember.findUnique` returns for the VIEWER; the
 * TARGET lookup is keyed separately below.
 */
function seedValid(
  claim: PreviewRoleClaim = EDITOR_CLAIM,
  opts: { viewerSeat?: { role: string } | null; targetSeat?: { role: string } | null } = {},
) {
  mockCookies.mockReturnValue(cookieStore({ [PREVIEW_ROLE_COOKIE]: "tok" }));
  mockVerify.mockResolvedValue(claim);
  mockPrisma.previewRoleSession.findFirst.mockResolvedValue({
    id: claim.previewId,
  });
  mockPrisma.user.findUnique.mockResolvedValue({ id: claim.orgId, role: "BRAND" });
  const targetSeat =
    opts.targetSeat === undefined ? { role: claim.role } : opts.targetSeat;
  const viewerSeat = opts.viewerSeat ?? null;
  mockPrisma.brandTeamMember.findUnique.mockImplementation(
    (args: { where: { brandId_userId: { userId: string } } }) =>
      Promise.resolve(
        args.where.brandId_userId.userId === claim.targetUserId
          ? targetSeat
          : viewerSeat,
      ),
  );
}

beforeEach(() => {
  vi.resetAllMocks();
});

describe("resolveLivePreviewRole", () => {
  it("resolves the seat for the org's OWN login previewing an EDITOR", async () => {
    seedValid();
    await expect(
      resolveLivePreviewRole(OWNER_A, EDITOR_ROLES),
    ).resolves.toEqual({ ...EDITOR_CLAIM, readOnly: true });
  });

  it("resolves for a team OWNER seat (not just the org account itself)", async () => {
    seedValid(EDITOR_CLAIM, { viewerSeat: { role: "OWNER" } });
    await expect(
      resolveLivePreviewRole("human-owner", EDITOR_ROLES),
    ).resolves.toEqual({ ...EDITOR_CLAIM, readOnly: true });
  });

  // ── THE NEGATIVE CONTROL ──────────────────────────────────────────────────
  it("CROSS-ORG: a leader of org B cannot use a cookie minted for org A", async () => {
    // The token is genuinely signed and the audit row for org A is live — the
    // ONLY thing wrong is who is presenting it. Org B's owner holds no OWNER
    // standing on org A, so the viewer lookup for them on org A finds nothing.
    seedValid(EDITOR_CLAIM, { viewerSeat: null });
    await expect(
      resolveLivePreviewRole(ORG_B, EDITOR_ROLES),
    ).resolves.toBeNull();
  });

  it("CROSS-ORG: every DB read is keyed to the COOKIE's org, never the viewer's", async () => {
    seedValid();
    await resolveLivePreviewRole(OWNER_A, EDITOR_ROLES);
    expect(mockPrisma.previewRoleSession.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "prev-1", orgId: ORG_A, endedAt: null },
      }),
    );
    for (const call of mockPrisma.brandTeamMember.findUnique.mock.calls) {
      expect(call[0].where.brandId_userId.brandId).toBe(ORG_A);
    }
  });

  it("NOT AN OWNER: a MANAGER of the org gets nothing, even with a live cookie", async () => {
    seedValid(EDITOR_CLAIM, { viewerSeat: { role: "MANAGER" } });
    await expect(
      resolveLivePreviewRole("manager-1", EDITOR_ROLES),
    ).resolves.toBeNull();
  });

  it("ROLE FILTER: a VA preview never resolves on the EDITOR surface", async () => {
    seedValid({ ...EDITOR_CLAIM, role: "VA" });
    await expect(
      resolveLivePreviewRole(OWNER_A, EDITOR_ROLES),
    ).resolves.toBeNull();
  });

  it("ROLE FILTER: an EDITOR preview never resolves on the VA surface", async () => {
    seedValid();
    await expect(resolveLivePreviewRole(OWNER_A, ["VA"])).resolves.toBeNull();
  });

  it("LIVE SEAT: a target whose seat was removed stops the preview", async () => {
    seedValid(EDITOR_CLAIM, { targetSeat: null });
    await expect(
      resolveLivePreviewRole(OWNER_A, EDITOR_ROLES),
    ).resolves.toBeNull();
  });

  it("LIVE SEAT: a target demoted to a DIFFERENT role stops the preview", async () => {
    seedValid(EDITOR_CLAIM, { targetSeat: { role: "MANAGER" } });
    await expect(
      resolveLivePreviewRole(OWNER_A, EDITOR_ROLES),
    ).resolves.toBeNull();
  });

  it("NEVER ESCALATES: an OWNER target seat is refused", async () => {
    seedValid(EDITOR_CLAIM, { targetSeat: { role: "OWNER" } });
    await expect(
      resolveLivePreviewRole(OWNER_A, EDITOR_ROLES),
    ).resolves.toBeNull();
  });

  it("LIVE AUDIT: an ended preview session stops the preview", async () => {
    seedValid();
    mockPrisma.previewRoleSession.findFirst.mockResolvedValue(null);
    await expect(
      resolveLivePreviewRole(OWNER_A, EDITOR_ROLES),
    ).resolves.toBeNull();
  });

  it("ORG SANITY: a non-BRAND org row stops the preview", async () => {
    seedValid();
    mockPrisma.user.findUnique.mockResolvedValue({ id: ORG_A, role: "CREATOR" });
    await expect(
      resolveLivePreviewRole(OWNER_A, EDITOR_ROLES),
    ).resolves.toBeNull();
  });

  it("PRECEDENCE: an admin act-as cookie wins (no nesting, no cookie verify)", async () => {
    seedValid();
    mockCookies.mockReturnValue(
      cookieStore({
        [PREVIEW_ROLE_COOKIE]: "tok",
        [ADMIN_IMPERSONATION_COOKIE]: "admin",
      }),
    );
    await expect(
      resolveLivePreviewRole(OWNER_A, EDITOR_ROLES),
    ).resolves.toBeNull();
    expect(mockVerify).not.toHaveBeenCalled();
  });

  it("PRECEDENCE: a leader View-as cookie wins (no nesting)", async () => {
    seedValid();
    mockCookies.mockReturnValue(
      cookieStore({
        [PREVIEW_ROLE_COOKIE]: "tok",
        [IMPERSONATION_COOKIE]: "viewas",
      }),
    );
    await expect(
      resolveLivePreviewRole(OWNER_A, EDITOR_ROLES),
    ).resolves.toBeNull();
    expect(mockVerify).not.toHaveBeenCalled();
  });

  it("NEVER A SELF-SWAP: a claim targeting the viewer resolves to nothing", async () => {
    seedValid({ ...EDITOR_CLAIM, targetUserId: OWNER_A });
    await expect(
      resolveLivePreviewRole(OWNER_A, EDITOR_ROLES),
    ).resolves.toBeNull();
  });

  it("OFF-PREVIEW: no cookie → null, and no DB read at all", async () => {
    mockCookies.mockReturnValue(cookieStore({}));
    mockVerify.mockResolvedValue(null);
    await expect(
      resolveLivePreviewRole(OWNER_A, EDITOR_ROLES),
    ).resolves.toBeNull();
    expect(mockPrisma.previewRoleSession.findFirst).not.toHaveBeenCalled();
  });

  it("FORGED/TAMPERED token → null", async () => {
    mockCookies.mockReturnValue(cookieStore({ [PREVIEW_ROLE_COOKIE]: "junk" }));
    mockVerify.mockResolvedValue(null);
    await expect(
      resolveLivePreviewRole(OWNER_A, EDITOR_ROLES),
    ).resolves.toBeNull();
  });

  it("NO SESSION: an anonymous request never previews", async () => {
    seedValid();
    await expect(resolveLivePreviewRole(null, EDITOR_ROLES)).resolves.toBeNull();
    expect(mockCookies).not.toHaveBeenCalled();
  });

  it("FAIL-CLOSED: a DB error resolves to null, never to a preview", async () => {
    seedValid();
    mockPrisma.previewRoleSession.findFirst.mockRejectedValue(new Error("db"));
    await expect(
      resolveLivePreviewRole(OWNER_A, EDITOR_ROLES),
    ).resolves.toBeNull();
  });

  it("NO REQUEST SCOPE: cookies() throwing resolves to null", async () => {
    mockCookies.mockImplementation(() => {
      throw new Error("no request scope");
    });
    await expect(
      resolveLivePreviewRole(OWNER_A, EDITOR_ROLES),
    ).resolves.toBeNull();
  });
});
