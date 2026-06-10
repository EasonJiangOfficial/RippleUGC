/**
 * POST /api/posts/[id]/transcribe — route contract tests.
 *
 * Drives the real handler with the heavy deps mocked, covering:
 *   - authz: 401 unauthenticated; 404 for a foreign user's post (ownership in
 *     the WHERE clause — the mock honors it like the DB would);
 *   - idempotency: a stored transcript returns cached WITHOUT calling
 *     Deepgram or consuming the rate limit; `force: true` re-runs;
 *   - guards: 429 on the per-user rate limit, 429 on the daily ASR budget
 *     (called with the video's durationSec), 503 when no Deepgram key,
 *     422 when the post has no uploaded video;
 *   - success: transcript persisted on the ScheduledPost and returned;
 *   - failure: Deepgram returning null → 502, nothing persisted.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const {
  requireSessionMock,
  prismaMock,
  createSignedDownloadUrlMock,
  hasDeepgramKeyMock,
  transcribeFromUrlMock,
  reserveDailyAsrBudgetMock,
  releaseMock,
  checkRateLimitMock,
} = vi.hoisted(() => ({
  requireSessionMock: vi.fn(),
  prismaMock: {
    scheduledPost: {
      findFirst: vi.fn(),
      update: vi.fn(),
    },
  },
  createSignedDownloadUrlMock: vi.fn(),
  hasDeepgramKeyMock: vi.fn(),
  transcribeFromUrlMock: vi.fn(),
  reserveDailyAsrBudgetMock: vi.fn(),
  releaseMock: vi.fn(),
  checkRateLimitMock: vi.fn(),
}));

vi.mock("@/lib/session", () => ({ requireSession: requireSessionMock }));
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));
vi.mock("@/lib/storage", () => ({
  createSignedDownloadUrl: createSignedDownloadUrlMock,
}));
vi.mock("@/lib/inspiration/deepgram", () => ({
  hasDeepgramKey: hasDeepgramKeyMock,
  transcribeFromUrl: transcribeFromUrlMock,
}));
vi.mock("@/lib/inspiration/asr-budget", () => ({
  reserveDailyAsrBudget: reserveDailyAsrBudgetMock,
}));
vi.mock("@/lib/rate-limit", () => ({ checkRateLimit: checkRateLimitMock }));

import { POST } from "@/app/api/posts/[id]/transcribe/route";

const USER_ID = "user-1";
const POST_ID = "post-1";

function makeReq(body?: unknown, rawBody?: string): NextRequest {
  return new NextRequest(`http://localhost/api/posts/${POST_ID}/transcribe`, {
    method: "POST",
    ...(rawBody !== undefined
      ? { body: rawBody }
      : body !== undefined
        ? { body: JSON.stringify(body) }
        : {}),
    headers: { "Content-Type": "application/json" },
  });
}

const params = Promise.resolve({ id: POST_ID });

/** Fixture store the findFirst mock filters like the DB would. */
interface FixturePost {
  id: string;
  userId: string;
  transcript: string | null;
  transcribedAt: Date | null;
  video: { storagePath: string; durationSec: number | null } | null;
}

let posts: FixturePost[];

function seedPost(over: Partial<FixturePost> = {}): FixturePost {
  const post: FixturePost = {
    id: POST_ID,
    userId: USER_ID,
    transcript: null,
    transcribedAt: null,
    video: { storagePath: "videos/u1/clip.mp4", durationSec: 42 },
    ...over,
  };
  posts = [post];
  return post;
}

beforeEach(() => {
  vi.clearAllMocks();
  posts = [];

  requireSessionMock.mockResolvedValue({ userId: USER_ID, error: null });

  // findFirst honors the where clause the route passes (id AND userId) —
  // a foreign post is invisible, exactly like the DB.
  prismaMock.scheduledPost.findFirst.mockImplementation(
    async ({ where }: { where: { id: string; userId: string } }) => {
      const row = posts.find(
        (p) => p.id === where.id && p.userId === where.userId,
      );
      if (!row) return null;
      return {
        id: row.id,
        transcript: row.transcript,
        transcribedAt: row.transcribedAt,
        video: row.video,
      };
    },
  );
  prismaMock.scheduledPost.update.mockResolvedValue({});

  createSignedDownloadUrlMock.mockResolvedValue(
    "https://bucket.s3.amazonaws.com/videos/u1/clip.mp4?X-Amz-Signature=sig",
  );
  hasDeepgramKeyMock.mockReturnValue(true);
  transcribeFromUrlMock.mockResolvedValue("hello world transcript");
  releaseMock.mockResolvedValue(undefined);
  reserveDailyAsrBudgetMock.mockResolvedValue({ allowed: true, release: releaseMock });
  checkRateLimitMock.mockResolvedValue({
    allowed: true,
    remaining: 9,
    retryAfterSec: 0,
  });
});

describe("POST /api/posts/[id]/transcribe — authz", () => {
  it("returns 401 when unauthenticated", async () => {
    const { NextResponse } = await import("next/server");
    requireSessionMock.mockResolvedValue({
      userId: null,
      error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
    });
    const res = await POST(makeReq(), { params });
    expect(res.status).toBe(401);
    expect(prismaMock.scheduledPost.findFirst).not.toHaveBeenCalled();
  });

  it("returns 404 for another user's post (ownership in the WHERE clause)", async () => {
    seedPost({ userId: "someone-else" });
    const res = await POST(makeReq(), { params });
    expect(res.status).toBe(404);
    // The lookup itself was scoped to the session user.
    expect(prismaMock.scheduledPost.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ id: POST_ID, userId: USER_ID }),
      }),
    );
    expect(transcribeFromUrlMock).not.toHaveBeenCalled();
  });

  it("returns 404 for an unknown id", async () => {
    const res = await POST(makeReq(), { params });
    expect(res.status).toBe(404);
  });
});

describe("POST /api/posts/[id]/transcribe — idempotency", () => {
  it("returns the stored transcript without re-transcribing or consuming the rate limit", async () => {
    seedPost({
      transcript: "already transcribed",
      transcribedAt: new Date("2026-06-01T10:00:00Z"),
    });
    const res = await POST(makeReq(), { params });
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json).toEqual({
      transcript: "already transcribed",
      transcribedAt: "2026-06-01T10:00:00.000Z",
      cached: true,
    });
    expect(transcribeFromUrlMock).not.toHaveBeenCalled();
    expect(checkRateLimitMock).not.toHaveBeenCalled();
    expect(reserveDailyAsrBudgetMock).not.toHaveBeenCalled();
    expect(prismaMock.scheduledPost.update).not.toHaveBeenCalled();
  });

  it("force: true re-runs Deepgram and overwrites the stored transcript", async () => {
    seedPost({
      transcript: "stale transcript",
      transcribedAt: new Date("2026-06-01T10:00:00Z"),
    });
    transcribeFromUrlMock.mockResolvedValue("fresh transcript");
    const res = await POST(makeReq({ force: true }), { params });
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.transcript).toBe("fresh transcript");
    expect(json.cached).toBe(false);
    expect(prismaMock.scheduledPost.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: POST_ID },
        data: expect.objectContaining({ transcript: "fresh transcript" }),
      }),
    );
  });
});

describe("POST /api/posts/[id]/transcribe — guards", () => {
  it("returns 400 on a malformed (non-JSON) body", async () => {
    seedPost();
    const res = await POST(makeReq(undefined, "{not json"), { params });
    expect(res.status).toBe(400);
  });

  it("returns 422 when the post has no uploaded video", async () => {
    seedPost({ video: null });
    const res = await POST(makeReq(), { params });
    expect(res.status).toBe(422);
    expect(transcribeFromUrlMock).not.toHaveBeenCalled();
  });

  it("returns 503 when Deepgram is not configured", async () => {
    seedPost();
    hasDeepgramKeyMock.mockReturnValue(false);
    const res = await POST(makeReq(), { params });
    expect(res.status).toBe(503);
    expect(transcribeFromUrlMock).not.toHaveBeenCalled();
  });

  it("returns 429 when the per-user rate limit blocks", async () => {
    seedPost();
    checkRateLimitMock.mockResolvedValue({
      allowed: false,
      remaining: 0,
      retryAfterSec: 600,
    });
    const res = await POST(makeReq(), { params });
    expect(res.status).toBe(429);
    const json = await res.json();
    expect(json.retryAfterSec).toBe(600);
    expect(transcribeFromUrlMock).not.toHaveBeenCalled();
    expect(reserveDailyAsrBudgetMock).not.toHaveBeenCalled();
  });

  it("returns 429 when the daily ASR budget blocks (passing the video's duration)", async () => {
    seedPost();
    reserveDailyAsrBudgetMock.mockResolvedValue({ allowed: false, release: releaseMock });
    const res = await POST(makeReq(), { params });
    expect(res.status).toBe(429);
    expect(reserveDailyAsrBudgetMock).toHaveBeenCalledWith(42);
    expect(transcribeFromUrlMock).not.toHaveBeenCalled();
  });

  it("treats an unknown duration as 0 minutes for the budget guard", async () => {
    seedPost({ video: { storagePath: "videos/u1/clip.mp4", durationSec: null } });
    await POST(makeReq(), { params });
    expect(reserveDailyAsrBudgetMock).toHaveBeenCalledWith(0);
  });
});

describe("POST /api/posts/[id]/transcribe — transcription", () => {
  it("transcribes the signed video URL, persists, and returns the transcript", async () => {
    seedPost();
    const res = await POST(makeReq(), { params });
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.transcript).toBe("hello world transcript");
    expect(json.cached).toBe(false);
    expect(typeof json.transcribedAt).toBe("string");

    // Deepgram got the PRESIGNED url for the post's own video object.
    expect(createSignedDownloadUrlMock).toHaveBeenCalledWith(
      "videos/u1/clip.mp4",
    );
    expect(transcribeFromUrlMock).toHaveBeenCalledWith(
      "https://bucket.s3.amazonaws.com/videos/u1/clip.mp4?X-Amz-Signature=sig",
    );
    expect(prismaMock.scheduledPost.update).toHaveBeenCalledWith({
      where: { id: POST_ID },
      data: {
        transcript: "hello world transcript",
        transcribedAt: expect.any(Date),
      },
    });
  });

  it("a SIGNING failure (422) consumes no rate slot and no budget", async () => {
    seedPost();
    createSignedDownloadUrlMock.mockRejectedValue(new Error("s3 down"));
    const res = await POST(makeReq(), { params });
    expect(res.status).toBe(422);
    // Signing runs FIRST — quota guards were never reached.
    expect(checkRateLimitMock).not.toHaveBeenCalled();
    expect(reserveDailyAsrBudgetMock).not.toHaveBeenCalled();
  });

  it("a Deepgram failure RELEASES the budget reservation (rate slot stays spent)", async () => {
    seedPost();
    transcribeFromUrlMock.mockResolvedValue(null);
    const res = await POST(makeReq(), { params });
    expect(res.status).toBe(502);
    // The reserved minutes are refunded — nothing was transcribed…
    expect(releaseMock).toHaveBeenCalledTimes(1);
    // …but the rate slot deliberately stays consumed (throttles hammering a
    // failing service).
    expect(checkRateLimitMock).toHaveBeenCalledTimes(1);
  });

  it("returns 502 and persists nothing when Deepgram yields no transcript", async () => {
    seedPost();
    transcribeFromUrlMock.mockResolvedValue(null);
    const res = await POST(makeReq(), { params });
    expect(res.status).toBe(502);
    expect(prismaMock.scheduledPost.update).not.toHaveBeenCalled();
  });

  it("returns 422 when the video URL cannot be signed", async () => {
    seedPost();
    createSignedDownloadUrlMock.mockRejectedValue(new Error("S3 down"));
    const res = await POST(makeReq(), { params });
    expect(res.status).toBe(422);
    expect(transcribeFromUrlMock).not.toHaveBeenCalled();
  });
});
