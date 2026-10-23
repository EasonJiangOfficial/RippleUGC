/**
 * Route tests for PATCH /api/posts/[id]/reference-video — body parsing,
 * auth, and the link / unlink branches via the helper module.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const {
  requireProUserMock,
  linkReferenceVideoMock,
  unlinkReferenceVideoMock,
  PostNotFoundError,
  ReferenceVideoNotFoundError,
} = vi.hoisted(() => {
  class PostNotFoundError extends Error {
    constructor() {
      super("Post not found");
      this.name = "PostNotFoundError";
    }
  }
  class ReferenceVideoNotFoundError extends Error {
    constructor() {
      super("Reference video not found");
      this.name = "ReferenceVideoNotFoundError";
    }
  }
  return {
    requireProUserMock: vi.fn(),
    linkReferenceVideoMock: vi.fn(),
    unlinkReferenceVideoMock: vi.fn(),
    PostNotFoundError,
    ReferenceVideoNotFoundError,
  };
});

vi.mock("@/lib/plan", () => ({ requireSoftwareFeatureUser: requireProUserMock }));
vi.mock("@/lib/posts/reference-video", () => ({
  linkReferenceVideo: linkReferenceVideoMock,
  unlinkReferenceVideo: unlinkReferenceVideoMock,
  PostNotFoundError,
  ReferenceVideoNotFoundError,
}));

import { PATCH } from "@/app/api/posts/[id]/reference-video/route";

function makeReq(body: unknown): NextRequest {
  return new NextRequest("http://localhost/api/posts/p1/reference-video", {
    method: "PATCH",
    body: JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
  });
}

const params = Promise.resolve({ id: "p1" });

beforeEach(() => {
  vi.clearAllMocks();
});

describe("PATCH /api/posts/[id]/reference-video", () => {
  it("returns 401 when the session is missing", async () => {
    requireProUserMock.mockResolvedValue({
      userId: null,
      error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
    });
    const res = await PATCH(
      makeReq({ type: "TREND_VIDEO", referenceVideoId: "t1" }),
      { params },
    );
    expect(res.status).toBe(401);
    expect(linkReferenceVideoMock).not.toHaveBeenCalled();
  });

  it("returns 403 for a non-Pro user", async () => {
    requireProUserMock.mockResolvedValue({
      userId: null,
      error: NextResponse.json({ error: "Pro only" }, { status: 403 }),
    });
    const res = await PATCH(
      makeReq({ type: "TREND_VIDEO", referenceVideoId: "t1" }),
      { params },
    );
    expect(res.status).toBe(403);
    expect(linkReferenceVideoMock).not.toHaveBeenCalled();
  });

  it("returns 400 when extra keys are sent (strict schema)", async () => {
    requireProUserMock.mockResolvedValue({ userId: "u1", error: null });
    const res = await PATCH(
      makeReq({ type: "TREND_VIDEO", referenceVideoId: "t1", extra: "field" }),
      { params },
    );
    expect(res.status).toBe(400);
  });

  it("returns 400 for invalid JSON", async () => {
    requireProUserMock.mockResolvedValue({ userId: "u1", error: null });
    const req = new NextRequest("http://localhost/api/posts/p1/reference-video", {
      method: "PATCH",
      body: "not json",
      headers: { "Content-Type": "application/json" },
    });
    const res = await PATCH(req, { params });
    expect(res.status).toBe(400);
  });

  it("returns 400 when type is missing", async () => {
    requireProUserMock.mockResolvedValue({ userId: "u1", error: null });
    const res = await PATCH(makeReq({ referenceVideoId: "t1" }), { params });
    expect(res.status).toBe(400);
  });

  it("returns 400 when referenceVideoId is missing for a link", async () => {
    requireProUserMock.mockResolvedValue({ userId: "u1", error: null });
    const res = await PATCH(makeReq({ type: "TREND_VIDEO" }), { params });
    expect(res.status).toBe(400);
  });

  it("returns 400 for a half-unlink (one null, one set)", async () => {
    requireProUserMock.mockResolvedValue({ userId: "u1", error: null });
    const res = await PATCH(
      makeReq({ type: null, referenceVideoId: "t1" }),
      { params },
    );
    expect(res.status).toBe(400);
  });

  it("returns 400 for an invalid type", async () => {
    requireProUserMock.mockResolvedValue({ userId: "u1", error: null });
    const res = await PATCH(
      makeReq({ type: "BOGUS", referenceVideoId: "t1" }),
      { params },
    );
    expect(res.status).toBe(400);
  });

  it("links a TrendVideo (happy path)", async () => {
    requireProUserMock.mockResolvedValue({ userId: "u1", error: null });
    linkReferenceVideoMock.mockResolvedValue({
      id: "p1",
      referenceVideoType: "TREND_VIDEO",
      referenceVideoId: "t1",
      referenceVideoSnapshot: { title: "snap" },
    });
    const res = await PATCH(
      makeReq({ type: "TREND_VIDEO", referenceVideoId: "t1" }),
      { params },
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.referenceVideoType).toBe("TREND_VIDEO");
    expect(linkReferenceVideoMock).toHaveBeenCalledWith(
      "p1",
      "TREND_VIDEO",
      "t1",
      "u1",
    );
  });

  it("unlinks (both fields null)", async () => {
    requireProUserMock.mockResolvedValue({ userId: "u1", error: null });
    unlinkReferenceVideoMock.mockResolvedValue({
      id: "p1",
      referenceVideoType: null,
      referenceVideoId: null,
      referenceVideoSnapshot: null,
    });
    const res = await PATCH(
      makeReq({ type: null, referenceVideoId: null }),
      { params },
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.referenceVideoType).toBeNull();
    expect(body.referenceVideoId).toBeNull();
    expect(unlinkReferenceVideoMock).toHaveBeenCalledWith("p1", "u1");
    expect(linkReferenceVideoMock).not.toHaveBeenCalled();
  });

  it("returns 404 when the post is missing", async () => {
    requireProUserMock.mockResolvedValue({ userId: "u1", error: null });
    linkReferenceVideoMock.mockRejectedValue(new PostNotFoundError());
    const res = await PATCH(
      makeReq({ type: "TREND_VIDEO", referenceVideoId: "t1" }),
      { params },
    );
    expect(res.status).toBe(404);
    const body = await res.json();
    expect(body.error).toMatch(/post/i);
  });

  it("returns 404 when the reference video is missing", async () => {
    requireProUserMock.mockResolvedValue({ userId: "u1", error: null });
    linkReferenceVideoMock.mockRejectedValue(new ReferenceVideoNotFoundError());
    const res = await PATCH(
      makeReq({ type: "TREND_VIDEO", referenceVideoId: "missing" }),
      { params },
    );
    expect(res.status).toBe(404);
    const body = await res.json();
    expect(body.error).toMatch(/reference/i);
  });

  it("returns 500 on an unexpected helper error", async () => {
    requireProUserMock.mockResolvedValue({ userId: "u1", error: null });
    linkReferenceVideoMock.mockRejectedValue(new Error("db down"));
    const res = await PATCH(
      makeReq({ type: "TREND_VIDEO", referenceVideoId: "t1" }),
      { params },
    );
    expect(res.status).toBe(500);
  });
});
