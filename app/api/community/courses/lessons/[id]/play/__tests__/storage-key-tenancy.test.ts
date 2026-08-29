/**
 * GET /api/community/courses/lessons/[id]/play — THE READ SIDE, INDEPENDENTLY.
 *
 * This route calls `createSignedDownloadUrl(path)` on whatever key the lesson
 * row holds, and hands the result to every member of the community. Every org
 * shares ONE S3 bucket, so a row naming another org's private object turns this
 * route into a cross-tenant download for that org's whole membership.
 *
 * The writers are guarded now (see the PATCH check in the parent route and
 * `__tests__/security/storage-key-writers-guard.test.ts`), but a write-side
 * guard only protects rows written AFTER it lands. A row poisoned during the
 * window this route was reachable unguarded — or restored from a backup, or
 * produced by some future writer that forgets — is still sitting there. So the
 * read re-verifies, independently, immediately before signing.
 *
 * The check is the PREFIX rather than the stricter `isLessonUploadPath`, and
 * that is deliberate: the transcoded web rendition (`lessonRenditionPath`) is a
 * legitimate key that does NOT match that predicate's `<uuid>.<ext>` shape,
 * while living under the same `community-courses/<org>/<lesson>/` prefix. The
 * prefix is exactly the invariant every legitimate key of this lesson shares
 * and no foreign key can — so it must keep serving renditions while refusing
 * foreign keys, and both halves are asserted below.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mockGetLessonForPlayback = vi.hoisted(() => vi.fn());
vi.mock("@/lib/community/courses", () => ({
  getLessonForPlayback: (...a: unknown[]) => mockGetLessonForPlayback(...a),
}));

const mockRequireCommunityMember = vi.hoisted(() => vi.fn());
vi.mock("@/lib/community/member-access", () => ({
  requireCommunityMember: (...a: unknown[]) => mockRequireCommunityMember(...a),
}));

const mockCreateSignedDownloadUrl = vi.hoisted(() => vi.fn());
vi.mock("@/lib/storage", () => ({
  createSignedDownloadUrl: (...a: unknown[]) => mockCreateSignedDownloadUrl(...a),
}));

vi.mock("@/lib/org/nav-feature-guard", () => ({
  refuseHiddenNavFeature: vi.fn().mockResolvedValue(null),
  isNavFeatureVisible: vi.fn().mockResolvedValue(true),
}));

import { GET } from "@/app/api/community/courses/lessons/[id]/play/route";
import {
  lessonUploadKey,
  lessonUploadPrefix,
} from "@/lib/community/lesson-upload-limits";
import { lessonRenditionPath } from "@/lib/community/lesson-transcode";

const LESSON_ID = "lesson-x";
/** The community serving the lesson — and the only prefix it may serve from. */
const OWN_ORG = "org-owner";
/** A different org, whose private objects sit in the SAME bucket. */
const VICTIM_ORG = "org-victim";

const UUID = "11111111-1111-4111-8111-111111111111";
const OWN_VIDEO = lessonUploadKey(OWN_ORG, LESSON_ID, UUID, "mp4");
const OWN_PDF = lessonUploadKey(OWN_ORG, LESSON_ID, UUID, "pdf");
const VICTIM_VIDEO = lessonUploadKey(VICTIM_ORG, "lesson-victim", UUID, "mp4");
const VICTIM_PDF = lessonUploadKey(VICTIM_ORG, "lesson-victim", UUID, "pdf");

const req = (asset?: string) =>
  new NextRequest(
    `http://localhost/api/community/courses/lessons/${LESSON_ID}/play${
      asset ? `?asset=${asset}` : ""
    }`,
  );
const ctx = () => ({ params: Promise.resolve({ id: LESSON_ID }) });

function lesson(over: Record<string, unknown> = {}) {
  return {
    videoPath: null,
    videoRenditionPath: null,
    pdfPath: null,
    textContent: null,
    durationSec: 120,
    hasOrgResources: false,
    module: { course: { brandId: OWN_ORG, published: true, kind: "COURSE" } },
    ...over,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockCreateSignedDownloadUrl.mockResolvedValue("https://signed.example/x");
  mockRequireCommunityMember.mockResolvedValue({
    memberId: "member-1",
    joinedAt: new Date(),
    error: null,
  });
});

describe("play never signs a key outside the lesson's own prefix", () => {
  /**
   * THE ATTACK, end to end. A leader parked a victim's key on a lesson in their
   * OWN published course; every member of that community then asks to play it.
   * The assertion is on the SIGNING CALL, not merely the status: a 404 that
   * still minted a URL would leak it through any log or timing channel.
   */
  it("refuses a videoPath in another org's prefix, and signs nothing", async () => {
    mockGetLessonForPlayback.mockResolvedValue(lesson({ videoPath: VICTIM_VIDEO }));

    const res = await GET(req("video"), ctx());

    expect(res.status).toBe(404);
    // Same body as every other miss in this route — a distinguishable error
    // would tell a member their leader's row is malformed.
    expect(await res.json()).toEqual({ error: "Lesson not found" });
    expect(mockCreateSignedDownloadUrl).not.toHaveBeenCalled();
  });

  it("refuses a pdfPath in another org's prefix", async () => {
    mockGetLessonForPlayback.mockResolvedValue(lesson({ pdfPath: VICTIM_PDF }));

    const res = await GET(req("pdf"), ctx());

    expect(res.status).toBe(404);
    expect(mockCreateSignedDownloadUrl).not.toHaveBeenCalled();
  });

  /**
   * The RENDITION column is a second door onto the same signing call — the
   * route prefers it over `videoPath` — so poisoning it alone must not work
   * either, even while `videoPath` is perfectly legitimate.
   */
  it("refuses a poisoned rendition even when the source video is legitimate", async () => {
    mockGetLessonForPlayback.mockResolvedValue(
      lesson({ videoPath: OWN_VIDEO, videoRenditionPath: VICTIM_VIDEO }),
    );

    const res = await GET(req("video"), ctx());

    expect(res.status).toBe(404);
    expect(mockCreateSignedDownloadUrl).not.toHaveBeenCalled();
  });

  /** Same org, DIFFERENT lesson — still not this lesson's key to serve. */
  it("refuses a key from another lesson in the same org", async () => {
    mockGetLessonForPlayback.mockResolvedValue(
      lesson({ videoPath: lessonUploadKey(OWN_ORG, "lesson-other", UUID, "mp4") }),
    );

    const res = await GET(req("video"), ctx());

    expect(res.status).toBe(404);
    expect(mockCreateSignedDownloadUrl).not.toHaveBeenCalled();
  });

  /** A guard that broke ordinary playback would be worse than the bug. */
  it("still signs the lesson's own video", async () => {
    mockGetLessonForPlayback.mockResolvedValue(lesson({ videoPath: OWN_VIDEO }));

    const res = await GET(req("video"), ctx());

    expect(res.status).toBe(200);
    expect(mockCreateSignedDownloadUrl).toHaveBeenCalledWith(OWN_VIDEO);
  });

  it("still signs the lesson's own PDF", async () => {
    mockGetLessonForPlayback.mockResolvedValue(lesson({ pdfPath: OWN_PDF }));

    const res = await GET(req("pdf"), ctx());

    expect(res.status).toBe(200);
    expect(mockCreateSignedDownloadUrl).toHaveBeenCalledWith(OWN_PDF);
  });

  /**
   * THE CARVE-OUT, pinned. The transcoded rendition deliberately fails
   * `isLessonUploadPath` — it is `<uuid>.web.mp4`, not `<uuid>.<ext>` — so a
   * guard written with the stricter predicate would silently stop serving every
   * transcoded lesson. This is why the check is the prefix.
   */
  it("still signs the transcoded web rendition, which the strict predicate rejects", async () => {
    const rendition = lessonRenditionPath(OWN_VIDEO);
    expect(rendition.startsWith(lessonUploadPrefix(OWN_ORG, LESSON_ID))).toBe(true);
    mockGetLessonForPlayback.mockResolvedValue(
      lesson({ videoPath: OWN_VIDEO, videoRenditionPath: rendition }),
    );

    const res = await GET(req("video"), ctx());

    expect(res.status).toBe(200);
    expect(mockCreateSignedDownloadUrl).toHaveBeenCalledWith(rendition);
  });
});
