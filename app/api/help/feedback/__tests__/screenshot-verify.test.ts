/**
 * Task #131 — POST /api/help/feedback accepted a client-supplied
 * `screenshotPath` with NO validation: nothing stopped it naming another
 * user's `feedback/{otherUserId}/...` key, or an object that was never
 * actually uploaded / oversized / the wrong type. This adds:
 *   1. An OWNERSHIP check (must be under `feedback/{thisUserId}/`) BEFORE any
 *      I/O or delete.
 *   2. A `headObject` re-verify: a path outside the allowlist/cap gets
 *      DELETED (we've just proven we own it) and dropped from the row; a
 *      path that was never uploaded is silently dropped (benign case); the
 *      feedback itself still saves either way.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const requireSessionMock = vi.fn();
const checkRateLimitMock = vi.fn();
const headObjectMock = vi.fn();
const deleteStorageObjectMock = vi.fn();
const userFindUniqueMock = vi.fn();
const feedbackCreateMock = vi.fn();

vi.mock("@/lib/session", () => ({ requireSession: () => requireSessionMock() }));
vi.mock("@/lib/rate-limit", () => ({
  checkRateLimit: (...args: unknown[]) => checkRateLimitMock(...args),
}));
vi.mock("@/lib/storage", () => ({
  headObject: (...args: unknown[]) => headObjectMock(...args),
  deleteStorageObject: (...args: unknown[]) => deleteStorageObjectMock(...args),
}));
vi.mock("@/app/api/help/screenshot/route", () => ({ MAX_SCREENSHOT_BYTES: 5 * 1024 * 1024 }));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    user: { findUnique: (...args: unknown[]) => userFindUniqueMock(...args) },
    feedback: { create: (...args: unknown[]) => feedbackCreateMock(...args) },
  },
}));

import { POST } from "@/app/api/help/feedback/route";

const USER_ID = "u1";
function req(body: unknown) {
  return new NextRequest("https://rippleugc.com/api/help/feedback", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  requireSessionMock.mockResolvedValue({ userId: USER_ID, error: null });
  checkRateLimitMock.mockResolvedValue({ allowed: true });
  userFindUniqueMock.mockResolvedValue({ email: "u1@example.com", name: "U1" });
  feedbackCreateMock.mockImplementation((args: { data: unknown }) =>
    Promise.resolve({ id: "fb1", ...(args.data as object) }),
  );
  deleteStorageObjectMock.mockResolvedValue(undefined);
});

const BASE = { category: "BUG" as const, message: "Something broke on the dashboard page" };

describe("POST /api/help/feedback — screenshotPath ownership + head-verify", () => {
  it("refuses a path outside this user's own prefix WITHOUT touching S3", async () => {
    const res = await POST(
      req({ ...BASE, screenshotPath: "feedback/someone-else/x.png" }),
    );
    expect(res.status).toBe(400);
    expect(headObjectMock).not.toHaveBeenCalled();
    expect(deleteStorageObjectMock).not.toHaveBeenCalled();
    expect(feedbackCreateMock).not.toHaveBeenCalled();
  });

  it("refuses a traversal attempt in an otherwise-prefixed path", async () => {
    const res = await POST(
      req({ ...BASE, screenshotPath: `feedback/${USER_ID}/../../other/x.png` }),
    );
    expect(res.status).toBe(400);
    expect(headObjectMock).not.toHaveBeenCalled();
  });

  it("drops a screenshotPath that was never actually uploaded, but still saves the feedback", async () => {
    headObjectMock.mockResolvedValue(null);
    const res = await POST(
      req({ ...BASE, screenshotPath: `feedback/${USER_ID}/missing.png` }),
    );
    expect(res.status).toBe(201);
    expect(feedbackCreateMock).toHaveBeenCalledTimes(1);
    const data = feedbackCreateMock.mock.calls[0][0].data;
    expect(data.screenshotPath).toBeUndefined();
  });

  it("deletes and drops an oversized real object (ownership already proven, so deletion is safe)", async () => {
    headObjectMock.mockResolvedValue({
      contentLength: 6 * 1024 * 1024,
      contentType: "image/png",
    });
    const path = `feedback/${USER_ID}/big.png`;
    const res = await POST(req({ ...BASE, screenshotPath: path }));
    expect(res.status).toBe(201);
    expect(deleteStorageObjectMock).toHaveBeenCalledWith(path);
    const data = feedbackCreateMock.mock.calls[0][0].data;
    expect(data.screenshotPath).toBeUndefined();
  });

  it("keeps a real, in-cap, allowlisted screenshot", async () => {
    headObjectMock.mockResolvedValue({ contentLength: 1000, contentType: "image/jpeg" });
    const path = `feedback/${USER_ID}/ok.jpg`;
    const res = await POST(req({ ...BASE, screenshotPath: path }));
    expect(res.status).toBe(201);
    expect(deleteStorageObjectMock).not.toHaveBeenCalled();
    const data = feedbackCreateMock.mock.calls[0][0].data;
    expect(data.screenshotPath).toBe(path);
  });

  it("saves feedback with no screenshotPath at all, unaffected", async () => {
    const res = await POST(req({ ...BASE }));
    expect(res.status).toBe(201);
    expect(headObjectMock).not.toHaveBeenCalled();
  });
});
