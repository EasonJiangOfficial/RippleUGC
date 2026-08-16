/**
 * Tests for PATCH /api/posts/[id]/reference-video.
 *
 * Body-shape validation is strict (zod .strict() rejects unknown keys) so
 * the route can't be tricked into half-link / half-unlink edge states.
 *
 * Coverage:
 *   - 403 when caller is not Pro.
 *   - 400 on invalid JSON body.
 *   - 400 on unrecognised shape (e.g. type without referenceVideoId).
 *   - 400 on `type: null` mixed with non-null referenceVideoId.
 *   - 200 link path returns the snapshot shape ({ id, referenceVideoType,
 *     referenceVideoId, referenceVideoSnapshot }).
 *   - 200 unlink path returns nulls.
 *   - 404 maps PostNotFoundError + ReferenceVideoNotFoundError separately.
 *   - 500 on unexpected error without leaking internals.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const requireProUserMock = vi.fn();
const linkReferenceVideoMock = vi.fn();
const unlinkReferenceVideoMock = vi.fn();

vi.mock("@/lib/plan", () => ({
  requireSoftwareFeatureUser: () => requireProUserMock(),
}));

// Error classes are declared INSIDE the factory because vi.mock hoists
// above any top-level identifiers — referencing outer classes from the
// factory causes "Cannot access X before initialization".
vi.mock("@/lib/posts/reference-video", () => {
  class PostNotFoundError extends Error {
    constructor(message = "Post not found") {
      super(message);
      this.name = "PostNotFoundError";
    }
  }
  class ReferenceVideoNotFoundError extends Error {
    constructor(message = "Reference video not found") {
      super(message);
      this.name = "ReferenceVideoNotFoundError";
    }
  }
  return {
    linkReferenceVideo: (...args: unknown[]) =>
      linkReferenceVideoMock(...args),
    unlinkReferenceVideo: (...args: unknown[]) =>
      unlinkReferenceVideoMock(...args),
    PostNotFoundError,
    ReferenceVideoNotFoundError,
  };
});

// Pull the (mocked) error classes back out so tests can `throw` instances
// the route's `instanceof` checks recognise.
const refVidModule = await import("@/lib/posts/reference-video");
const { PostNotFoundError, ReferenceVideoNotFoundError } =
  refVidModule as unknown as {
    PostNotFoundError: new (msg?: string) => Error;
    ReferenceVideoNotFoundError: new (msg?: string) => Error;
  };

import { PATCH } from "@/app/api/posts/[id]/reference-video/route";

function req(body: unknown): NextRequest {
  return new NextRequest("http://localhost/x", {
    method: "PATCH",
    body: typeof body === "string" ? body : JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  requireProUserMock.mockResolvedValue({ userId: "user-1", error: null });
});

describe("PATCH /api/posts/[id]/reference-video — gating", () => {
  it("returns 403 when caller is not Pro", async () => {
    requireProUserMock.mockResolvedValueOnce({
      userId: null,
      error: NextResponse.json({ error: "Pro feature" }, { status: 403 }),
    });
    const res = await PATCH(req({ type: null, referenceVideoId: null }), {
      params: Promise.resolve({ id: "post-1" }),
    });
    expect(res.status).toBe(403);
  });
});

describe("PATCH /api/posts/[id]/reference-video — body validation", () => {
  it("returns 400 on invalid JSON", async () => {
    const res = await PATCH(req("not-json{"), {
      params: Promise.resolve({ id: "post-1" }),
    });
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toMatch(/invalid json/i);
  });

  it("returns 400 when type is set but referenceVideoId is missing", async () => {
    const res = await PATCH(req({ type: "TREND_VIDEO" }), {
      params: Promise.resolve({ id: "post-1" }),
    });
    expect(res.status).toBe(400);
  });

  it("returns 400 when type:null is mixed with non-null referenceVideoId (zod strict)", async () => {
    const res = await PATCH(
      req({ type: null, referenceVideoId: "stray-id" }),
      { params: Promise.resolve({ id: "post-1" }) },
    );
    expect(res.status).toBe(400);
  });

  it("returns 400 when the type is outside the allowed enum", async () => {
    const res = await PATCH(
      req({ type: "FORGED_TYPE", referenceVideoId: "x" }),
      { params: Promise.resolve({ id: "post-1" }) },
    );
    expect(res.status).toBe(400);
  });
});

describe("PATCH /api/posts/[id]/reference-video — link path", () => {
  it("returns the snapshot shape on success", async () => {
    linkReferenceVideoMock.mockResolvedValueOnce({
      id: "post-1",
      referenceVideoType: "TREND_VIDEO",
      referenceVideoId: "trend-42",
      referenceVideoSnapshot: { title: "Cool trend", createdAt: "2026-01-01T00:00:00Z" },
    });

    const res = await PATCH(
      req({ type: "TREND_VIDEO", referenceVideoId: "trend-42" }),
      { params: Promise.resolve({ id: "post-1" }) },
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      id: "post-1",
      referenceVideoType: "TREND_VIDEO",
      referenceVideoId: "trend-42",
      referenceVideoSnapshot: {
        title: "Cool trend",
        createdAt: "2026-01-01T00:00:00Z",
      },
    });
    expect(linkReferenceVideoMock).toHaveBeenCalledWith(
      "post-1",
      "TREND_VIDEO",
      "trend-42",
      "user-1",
    );
  });

  it("returns 404 when PostNotFoundError is thrown", async () => {
    linkReferenceVideoMock.mockRejectedValueOnce(new PostNotFoundError());
    const res = await PATCH(
      req({ type: "TREND_VIDEO", referenceVideoId: "trend-42" }),
      { params: Promise.resolve({ id: "missing" }) },
    );
    expect(res.status).toBe(404);
    const body = await res.json();
    expect(body.error).toBe("Post not found");
  });

  it("returns 404 when ReferenceVideoNotFoundError is thrown", async () => {
    linkReferenceVideoMock.mockRejectedValueOnce(
      new ReferenceVideoNotFoundError(),
    );
    const res = await PATCH(
      req({ type: "TREND_VIDEO", referenceVideoId: "ghost" }),
      { params: Promise.resolve({ id: "post-1" }) },
    );
    expect(res.status).toBe(404);
    const body = await res.json();
    expect(body.error).toBe("Reference video not found");
  });

  it("returns 500 with a safe message on any other failure", async () => {
    // Silence the route's intentional console.error so CI output stays
    // clean — the test still asserts the operator-side log fires.
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    linkReferenceVideoMock.mockRejectedValueOnce(new Error("DB write failed: pg state 42P02"));
    const res = await PATCH(
      req({ type: "TREND_VIDEO", referenceVideoId: "x" }),
      { params: Promise.resolve({ id: "post-1" }) },
    );
    expect(res.status).toBe(500);
    const body = await res.json();
    expect(body.error).toBe("Failed to update reference video.");
    expect(JSON.stringify(body)).not.toMatch(/pg state/);
    expect(errSpy).toHaveBeenCalled();
    errSpy.mockRestore();
  });
});

describe("PATCH /api/posts/[id]/reference-video — unlink path", () => {
  it("returns null fields on success", async () => {
    unlinkReferenceVideoMock.mockResolvedValueOnce({
      id: "post-1",
    });

    const res = await PATCH(
      req({ type: null, referenceVideoId: null }),
      { params: Promise.resolve({ id: "post-1" }) },
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      id: "post-1",
      referenceVideoType: null,
      referenceVideoId: null,
      referenceVideoSnapshot: null,
    });
  });
});
