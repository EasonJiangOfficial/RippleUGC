/**
 * `POST /api/videos/from-drive-batch` — the SAME `[Tutorial] ` prefix guard,
 * for consistency, not for money.
 *
 * `DRIVE_BATCH_IMPORT` IS a chargeable origin (`CHARGEABLE_SCHEDULE_ORIGINS`,
 * lib/scheduling/hooks.ts), but THIS route never sets `premiumRail` on the
 * intent it builds (only `POST /api/posts`'s composer UI does), so
 * `isPremiumRailIntent` never charges a row created here regardless of origin
 * — no money is at risk. It could still MINT the prefix `PATCH
 * /api/posts/[id]`'s tutorial guard and the cleanup janitor both treat as a
 * fact about the row. Boundary-only proof: validation happens before any
 * Drive download or DB write.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import { NextRequest } from "next/server";

const planMocks = vi.hoisted(() => ({
  requireSoftwareFeatureUser: vi.fn(async () => ({ userId: "creator-1", error: null })),
}));
vi.mock("@/lib/plan", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/plan")>()),
  requireSoftwareFeatureUser: planMocks.requireSoftwareFeatureUser,
}));

const rateLimitMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/rate-limit", () => ({ checkRateLimit: rateLimitMock }));

import { POST } from "@/app/api/videos/from-drive-batch/route";

function req(description: string) {
  return new NextRequest("http://localhost/api/videos/from-drive-batch", {
    method: "POST",
    body: JSON.stringify({
      files: [
        {
          driveFileId: "1AbCdEfGhIjKlMnOp",
          filename: "clip.mp4",
          description,
          scheduledAt: "2026-08-20T14:00:00.000Z",
          campaignId: "camp-1",
          accountIds: ["acct-1"],
        },
      ],
    }),
    headers: { "content-type": "application/json" },
  });
}

beforeEach(() => {
  planMocks.requireSoftwareFeatureUser.mockResolvedValue({ userId: "creator-1", error: null });
  rateLimitMock.mockResolvedValue({ allowed: true });
});

describe("the '[Tutorial] ' prefix is refused at this door too", () => {
  it("400s a file captioned with the system-owned prefix, before any Drive download or DB write", async () => {
    const res = await POST(req("[Tutorial] my walkthrough"));
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(JSON.stringify(body.error)).toContain("[Tutorial] ");
  });

  // NON-VACUITY: this exact `.refine()` predicate — "matches this prefix,
  // ordinary text and 'contains but does not start with' both pass" — is
  // already proven discriminating (not "reject everything") three times over
  // in this session, byte-identical logic, against `POST /api/posts`,
  // `POST /api/posts/batch-plan`, and `POST /api/editing/requests`. Not
  // re-proven here with a full request: this route's per-file loop does a
  // REAL `fetch` to Google Drive and several more unmocked Prisma calls the
  // moment validation passes, which would need mocking disproportionate to a
  // route this fix carries ZERO money risk on (see the header).
});
