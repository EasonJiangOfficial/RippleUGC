/**
 * Tests for the brand approval flow in post creation, approval, and rejection.
 *
 * Tests the logic extracted from:
 *   - app/api/posts/route.ts (POST — status determination)
 *   - app/api/posts/[id]/approve/route.ts (brand access check)
 *   - app/api/posts/[id]/reject/route.ts (rejection reason handling)
 */
import { describe, it, expect } from "vitest";

// ─── Extracted logic: status determination (from POST /api/posts) ──────────

function determineInitialStatus(params: {
  feedback: boolean;
  campaignRequireApproval: boolean;
  campaignBrandId: string | null;
}): "PENDING_APPROVAL" | "SCHEDULED" {
  const { feedback, campaignRequireApproval, campaignBrandId } = params;
  const brandRequiresApproval =
    campaignRequireApproval && campaignBrandId !== null;
  const needsApproval = feedback || brandRequiresApproval;
  return needsApproval ? "PENDING_APPROVAL" : "SCHEDULED";
}

// ─── Extracted logic: brand access check (from approve/reject routes) ──────

interface BrandTeamMemberRecord {
  brandId: string;
  userId: string;
}

function checkBrandAccess(
  userId: string,
  brandId: string | null | undefined,
  teamMembers: BrandTeamMemberRecord[]
): boolean {
  if (!brandId) return false;
  if (userId === brandId) return true;
  return teamMembers.some(
    (m) => m.brandId === brandId && m.userId === userId
  );
}

// ─── Extracted logic: rejection reason handling ────────────────────────────

function parseRejectionReason(body: unknown): string | undefined {
  if (body && typeof body === "object" && "reason" in body) {
    const reason = (body as { reason: unknown }).reason;
    return typeof reason === "string" ? reason.trim() : undefined;
  }
  return undefined;
}

// ─── Tests ─────────────────────────────────────────────────────────────────

describe("Brand Approval Flow — Status Determination", () => {
  it("brand campaign with requireApproval=true → PENDING_APPROVAL", () => {
    const status = determineInitialStatus({
      feedback: false,
      campaignRequireApproval: true,
      campaignBrandId: "brand_123",
    });
    expect(status).toBe("PENDING_APPROVAL");
  });

  it("brand campaign with requireApproval=false → SCHEDULED", () => {
    const status = determineInitialStatus({
      feedback: false,
      campaignRequireApproval: false,
      campaignBrandId: "brand_123",
    });
    expect(status).toBe("SCHEDULED");
  });

  it("non-brand campaign (brandId is null) → SCHEDULED regardless of requireApproval", () => {
    const status = determineInitialStatus({
      feedback: false,
      campaignRequireApproval: true,
      campaignBrandId: null,
    });
    expect(status).toBe("SCHEDULED");
  });

  it("non-brand campaign without feedback → SCHEDULED", () => {
    const status = determineInitialStatus({
      feedback: false,
      campaignRequireApproval: false,
      campaignBrandId: null,
    });
    expect(status).toBe("SCHEDULED");
  });

  it("feedback=true (even without brand) → PENDING_APPROVAL", () => {
    const status = determineInitialStatus({
      feedback: true,
      campaignRequireApproval: false,
      campaignBrandId: null,
    });
    expect(status).toBe("PENDING_APPROVAL");
  });

  it("feedback=true AND brand requireApproval=true → PENDING_APPROVAL", () => {
    const status = determineInitialStatus({
      feedback: true,
      campaignRequireApproval: true,
      campaignBrandId: "brand_123",
    });
    expect(status).toBe("PENDING_APPROVAL");
  });
});

describe("Brand Approval Flow — Brand Access Authorization", () => {
  const teamMembers: BrandTeamMemberRecord[] = [
    { brandId: "brand_A", userId: "user_team_1" },
    { brandId: "brand_A", userId: "user_team_2" },
    { brandId: "brand_B", userId: "user_team_3" },
  ];

  it("brand owner (userId === brandId) has access", () => {
    expect(checkBrandAccess("brand_A", "brand_A", teamMembers)).toBe(true);
  });

  it("brand team member has access to their brand's campaigns", () => {
    expect(checkBrandAccess("user_team_1", "brand_A", teamMembers)).toBe(true);
  });

  it("non-brand user cannot access brand campaigns → no access", () => {
    expect(checkBrandAccess("random_user", "brand_A", teamMembers)).toBe(
      false
    );
  });

  it("team member of brand_B cannot access brand_A campaigns", () => {
    expect(checkBrandAccess("user_team_3", "brand_A", teamMembers)).toBe(
      false
    );
  });

  it("null brandId → no access (not a brand campaign)", () => {
    expect(checkBrandAccess("brand_A", null, teamMembers)).toBe(false);
  });

  it("undefined brandId → no access", () => {
    expect(checkBrandAccess("brand_A", undefined, teamMembers)).toBe(false);
  });
});

describe("Brand Approval Flow — Rejection Reason", () => {
  it("stores rejectionReason from the body", () => {
    const reason = parseRejectionReason({ reason: "Low quality video" });
    expect(reason).toBe("Low quality video");
  });

  it("rejection without reason → undefined (reason is optional)", () => {
    const reason = parseRejectionReason({});
    expect(reason).toBeUndefined();
  });

  it("rejection with empty string reason → empty string after trim", () => {
    const reason = parseRejectionReason({ reason: "   " });
    expect(reason).toBe("");
  });

  it("rejection with non-string reason → undefined", () => {
    const reason = parseRejectionReason({ reason: 123 });
    expect(reason).toBeUndefined();
  });

  it("rejection with null body → undefined", () => {
    const reason = parseRejectionReason(null);
    expect(reason).toBeUndefined();
  });
});
