/**
 * Tests for POST /api/posts/ensure-daily — the route that triggers server-side
 * daily generation of real empty draft rows. Auth gate (401), zod validation
 * (400), and the happy path (delegates to ensureDailyRows, returns { created }).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const mockRequireSession = vi.hoisted(() => vi.fn());
const mockEnsureDailyRows = vi.hoisted(() => vi.fn());

vi.mock("@/lib/session", () => ({
  requireSession: () => mockRequireSession(),
}));

vi.mock("@/lib/posts/ensure-daily-rows", () => ({
  ensureDailyRows: (...args: unknown[]) => mockEnsureDailyRows(...args),
}));

import { POST } from "@/app/api/posts/ensure-daily/route";

function makeReq(body: unknown): NextRequest {
  return new NextRequest("http://localhost/api/posts/ensure-daily", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mockRequireSession.mockResolvedValue({ userId: "u1", error: null });
  mockEnsureDailyRows.mockResolvedValue({ created: 0 });
});

describe("POST /api/posts/ensure-daily", () => {
  it("401s when unauthenticated", async () => {
    mockRequireSession.mockResolvedValue({
      userId: null,
      error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
    });

    const res = await POST(makeReq({ today: "2026-06-18", tzOffsetMinutes: 0 }));

    expect(res.status).toBe(401);
    expect(mockEnsureDailyRows).not.toHaveBeenCalled();
  });

  it("400s on a malformed today", async () => {
    const res = await POST(makeReq({ today: "2026-6-1", tzOffsetMinutes: 0 }));

    expect(res.status).toBe(400);
    expect(mockEnsureDailyRows).not.toHaveBeenCalled();
  });

  it("400s on an out-of-range tzOffsetMinutes", async () => {
    const res = await POST(
      makeReq({ today: "2026-06-18", tzOffsetMinutes: 5000 }),
    );

    expect(res.status).toBe(400);
    expect(mockEnsureDailyRows).not.toHaveBeenCalled();
  });

  it("400s on a non-integer tzOffsetMinutes", async () => {
    const res = await POST(
      makeReq({ today: "2026-06-18", tzOffsetMinutes: 1.5 }),
    );

    expect(res.status).toBe(400);
    expect(mockEnsureDailyRows).not.toHaveBeenCalled();
  });

  it("happy path: delegates to ensureDailyRows and returns { created }", async () => {
    mockEnsureDailyRows.mockResolvedValue({ created: 4 });

    const res = await POST(
      makeReq({ today: "2026-06-18", tzOffsetMinutes: 300 }),
    );
    const data = await res.json();

    expect(res.status).toBe(200);
    expect(data).toEqual({ created: 4 });
    expect(mockEnsureDailyRows).toHaveBeenCalledWith({
      userId: "u1",
      today: "2026-06-18",
      tzOffsetMinutes: 300,
    });
  });

  it("500s when the engine throws", async () => {
    mockEnsureDailyRows.mockRejectedValue(new Error("boom"));

    const res = await POST(makeReq({ today: "2026-06-18", tzOffsetMinutes: 0 }));

    expect(res.status).toBe(500);
  });
});
