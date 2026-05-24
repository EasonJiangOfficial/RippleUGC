/**
 * Tests for POST /api/admin/trending-formats/[id]/videos/[videoId]/refetch.
 *
 * Re-queues a single example video for metadata fetching. Used by the
 * Admin > Inspiration tab when an individual video row gets stuck or
 * needs a refresh.
 *
 * Coverage:
 *   - 401/403 when the caller is not an admin (delegated to requireAdmin).
 *   - 200 + { ok: true } on the happy path; the lib function is called
 *     with (formatId, videoId).
 *   - 404 when the lib throws "Example video not found" (mapped status).
 *   - 500 with the lib's error message for any other failure.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const requireAdminMock = vi.fn();
const refetchExampleVideoMock = vi.fn();

vi.mock("@/lib/admin-auth", () => ({
  requireAdmin: () => requireAdminMock(),
}));

vi.mock("@/lib/inspiration/trending-formats", () => ({
  refetchExampleVideo: (id: string, vid: string) =>
    refetchExampleVideoMock(id, vid),
}));

import { POST } from "@/app/api/admin/trending-formats/[id]/videos/[videoId]/refetch/route";

function req(): NextRequest {
  return new NextRequest("http://localhost/x", { method: "POST" });
}

beforeEach(() => {
  vi.clearAllMocks();
  requireAdminMock.mockResolvedValue({ userId: "admin-1", error: null });
  refetchExampleVideoMock.mockResolvedValue(undefined);
});

describe("POST /admin/trending-formats/[id]/videos/[videoId]/refetch", () => {
  it("returns the admin guard's error response unchanged when non-admin", async () => {
    requireAdminMock.mockResolvedValueOnce({
      userId: null,
      error: NextResponse.json({ error: "Forbidden" }, { status: 403 }),
    });
    const res = await POST(req(), {
      params: Promise.resolve({ id: "fmt-1", videoId: "vid-1" }),
    });
    expect(res.status).toBe(403);
    expect(refetchExampleVideoMock).not.toHaveBeenCalled();
  });

  it("calls refetchExampleVideo with both path params on the happy path", async () => {
    const res = await POST(req(), {
      params: Promise.resolve({ id: "fmt-42", videoId: "vid-99" }),
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(refetchExampleVideoMock).toHaveBeenCalledWith("fmt-42", "vid-99");
  });

  it("maps the lib's 'Example video not found' to 404", async () => {
    refetchExampleVideoMock.mockRejectedValueOnce(
      new Error("Example video not found"),
    );
    const res = await POST(req(), {
      params: Promise.resolve({ id: "fmt-1", videoId: "missing" }),
    });
    expect(res.status).toBe(404);
    const body = await res.json();
    expect(body.error).toBe("Example video not found");
  });

  it("maps any other Error to 500 with the error message", async () => {
    refetchExampleVideoMock.mockRejectedValueOnce(
      new Error("Redis connection lost"),
    );
    const res = await POST(req(), {
      params: Promise.resolve({ id: "fmt-1", videoId: "vid-1" }),
    });
    expect(res.status).toBe(500);
    const body = await res.json();
    expect(body.error).toBe("Redis connection lost");
  });

  it("maps a non-Error throw to 500 with a generic message", async () => {
    refetchExampleVideoMock.mockRejectedValueOnce("plain string");
    const res = await POST(req(), {
      params: Promise.resolve({ id: "fmt-1", videoId: "vid-1" }),
    });
    expect(res.status).toBe(500);
    const body = await res.json();
    expect(body.error).toBe("Failed to refetch example video");
  });
});
