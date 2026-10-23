/**
 * Route tests for POST /api/inspiration/transcribe-url — the URL→library-row
 * step that fronts the standalone inspiration transcription tool.
 *
 * The load-bearing assertion here is the FIRST one: this route must not become
 * a second, ungated door onto arbitrary-URL scraping + ASR. /api/transcribe is
 * `requireSession()`-only because it replays rows we already hold; this route
 * accepts a URL, so it carries the Pro gate instead.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const {
  requireProUserMock,
  checkRateLimitMock,
  resolveMock,
  InvalidReferenceUrlError,
  ReferenceScrapeError,
} = vi.hoisted(() => {
  class InvalidReferenceUrlError extends Error {
    constructor(m: string) {
      super(m);
      this.name = "InvalidReferenceUrlError";
    }
  }
  class ReferenceScrapeError extends Error {
    constructor(m: string) {
      super(m);
      this.name = "ReferenceScrapeError";
    }
  }
  return {
    requireProUserMock: vi.fn(),
    checkRateLimitMock: vi.fn(),
    resolveMock: vi.fn(),
    InvalidReferenceUrlError,
    ReferenceScrapeError,
  };
});

vi.mock("@/lib/plan", () => ({ requireInspirationUser: requireProUserMock }));
vi.mock("@/lib/rate-limit", () => ({ checkRateLimit: checkRateLimitMock }));
vi.mock("@/lib/posts/reference-from-url", () => ({
  resolvePublicCreatorVideoFromUrl: resolveMock,
  InvalidReferenceUrlError,
  ReferenceScrapeError,
}));

import { POST } from "@/app/api/inspiration/transcribe-url/route";

function makeReq(body: unknown): NextRequest {
  return new NextRequest("http://localhost/api/inspiration/transcribe-url", {
    method: "POST",
    body: JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
  });
}

const IG_URL = "https://www.instagram.com/reel/Cabc123/";
const TIKTOK_URL = "https://www.tiktok.com/@creatorx/video/7123456789";

beforeEach(() => {
  vi.clearAllMocks();
  checkRateLimitMock.mockResolvedValue({
    allowed: true,
    remaining: 9,
    retryAfterSec: 0,
  });
  requireProUserMock.mockResolvedValue({ userId: "u1", error: null });
});

describe("POST /api/inspiration/transcribe-url", () => {
  it("refuses a FREE (non-Pro) user without resolving or scraping anything", async () => {
    requireProUserMock.mockResolvedValue({
      userId: null,
      error: NextResponse.json({ error: "Pro only" }, { status: 403 }),
    });
    const res = await POST(makeReq({ url: IG_URL }));
    expect(res.status).toBe(403);
    // No resolver call means no scrape, no PublicCreator/PublicCreatorVideo
    // write, and no downstream ASR — the whole point of the gate.
    expect(resolveMock).not.toHaveBeenCalled();
  });

  it("returns 401 when there is no session", async () => {
    requireProUserMock.mockResolvedValue({
      userId: null,
      error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
    });
    const res = await POST(makeReq({ url: IG_URL }));
    expect(res.status).toBe(401);
    expect(resolveMock).not.toHaveBeenCalled();
  });

  it("resolves a valid Instagram URL to a library reference", async () => {
    resolveMock.mockResolvedValue({
      type: "PUBLIC_CREATOR_VIDEO",
      referenceVideoId: "pcv-1",
      created: true,
    });
    const res = await POST(makeReq({ url: IG_URL }));
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({
      referenceVideoId: "pcv-1",
      referenceType: "PUBLIC_CREATOR_VIDEO",
    });
    expect(resolveMock).toHaveBeenCalledWith(IG_URL);
  });

  it("resolves a valid TikTok URL to a library reference", async () => {
    resolveMock.mockResolvedValue({
      type: "TREND_VIDEO",
      referenceVideoId: "tv-9",
      created: false,
    });
    const res = await POST(makeReq({ url: TIKTOK_URL }));
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({
      referenceVideoId: "tv-9",
      referenceType: "TREND_VIDEO",
    });
    expect(resolveMock).toHaveBeenCalledWith(TIKTOK_URL);
  });

  it("returns 400 for an unparseable URL and writes nothing", async () => {
    resolveMock.mockRejectedValue(
      new InvalidReferenceUrlError(
        "Unrecognized video URL. Paste a TikTok, Instagram, or YouTube link.",
      ),
    );
    const res = await POST(makeReq({ url: "https://example.com/not-a-video" }));
    expect(res.status).toBe(400);
    await expect(res.json()).resolves.toEqual({
      error:
        "Unrecognized video URL. Paste a TikTok, Instagram, or YouTube link.",
    });
  });

  it("returns 400 for a missing/empty url without calling the resolver", async () => {
    const res = await POST(makeReq({ url: "" }));
    expect(res.status).toBe(400);
    expect(resolveMock).not.toHaveBeenCalled();
  });

  it("returns 422 with the resolver's own user-facing copy when the scrape fails", async () => {
    // InstagramMetadataUnavailableError's per-mode `userMessage` reaches us as
    // the ReferenceScrapeError message (reference-from-url#userFacingScrapeMessage).
    resolveMock.mockRejectedValue(
      new ReferenceScrapeError(
        "That Instagram post is private or has been deleted, so we can't read it.",
      ),
    );
    const res = await POST(makeReq({ url: IG_URL }));
    expect(res.status).toBe(422);
    await expect(res.json()).resolves.toEqual({
      error:
        "That Instagram post is private or has been deleted, so we can't read it.",
    });
  });

  it("rate limits per user before any scrape", async () => {
    checkRateLimitMock.mockResolvedValue({
      allowed: false,
      remaining: 0,
      retryAfterSec: 30,
    });
    const res = await POST(makeReq({ url: IG_URL }));
    expect(res.status).toBe(429);
    expect(resolveMock).not.toHaveBeenCalled();
    expect(checkRateLimitMock).toHaveBeenCalledWith(
      "inspiration-transcribe-url:u1",
      { maxRequests: 10, windowSec: 60 },
    );
  });

  it("never calls Groq or the ASR budget directly — it only resolves a row id", async () => {
    resolveMock.mockResolvedValue({
      type: "PUBLIC_CREATOR_VIDEO",
      referenceVideoId: "pcv-2",
      created: false,
    });
    const res = await POST(makeReq({ url: IG_URL }));
    const body = (await res.json()) as Record<string, unknown>;
    // Only a row pointer comes back; transcription stays behind /api/transcribe,
    // where the transcript cache and both budgets live.
    expect(Object.keys(body).sort()).toEqual([
      "referenceType",
      "referenceVideoId",
    ]);
  });
});
