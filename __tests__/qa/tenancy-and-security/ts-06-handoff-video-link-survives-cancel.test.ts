/**
 * tenancy-and-security-06 — the 180-day handoff video link keeps minting fresh
 * presigned S3 URLs after the post is CANCELLED (or its handoff RETRACTED).
 *
 * app/api/posts/handoff-video/[token]/route.ts selects ONLY `{ videoId: true }`
 * from the post. It never reads `status` and never reads `publishHandoff`, so
 * the only state that can retire the link is detaching the video. The token
 * itself lives HANDOFF_VIDEO_TOKEN_TTL_MS = 180 days, and the link is written
 * into an EXTERNAL Google Sheet row that partner staff hold.
 *
 * Measured on lane `tenancy_and_security` (WORKER_ROLES none, stub :4104,
 * db ripplev2_qa_tenancy_and_security), post qa-post-sheet-written
 * (publishHandoff SHEET_WRITTEN, video qa-ts-video-g7):
 *   status SCHEDULED, anonymous GET  → 302 → http://localhost:9000/ripple-qa/
 *       qa-user-creator-boosted-rail/qa-ts-video-g7.mp4?X-Amz-Signature=…
 *   UPDATE "ScheduledPost" SET status='CANCELLED' …
 *   status CANCELLED,  anonymous GET → 302 → a FRESH presigned URL (the defect)
 *   videoId set to NULL, anonymous GET → 404 "This post's video is no longer available."
 *   one character flipped in the token → 404
 *
 * WHAT THE CREATOR IS TOLD: nothing. The post reads "Cancelled" in the app while
 * the external row's link keeps downloading their video for the rest of the
 * 180 days.
 *
 * RED at v2/qa HEAD.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

process.env.NEXTAUTH_SECRET = "test-secret-for-ts-06-handoff-link";

const mockFindPost = vi.hoisted(() => vi.fn());
vi.mock("@/lib/prisma", () => ({
  prisma: {
    scheduledPost: { findUnique: (...a: unknown[]) => mockFindPost(...a) },
    video: { findUnique: vi.fn(async () => ({ storagePath: "u1/v1.mp4" })) },
  },
}));
vi.mock("@/lib/storage", () => ({
  createSignedDownloadUrl: vi.fn(async () => "https://bucket.test/u1/v1.mp4?X-Amz-Signature=deadbeef"),
}));

import { signHandoffVideoToken } from "@/lib/sheets/handoff-video-link";
const route = await import("@/app/api/posts/handoff-video/[token]/route");

const TOKEN = signHandoffVideoToken({ postId: "p1", videoId: "v1" });

async function get() {
  return route.GET(
    new NextRequest(new Request(`https://app.test/api/posts/handoff-video/${TOKEN}`)),
    { params: Promise.resolve({ token: TOKEN }) },
  );
}

describe("tenancy-and-security-06: a retired post must retire its handoff video link", () => {
  beforeEach(() => vi.clearAllMocks());

  it("CONTROL: a live SCHEDULED handoff still serves the video", async () => {
    mockFindPost.mockResolvedValue({ videoId: "v1", status: "SCHEDULED", publishHandoff: "SHEET_WRITTEN" });
    expect((await get()).status).toBe(302);
  });

  for (const status of ["CANCELLED", "DELETED"] as const) {
    it(`404s once the post is ${status}`, async () => {
      mockFindPost.mockResolvedValue({ videoId: "v1", status, publishHandoff: "SHEET_WRITTEN" });
      const res = await get();
      expect(res.status).toBe(404);
    });
  }

  it("404s once the handoff has been RETRACTED", async () => {
    mockFindPost.mockResolvedValue({ videoId: "v1", status: "SCHEDULED", publishHandoff: null });
    expect((await get()).status).toBe(404);
  });

  it("the route actually reads the post's status and handoff state", async () => {
    mockFindPost.mockResolvedValue({ videoId: "v1", status: "CANCELLED", publishHandoff: "SHEET_WRITTEN" });
    await get();
    const select = mockFindPost.mock.calls[0]?.[0]?.select ?? {};
    expect(select).toHaveProperty("status");
    expect(select).toHaveProperty("publishHandoff");
  });
});
