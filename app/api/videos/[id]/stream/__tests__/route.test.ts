/**
 * GET /api/videos/[id]/stream redirects to a presigned S3 URL instead of
 * proxying the bytes through the function (2026-11-16, Vercel cost pass).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const m = vi.hoisted(() => ({
  session: vi.fn(),
  findFirst: vi.fn(),
  sign: vi.fn(),
  download: vi.fn(),
}));
vi.mock("@/lib/session", () => ({ requireSession: () => m.session() }));
vi.mock("@/lib/prisma", () => ({ prisma: { video: { findFirst: (...a: unknown[]) => m.findFirst(...a) } } }));
vi.mock("@/lib/storage", () => ({
  createSignedDownloadUrl: (...a: unknown[]) => m.sign(...a),
  downloadFile: (...a: unknown[]) => m.download(...a),
}));

import { GET } from "@/app/api/videos/[id]/stream/route";

const SIGNED = "https://bucket.s3.amazonaws.com/videos/u1/v1.mp4?X-Amz-Signature=abc";

function get(range?: string) {
  const req = new NextRequest("http://localhost/api/videos/v1/stream", {
    headers: range ? { range } : {},
  });
  return GET(req, { params: Promise.resolve({ id: "v1" }) });
}

beforeEach(() => {
  vi.clearAllMocks();
  m.session.mockResolvedValue({ userId: "u1", error: null });
  m.findFirst.mockResolvedValue({ storagePath: "videos/u1/v1.mp4" });
  m.sign.mockResolvedValue(SIGNED);
});

describe("GET /api/videos/[id]/stream", () => {
  it("302s to the presigned URL of the owner's object, never touching the bytes", async () => {
    const res = await get();
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe(SIGNED);
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    // 6 h: a player left open past a 1 h URL 403s on its next play or seek.
    expect(m.sign).toHaveBeenCalledWith("videos/u1/v1.mp4", 6 * 3600);
    expect(m.download).not.toHaveBeenCalled();
    expect(m.findFirst.mock.calls[0][0].where).toEqual({ id: "v1", userId: "u1" });
  });

  it("a Range request gets the same redirect: S3 answers the 206", async () => {
    const res = await get("bytes=100-200");
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe(SIGNED);
    expect(m.download).not.toHaveBeenCalled();
  });

  it("no session: the session error, nothing signed", async () => {
    m.session.mockResolvedValue({ userId: null, error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }) });
    const res = await get();
    expect(res.status).toBe(401);
    expect(m.findFirst).not.toHaveBeenCalled();
    expect(m.sign).not.toHaveBeenCalled();
  });

  it("another user's video (or none): 404, nothing signed", async () => {
    m.findFirst.mockResolvedValue(null);
    const res = await get();
    expect(res.status).toBe(404);
    expect(m.sign).not.toHaveBeenCalled();
  });

  it("a presign failure is a 502, as the old storage failure was", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    m.sign.mockRejectedValue(new Error("no creds"));
    const res = await get();
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({ error: "Failed to stream video" });
  });
});
