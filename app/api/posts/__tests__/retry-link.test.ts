/**
 * Tests for the PUBLIC, token-gated one-click retry endpoint
 * (GET /api/posts/[id]/retry-link?token=...).
 *
 * It NEVER trusts the raw [id] in the URL — it re-derives postId + targetId
 * from the verified token. We mock the shared retry core so we can assert the
 * endpoint maps each retry outcome to the right /retry-result redirect:
 *   - missing / forged / expired token → ?status=invalid (no retry runs)
 *   - URL id ≠ signed postId           → ?status=invalid (no retry runs)
 *   - retry ok                          → ?status=success
 *   - retry cap (429 + code)            → ?status=cap
 *   - retry 409 "Only FAILED..."        → ?status=already
 *   - retry 409 "still processing"      → ?status=processing
 *   - retry 500                          → ?status=failed
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mockRetryPublishTarget = vi.fn();
vi.mock("@/lib/posts/retry-publish", () => ({
  retryPublishTarget: (...a: unknown[]) => mockRetryPublishTarget(...a),
}));

import { GET } from "../[id]/retry-link/route";
import { signRetryToken } from "@/lib/posts/retry-token";

const SECRET = "test-nextauth-secret-aaaaaaaaaaaaaaaaaaaa";

function req(postId: string, token: string | null): NextRequest {
  const url = new URL(`http://localhost/api/posts/${postId}/retry-link`);
  if (token !== null) url.searchParams.set("token", token);
  return new NextRequest(url, { method: "GET" });
}

/** Extract the `status` query param from a redirect Location header. */
function redirectStatus(res: Response): { code: number; status: string | null } {
  const loc = res.headers.get("location") ?? "";
  const status = loc ? new URL(loc).searchParams.get("status") : null;
  return { code: res.status, status };
}

beforeEach(() => {
  vi.clearAllMocks();
  process.env.NEXTAUTH_SECRET = SECRET;
  process.env.NEXTAUTH_URL = "https://app.test";
});

describe("retry-link — token gate (no retry runs)", () => {
  it("missing token → redirect ?status=invalid, never calls retry", async () => {
    const res = await GET(req("sp_1", null), {
      params: Promise.resolve({ id: "sp_1" }),
    });
    const { code, status } = redirectStatus(res);
    expect(code).toBe(303);
    expect(status).toBe("invalid");
    expect(mockRetryPublishTarget).not.toHaveBeenCalled();
  });

  it("forged token → ?status=invalid, never calls retry", async () => {
    const res = await GET(req("sp_1", "garbage.garbage"), {
      params: Promise.resolve({ id: "sp_1" }),
    });
    const { status } = redirectStatus(res);
    expect(status).toBe("invalid");
    expect(mockRetryPublishTarget).not.toHaveBeenCalled();
  });

  it("expired token → ?status=invalid", async () => {
    const expired = signRetryToken({ postId: "sp_1", targetId: "pt_1" }, -1000);
    const res = await GET(req("sp_1", expired), {
      params: Promise.resolve({ id: "sp_1" }),
    });
    expect(redirectStatus(res).status).toBe("invalid");
    expect(mockRetryPublishTarget).not.toHaveBeenCalled();
  });

  it("URL id ≠ signed postId → ?status=invalid (tamper guard)", async () => {
    const token = signRetryToken({ postId: "sp_REAL", targetId: "pt_1" });
    const res = await GET(req("sp_OTHER", token), {
      params: Promise.resolve({ id: "sp_OTHER" }),
    });
    expect(redirectStatus(res).status).toBe("invalid");
    expect(mockRetryPublishTarget).not.toHaveBeenCalled();
  });
});

describe("retry-link — outcome mapping (valid token)", () => {
  function validReq() {
    const token = signRetryToken({ postId: "sp_1", targetId: "pt_1" });
    return GET(req("sp_1", token), { params: Promise.resolve({ id: "sp_1" }) });
  }

  it("ok → ?status=success, calls retry with the token's ids", async () => {
    mockRetryPublishTarget.mockResolvedValue({
      ok: true,
      platformPostId: "tt_live",
    });
    const res = await validReq();
    expect(redirectStatus(res).status).toBe("success");
    expect(mockRetryPublishTarget).toHaveBeenCalledWith({
      postId: "sp_1",
      targetId: "pt_1",
    });
  });

  it("TikTok cap (429 + code) → ?status=cap", async () => {
    mockRetryPublishTarget.mockResolvedValue({
      ok: false,
      status: 429,
      code: "TIKTOK_RATE_CAP",
      error: "daily cap",
    });
    expect(redirectStatus(await validReq()).status).toBe("cap");
  });

  it("409 Only FAILED → ?status=already", async () => {
    mockRetryPublishTarget.mockResolvedValue({
      ok: false,
      status: 409,
      error: "Target is PUBLISHED. Only FAILED targets can be retried",
    });
    expect(redirectStatus(await validReq()).status).toBe("already");
  });

  it("409 still processing → ?status=processing", async () => {
    mockRetryPublishTarget.mockResolvedValue({
      ok: false,
      status: 409,
      error: "Post for Me is still processing the previous attempt.",
    });
    expect(redirectStatus(await validReq()).status).toBe("processing");
  });

  it("500 → ?status=failed", async () => {
    mockRetryPublishTarget.mockResolvedValue({
      ok: false,
      status: 500,
      error: "boom",
    });
    expect(redirectStatus(await validReq()).status).toBe("failed");
  });

  it("retry throws → ?status=failed (never crashes the public endpoint)", async () => {
    mockRetryPublishTarget.mockRejectedValue(new Error("db down"));
    expect(redirectStatus(await validReq()).status).toBe("failed");
  });
});
