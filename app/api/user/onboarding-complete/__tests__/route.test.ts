/**
 * Tests for PATCH /api/user/onboarding-complete — the single endpoint that
 * ends onboarding (used by BOTH the "Skip for now" controls and the normal
 * finish path on the creator and brand/community tours, plus the Settings
 * "Replay Tutorial" action).
 *
 * Covers:
 *  - auth: 401 without a session, prisma never touched
 *  - field set: marks `onboardingCompleted: true` with no body
 *  - idempotency: repeated calls keep succeeding with the same write
 *  - replay: `{ completed: false }` re-arms the tour
 *  - invalid JSON body falls back to marking complete
 *  - explicit 500 (not an unhandled throw) when the DB write fails
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const mockRequireSession = vi.hoisted(() => vi.fn());
const mockEditorHome = vi.hoisted(() => vi.fn());
vi.mock("@/lib/creator/onboarding-access", () => ({ editorOnlyOnboardingHome: () => mockEditorHome() }));
vi.mock("@/lib/session", () => ({
  requireSession: (...args: unknown[]) => mockRequireSession(...args),
}));

const mockUserUpdate = vi.hoisted(() => vi.fn());
vi.mock("@/lib/prisma", () => ({
  prisma: {
    user: {
      update: (...args: unknown[]) => mockUserUpdate(...args),
    },
  },
}));

import { PATCH } from "../route";

function patchRequest(body?: string): NextRequest {
  return new NextRequest("https://test.app/api/user/onboarding-complete", {
    method: "PATCH",
    ...(body !== undefined
      ? { body, headers: { "content-type": "application/json" } }
      : {}),
  });
}

const USER_ID = "user-1";

beforeEach(() => {
  vi.clearAllMocks();
  mockEditorHome.mockResolvedValue(null);
  mockRequireSession.mockResolvedValue({
    session: { user: { id: USER_ID } },
    userId: USER_ID,
    error: null,
  });
  mockUserUpdate.mockResolvedValue({ id: USER_ID, onboardingCompleted: true });
});

describe("PATCH /api/user/onboarding-complete", () => {
  it.each(["EDITOR", "HEAD_EDITOR"])("refuses a current %s seat despite stale creator claims", async role => {
    mockEditorHome.mockResolvedValue("/editor");
    const res = await PATCH(patchRequest());
    expect(res.status).toBe(403);
    expect(mockUserUpdate).not.toHaveBeenCalled();
  });
  it("returns 401 without a session and never writes", async () => {
    mockRequireSession.mockResolvedValue({
      session: null,
      userId: null,
      error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
    });

    const res = await PATCH(patchRequest());
    expect(res.status).toBe(401);
    expect(mockUserUpdate).not.toHaveBeenCalled();
  });

  it("marks onboardingCompleted=true with no body (the skip/finish path)", async () => {
    const res = await PATCH(patchRequest());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ success: true });
    expect(mockUserUpdate).toHaveBeenCalledWith({
      where: { id: USER_ID },
      data: { onboardingCompleted: true },
    });
  });

  it("is idempotent — a second (and third) call succeeds with the same write", async () => {
    for (let i = 0; i < 3; i++) {
      const res = await PATCH(patchRequest());
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ success: true });
    }
    expect(mockUserUpdate).toHaveBeenCalledTimes(3);
    for (const call of mockUserUpdate.mock.calls) {
      expect(call[0]).toEqual({
        where: { id: USER_ID },
        data: { onboardingCompleted: true },
      });
    }
  });

  it("supports { completed: false } for tutorial replay", async () => {
    const res = await PATCH(patchRequest(JSON.stringify({ completed: false })));
    expect(res.status).toBe(200);
    expect(mockUserUpdate).toHaveBeenCalledWith({
      where: { id: USER_ID },
      data: { onboardingCompleted: false },
    });
  });

  it("falls back to completing on an invalid JSON body", async () => {
    const res = await PATCH(patchRequest("{not json"));
    expect(res.status).toBe(200);
    expect(mockUserUpdate).toHaveBeenCalledWith({
      where: { id: USER_ID },
      data: { onboardingCompleted: true },
    });
  });

  it("returns an explicit 500 when the DB write fails", async () => {
    mockUserUpdate.mockRejectedValueOnce(new Error("db down"));
    const res = await PATCH(patchRequest());
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({
      error: "Failed to update onboarding status",
    });
  });
});
