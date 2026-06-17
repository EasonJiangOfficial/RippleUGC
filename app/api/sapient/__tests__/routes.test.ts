/**
 * Sapient API route security + gating: cap enforcement, body validation, the
 * webhook never trusting its body, and per-user scoping (IDOR) on scan detail.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const mockAccess = vi.fn();
const mockMonthly = vi.fn();
const mockSubmit = vi.fn();
const mockSettle = vi.fn();
const mockCreate = vi.fn();
const mockFindFirst = vi.fn();
const mockFindUnique = vi.fn();
const mockFindMany = vi.fn();

vi.mock("@/lib/sapient/access", () => ({
  requireSapientAccess: () => mockAccess(),
  monthlyScanCount: (...a: unknown[]) => mockMonthly(...a),
  SAPIENT_MONTHLY_SCAN_CAP: 10,
}));
vi.mock("@/lib/sapient/client", async () => {
  class SapientApiError extends Error {}
  return {
    submitScan: (...a: unknown[]) => mockSubmit(...a),
    SCAN_COST_CENTS: { mary: 50, qualia: 100 },
    SapientApiError,
  };
});
vi.mock("@/lib/sapient/settle", () => ({
  settleScanById: (...a: unknown[]) => mockSettle(...a),
}));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    sapientScan: {
      create: (...a: unknown[]) => mockCreate(...a),
      findFirst: (...a: unknown[]) => mockFindFirst(...a),
      findUnique: (...a: unknown[]) => mockFindUnique(...a),
      findMany: (...a: unknown[]) => mockFindMany(...a),
    },
  },
}));

import { POST as submitPost } from "@/app/api/sapient/scans/route";
import { GET as detailGet } from "@/app/api/sapient/scans/[id]/route";
import { POST as webhookPost } from "@/app/api/webhooks/sapient/route";

const req = (body: unknown) =>
  new NextRequest("https://app.example.com/api/sapient/scans", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

beforeEach(() => {
  vi.clearAllMocks();
  mockAccess.mockResolvedValue({ userId: "u1", isAdmin: false, error: null });
  mockMonthly.mockResolvedValue(0);
  mockSubmit.mockResolvedValue({ scanId: "sc_1" });
  mockCreate.mockResolvedValue({ id: "row1", scanId: "sc_1", status: "QUEUED", createdAt: new Date() });
});

describe("POST /api/sapient/scans — gating + validation", () => {
  it("returns the access error (e.g. 403) without submitting", async () => {
    mockAccess.mockResolvedValue({
      error: NextResponse.json({ error: "Max only" }, { status: 403 }),
    });
    const res = await submitPost(req({ source: "URL", videoUrl: "https://x/v.mp4" }));
    expect(res.status).toBe(403);
    expect(mockSubmit).not.toHaveBeenCalled();
  });

  it("429s when the monthly cap is reached (non-admin)", async () => {
    mockMonthly.mockResolvedValue(10);
    const res = await submitPost(req({ source: "URL", videoUrl: "https://x/v.mp4" }));
    expect(res.status).toBe(429);
    expect(mockSubmit).not.toHaveBeenCalled();
  });

  it("lets ADMIN past the cap", async () => {
    mockAccess.mockResolvedValue({ userId: "admin", isAdmin: true, error: null });
    mockMonthly.mockResolvedValue(9999);
    const res = await submitPost(req({ source: "URL", videoUrl: "https://x/v.mp4" }));
    expect(res.status).toBe(201);
    expect(mockSubmit).toHaveBeenCalled();
  });

  it("400s an invalid body (bad url / bad source)", async () => {
    expect((await submitPost(req({ source: "URL", videoUrl: "not-a-url" }))).status).toBe(400);
    expect((await submitPost(req({ source: "HACK", videoUrl: "https://x/v.mp4" }))).status).toBe(400);
  });

  it("submits + persists a valid request (201)", async () => {
    const res = await submitPost(req({ source: "URL", videoUrl: "https://cdn/v.mp4", title: "t" }));
    expect(res.status).toBe(201);
    expect(mockSubmit).toHaveBeenCalledWith(
      expect.objectContaining({ videoUrl: "https://cdn/v.mp4" }),
    );
    expect(mockCreate).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ userId: "u1", costCents: 100 }) }),
    );
  });
});

describe("GET /api/sapient/scans/[id] — per-user scoping (IDOR)", () => {
  it("404s when the scan isn't the caller's (findFirst scoped by userId)", async () => {
    mockFindFirst.mockResolvedValue(null);
    const res = await detailGet(new NextRequest("https://app/x"), {
      params: Promise.resolve({ id: "someone-elses" }),
    });
    expect(res.status).toBe(404);
    expect(mockFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "someone-elses", userId: "u1" } }),
    );
  });

  it("returns the caller's own completed scan without re-settling", async () => {
    mockFindFirst.mockResolvedValue({ id: "row1", userId: "u1", status: "COMPLETE", scanId: "sc_1" });
    const res = await detailGet(new NextRequest("https://app/x"), {
      params: Promise.resolve({ id: "row1" }),
    });
    expect(res.status).toBe(200);
    expect(mockSettle).not.toHaveBeenCalled(); // terminal → no lazy settle
  });
});

describe("POST /api/webhooks/sapient — never trusts the body", () => {
  it("uses only scan_id and re-fetches (settleScanById), ignoring other fields", async () => {
    mockSettle.mockResolvedValue("COMPLETE");
    const res = await webhookPost(
      req({ scan_id: "sc_9", status: "COMPLETE", overall_score: 999, insights: ["evil"] }),
    );
    expect(res.status).toBe(200);
    expect(mockSettle).toHaveBeenCalledWith("sc_9");
    expect(mockSettle).toHaveBeenCalledTimes(1);
  });

  it("400s a body with no scan_id", async () => {
    expect((await webhookPost(req({ status: "COMPLETE" }))).status).toBe(400);
  });

  it("still 200s when settle throws (no retry-storm; worker is the backstop)", async () => {
    mockSettle.mockRejectedValue(new Error("api down"));
    const res = await webhookPost(req({ scan_id: "sc_x" }));
    expect(res.status).toBe(200);
  });
});
