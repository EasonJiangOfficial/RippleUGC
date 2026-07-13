/**
 * POST /api/posts/[id]/transcribe — route contract tests.
 *
 * Drives the real handler with the heavy deps mocked, covering:
 *   - authz: 401 unauthenticated; 404 for a foreign user's post (ownership in
 *     the WHERE clause — the mock honors it like the DB would);
 *   - idempotency: a stored transcript returns cached WITHOUT calling
 *     the ASR provider or consuming the rate limit; `force: true` re-runs;
 *   - guards: 429 on the per-user rate limit, 429 on the daily ASR budget
 *     (reserves the known durationSec, or a NOMINAL minute when unknown — never
 *     0), 503 when no ASR key, 422 when the post has no uploaded video;
 *   - success: transcript persisted on the ScheduledPost and returned, and the
 *     budget reservation RECONCILED to Groq's real reported duration;
 *   - failure: a non-"ok" transcription outcome → 502, nothing persisted, the
 *     reservation RELEASED (not reconciled).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const {
  requireSessionMock,
  prismaMock,
  createSignedDownloadUrlMock,
  hasAsrKeyMock,
  transcribeWithOutcomeMock,
  reserveDailyAsrBudgetMock,
  releaseMock,
  reconcileMock,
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
  hasAsrKeyMock: vi.fn(),
  transcribeWithOutcomeMock: vi.fn(),
  reserveDailyAsrBudgetMock: vi.fn(),
  releaseMock: vi.fn(),
  reconcileMock: vi.fn(),
  checkRateLimitMock: vi.fn(),
}));

vi.mock("@/lib/session", () => ({ requireSession: requireSessionMock }));
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));
vi.mock("@/lib/storage", () => ({
  createSignedDownloadUrl: createSignedDownloadUrlMock,
}));
vi.mock("@/lib/inspiration/transcribe", () => ({
  hasAsrKey: hasAsrKeyMock,
  transcribeFromUrlWithOutcome: transcribeWithOutcomeMock,
}));
vi.mock("@/lib/inspiration/asr-budget", () => ({
  reserveDailyAsrBudget: reserveDailyAsrBudgetMock,
  NOMINAL_ASR_SEC: 60,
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
  hasAsrKeyMock.mockReturnValue(true);
  transcribeWithOutcomeMock.mockResolvedValue({
    status: "ok",
    transcript: "hello world transcript",
    durationSec: 30,
  });
  releaseMock.mockResolvedValue(undefined);
  reconcileMock.mockResolvedValue(undefined);
  reserveDailyAsrBudgetMock.mockResolvedValue({
    allowed: true,
    release: releaseMock,
    reconcile: reconcileMock,
  });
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
    expect(transcribeWithOutcomeMock).not.toHaveBeenCalled();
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
    expect(transcribeWithOutcomeMock).not.toHaveBeenCalled();
    expect(checkRateLimitMock).not.toHaveBeenCalled();
    expect(reserveDailyAsrBudgetMock).not.toHaveBeenCalled();
    expect(prismaMock.scheduledPost.update).not.toHaveBeenCalled();
  });

  it("force: true re-runs transcription and overwrites the stored transcript", async () => {
    seedPost({
      transcript: "stale transcript",
      transcribedAt: new Date("2026-06-01T10:00:00Z"),
    });
    transcribeWithOutcomeMock.mockResolvedValue({
      status: "ok",
      transcript: "fresh transcript",
      durationSec: 20,
    });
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
    expect(transcribeWithOutcomeMock).not.toHaveBeenCalled();
  });

  it("returns 503 when no ASR key is configured", async () => {
    seedPost();
    hasAsrKeyMock.mockReturnValue(false);
    const res = await POST(makeReq(), { params });
    expect(res.status).toBe(503);
    expect(transcribeWithOutcomeMock).not.toHaveBeenCalled();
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
    expect(transcribeWithOutcomeMock).not.toHaveBeenCalled();
    expect(reserveDailyAsrBudgetMock).not.toHaveBeenCalled();
  });

  it("returns 429 when the daily ASR budget blocks (passing the video's known duration)", async () => {
    seedPost();
    reserveDailyAsrBudgetMock.mockResolvedValue({
      allowed: false,
      release: releaseMock,
      reconcile: reconcileMock,
    });
    const res = await POST(makeReq(), { params });
    expect(res.status).toBe(429);
    // A KNOWN duration (42s) is reserved up front, not the nominal.
    expect(reserveDailyAsrBudgetMock).toHaveBeenCalledWith(42);
    expect(transcribeWithOutcomeMock).not.toHaveBeenCalled();
  });

  it("reserves the NOMINAL minute (60s) when the duration is unknown — never 0 (the bug this fixes)", async () => {
    seedPost({ video: { storagePath: "videos/u1/clip.mp4", durationSec: null } });
    await POST(makeReq(), { params });
    // The old code reserved 0 here, so the cap could never trip. Now it books
    // NOMINAL_ASR_SEC (60) up front, reconciled to Groq's real length after.
    expect(reserveDailyAsrBudgetMock).toHaveBeenCalledWith(60);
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

    // The transcriber got the PRESIGNED url for the post's own video object.
    expect(createSignedDownloadUrlMock).toHaveBeenCalledWith(
      "videos/u1/clip.mp4",
    );
    expect(transcribeWithOutcomeMock).toHaveBeenCalledWith(
      "https://bucket.s3.amazonaws.com/videos/u1/clip.mp4?X-Amz-Signature=sig",
    );
    expect(prismaMock.scheduledPost.update).toHaveBeenCalledWith({
      where: { id: POST_ID },
      data: {
        transcript: "hello world transcript",
        transcribedAt: expect.any(Date),
      },
    });
    // On success the reservation is RECONCILED to Groq's real reported length
    // (30s here), and NOT released (audio WAS processed).
    expect(reconcileMock).toHaveBeenCalledWith(30);
    expect(releaseMock).not.toHaveBeenCalled();
  });

  it("reconciles to the RESERVED estimate when Groq reports no usable duration", async () => {
    seedPost();
    transcribeWithOutcomeMock.mockResolvedValue({
      status: "ok",
      transcript: "hello world transcript",
      durationSec: null,
    });
    const res = await POST(makeReq(), { params });
    expect(res.status).toBe(200);
    // durationSec null → fall back to the reserved 42s known duration.
    expect(reconcileMock).toHaveBeenCalledWith(42);
    expect(releaseMock).not.toHaveBeenCalled();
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

  it("a transcription failure RELEASES the budget reservation (rate slot stays spent)", async () => {
    seedPost();
    transcribeWithOutcomeMock.mockResolvedValue({
      status: "media-unfetchable",
      message: "403 failed to retrieve media",
    });
    const res = await POST(makeReq(), { params });
    expect(res.status).toBe(502);
    // The reserved minutes are refunded — nothing was transcribed…
    expect(releaseMock).toHaveBeenCalledTimes(1);
    // …and definitely NOT reconciled (there is no real duration to book).
    expect(reconcileMock).not.toHaveBeenCalled();
    // …but the rate slot deliberately stays consumed (throttles hammering a
    // failing service).
    expect(checkRateLimitMock).toHaveBeenCalledTimes(1);
  });

  it("returns 502 and persists nothing when transcription yields no transcript", async () => {
    seedPost();
    transcribeWithOutcomeMock.mockResolvedValue({ status: "empty" });
    const res = await POST(makeReq(), { params });
    expect(res.status).toBe(502);
    expect(prismaMock.scheduledPost.update).not.toHaveBeenCalled();
  });

  it("F3: an EMPTY (no-speech) outcome RECONCILES the processed minutes (not release), still 502", async () => {
    seedPost();
    // Groq fetched + PROCESSED the audio; it just had no speech, reports 90s.
    transcribeWithOutcomeMock.mockResolvedValue({ status: "empty", durationSec: 90 });
    const res = await POST(makeReq(), { params });
    expect(res.status).toBe(502);
    // Those minutes are REAL ASR spend → reconcile to the reported 90s…
    expect(reconcileMock).toHaveBeenCalledTimes(1);
    expect(reconcileMock).toHaveBeenCalledWith(90);
    // …and NOT refunded (the pre-F3 bug refunded processed minutes).
    expect(releaseMock).not.toHaveBeenCalled();
    expect(prismaMock.scheduledPost.update).not.toHaveBeenCalled();
  });

  it("F3: an EMPTY outcome with no reported duration reconciles to the reserved estimate", async () => {
    // durationSec 42 is seeded on the video, so reservedSec = 42.
    seedPost();
    transcribeWithOutcomeMock.mockResolvedValue({ status: "empty" });
    const res = await POST(makeReq(), { params });
    expect(res.status).toBe(502);
    expect(reconcileMock).toHaveBeenCalledWith(42);
    expect(releaseMock).not.toHaveBeenCalled();
  });

  it("returns 422 when the video URL cannot be signed", async () => {
    seedPost();
    createSignedDownloadUrlMock.mockRejectedValue(new Error("S3 down"));
    const res = await POST(makeReq(), { params });
    expect(res.status).toBe(422);
    expect(transcribeWithOutcomeMock).not.toHaveBeenCalled();
  });
});
