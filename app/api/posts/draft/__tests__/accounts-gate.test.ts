/**
 * POST /api/posts/draft — THE ACCOUNTS GATE (owner, 2026-08-14).
 *
 * "if theres no connected accounts obviously dont allow posting or planning,
 * there need to be at least 1 camapign with linked accounts."
 *
 * This route is the planner's "+ Add" row — the exact creation path that,
 * unfiltered, produced the 1,334 overdue ScheduledPost rows in production
 * (no video, no PostTarget, planned for a campaign nothing was ever linked
 * to). Proven here at the route boundary, not just the shared helper unit
 * (lib/posts/__tests__/require-linked-account-campaign.test.ts): refused
 * with no linked-account campaign, allowed with one, and the refusal names
 * the next action.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

vi.mock("@/lib/session", () => ({
  requireSession: vi.fn(async () => ({ userId: "creator-1", error: null })),
}));
vi.mock("@/lib/feature-flags", () => ({ PLANNER_OPTIMISTIC_DRAFTS: true }));
vi.mock("@/lib/rate-limit", () => ({
  checkRateLimit: async () => ({ allowed: true }),
}));

const connectedAccountCountMock = vi.fn();
const scheduledPostCreateMock = vi.fn();

vi.mock("@/lib/prisma", () => ({
  prisma: {
    driveWatchFolder: { findFirst: vi.fn(async () => null) },
    // Settings -> "Require approval by default" (owner 2026-10-23), off.
    user: { findUnique: vi.fn(async () => ({ requireApprovalByDefault: false })) },
    connectedAccount: { count: (...a: unknown[]) => connectedAccountCountMock(...a) },
    scheduledPost: {
      create: (...a: unknown[]) => scheduledPostCreateMock(...a),
    },
  },
}));

import { POST } from "@/app/api/posts/draft/route";

function draftReq(body: Record<string, unknown> = {}) {
  return new NextRequest("http://localhost/api/posts/draft", {
    method: "POST",
    body: JSON.stringify(body),
    headers: { "content-type": "application/json" },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  scheduledPostCreateMock.mockResolvedValue({
    id: "row-1",
    status: "SCHEDULED",
    description: "",
    scheduledAt: new Date("2026-08-09T09:00:00.000Z"),
    campaignId: null,
    creativePhase: "NOT_STARTED",
    referenceVideoType: null,
    referenceVideoId: null,
    referenceVideoSnapshot: null,
    campaign: null,
  });
});

describe("POST /api/posts/draft — accounts gate", () => {
  it("refuses to create a planner row when the creator has NO campaign with a linked account", async () => {
    connectedAccountCountMock.mockResolvedValue(0);

    const res = await POST(draftReq());

    expect(res.status).toBe(403);
    const body = await res.json();
    // Names the next action — never a dead-end.
    expect(body.error).toMatch(/campaign with a connected account/i);
    expect(body.nextHref).toBe("/campaigns");
    expect(scheduledPostCreateMock).not.toHaveBeenCalled();
  });

  it("allows creating a planner row when at least one campaign has a linked account", async () => {
    connectedAccountCountMock.mockResolvedValue(1);

    const res = await POST(draftReq());

    expect(res.status).toBe(201);
    expect(scheduledPostCreateMock).toHaveBeenCalledTimes(1);
  });
});
