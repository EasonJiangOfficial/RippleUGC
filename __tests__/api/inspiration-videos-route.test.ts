/**
 * Tests for GET /api/inspiration/videos.
 *
 * Covers:
 *   - 403 when the caller is not Pro / Admin / on an active trial.
 *   - 200 with default params hitting listInspirationVideos({type:"all"}).
 *   - `?type=trend` passes through to the lib filter.
 *   - `?type=public_creator` passes through to the lib filter.
 *   - Unknown `?type=` value falls back to "all" (defensive).
 *   - `?limit=42&cursor=abc` are forwarded.
 *   - Non-numeric limit is dropped (undefined → lib applies default).
 *   - 500 when the lib throws (with safe error message — no internals).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";
import { NextResponse } from "next/server";

const requireProUserMock = vi.fn();
const listInspirationVideosMock = vi.fn();

vi.mock("@/lib/plan", () => ({
  requireSoftwareFeatureUser: () => requireProUserMock(),
}));

vi.mock("@/lib/inspiration/videos-list", () => ({
  listInspirationVideos: (args: unknown) => listInspirationVideosMock(args),
}));

import { GET } from "@/app/api/inspiration/videos/route";

function req(qs: string): NextRequest {
  return new NextRequest(`http://localhost/api/inspiration/videos${qs}`);
}

beforeEach(() => {
  vi.clearAllMocks();
  requireProUserMock.mockResolvedValue({ userId: "user-1", error: null });
  listInspirationVideosMock.mockResolvedValue({
    items: [
      // The card type values match `ReferenceVideoType` on the wire —
      // TREND_VIDEO / PUBLIC_CREATOR_VIDEO. Using the wrong literal here
      // would let a bad type-mapping change slip through.
      { type: "TREND_VIDEO", id: "t1", createdAt: "2026-05-01T00:00:00Z" },
    ],
    nextCursor: null,
  });
});

describe("GET /api/inspiration/videos", () => {
  it("returns 403 when the caller is not Pro", async () => {
    requireProUserMock.mockResolvedValueOnce({
      userId: null,
      error: NextResponse.json({ error: "Pro feature" }, { status: 403 }),
    });
    const res = await GET(req(""));
    expect(res.status).toBe(403);
  });

  it("defaults to type='all' when no query params provided", async () => {
    const res = await GET(req(""));
    expect(res.status).toBe(200);
    expect(listInspirationVideosMock).toHaveBeenCalledWith({
      cursor: null,
      limit: undefined,
      type: "all",
    });
  });

  it("forwards type=trend to the lib filter", async () => {
    const res = await GET(req("?type=trend"));
    expect(res.status).toBe(200);
    const call = listInspirationVideosMock.mock.calls[0][0];
    expect(call.type).toBe("trend");
  });

  it("forwards type=public_creator to the lib filter", async () => {
    await GET(req("?type=public_creator"));
    const call = listInspirationVideosMock.mock.calls[0][0];
    expect(call.type).toBe("public_creator");
  });

  it("falls back to type='all' on an unknown ?type= value (defensive)", async () => {
    await GET(req("?type=hijacked"));
    const call = listInspirationVideosMock.mock.calls[0][0];
    expect(call.type).toBe("all");
  });

  it("forwards limit + cursor", async () => {
    await GET(req("?limit=42&cursor=abc123"));
    const call = listInspirationVideosMock.mock.calls[0][0];
    expect(call.limit).toBe(42);
    expect(call.cursor).toBe("abc123");
  });

  it("drops a non-numeric limit to undefined (lib applies default)", async () => {
    await GET(req("?limit=not-a-number"));
    const call = listInspirationVideosMock.mock.calls[0][0];
    expect(call.limit).toBeUndefined();
  });

  it("returns 500 with a safe error message when the lib throws (no internals)", async () => {
    // Silence the route's intentional console.error so CI output stays
    // clean — real unexpected logs in other tests remain visible.
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    listInspirationVideosMock.mockRejectedValueOnce(
      new Error("PostgreSQL connection terminated"),
    );
    const res = await GET(req(""));
    expect(res.status).toBe(500);
    const body = await res.json();
    expect(body.error).toBe("Failed to load inspiration videos.");
    // The PG internals are NEVER surfaced to the client.
    expect(JSON.stringify(body)).not.toMatch(/PostgreSQL/);
    // The route DID log the failure server-side (operator-visible).
    expect(errSpy).toHaveBeenCalled();
    errSpy.mockRestore();
  });

  it("returns the page shape { items, nextCursor } unchanged from the lib", async () => {
    const res = await GET(req(""));
    const body = await res.json();
    expect(body).toEqual({
      items: [
        { type: "TREND_VIDEO", id: "t1", createdAt: "2026-05-01T00:00:00Z" },
      ],
      nextCursor: null,
    });
  });
});
