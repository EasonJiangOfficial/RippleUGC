/**
 * Tests for the PUBLIC, token-gated one-click retry endpoint
 * (GET /api/posts/[id]/retry-link?token=...).
 *
 * It NEVER trusts the raw [id] in the URL — it re-derives postId + targetId
 * from the verified token. Since the async-retry change it no longer publishes
 * inline; it does a light status check then ENQUEUES to the worker and maps to
 * a /retry-result redirect:
 *   - missing / forged / expired token → ?status=invalid (no enqueue)
 *   - URL id ≠ signed postId           → ?status=invalid (no enqueue)
 *   - target missing                   → ?status=failed  (no enqueue)
 *   - target not FAILED (replay)       → ?status=already (no enqueue)
 *   - target FAILED                    → enqueue + ?status=processing
 *   - enqueue throws                   → ?status=failed
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const store = vi.hoisted(() => ({ target: null as any }));
vi.mock("@/lib/prisma", () => ({
  prisma: { postTarget: { findFirst: async () => store.target } },
}));

const mockEnqueueRetryTarget = vi.fn(async (..._a: unknown[]) => {});
vi.mock("@/lib/queue", () => ({
  enqueueRetryTarget: (...a: unknown[]) => mockEnqueueRetryTarget(...a),
}));

const shutdownMock = vi.hoisted(() => ({ isShutDown: vi.fn(async () => false) }));
vi.mock("@/lib/shutdown", async (orig) => ({
  ...(await orig<typeof import("@/lib/shutdown")>()),
  isShutDown: () => shutdownMock.isShutDown(),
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
  store.target = { status: "FAILED" };
});

describe("retry-link — token gate (no enqueue)", () => {
  it("missing token → redirect ?status=invalid, never enqueues", async () => {
    const res = await GET(req("sp_1", null), {
      params: Promise.resolve({ id: "sp_1" }),
    });
    const { code, status } = redirectStatus(res);
    expect(code).toBe(303);
    expect(status).toBe("invalid");
    expect(mockEnqueueRetryTarget).not.toHaveBeenCalled();
  });

  it("forged token → ?status=invalid, never enqueues", async () => {
    const res = await GET(req("sp_1", "garbage.garbage"), {
      params: Promise.resolve({ id: "sp_1" }),
    });
    expect(redirectStatus(res).status).toBe("invalid");
    expect(mockEnqueueRetryTarget).not.toHaveBeenCalled();
  });

  it("expired token → ?status=invalid", async () => {
    const expired = signRetryToken({ postId: "sp_1", targetId: "pt_1" }, -1000);
    const res = await GET(req("sp_1", expired), {
      params: Promise.resolve({ id: "sp_1" }),
    });
    expect(redirectStatus(res).status).toBe("invalid");
    expect(mockEnqueueRetryTarget).not.toHaveBeenCalled();
  });

  it("URL id ≠ signed postId → ?status=invalid (tamper guard)", async () => {
    const token = signRetryToken({ postId: "sp_REAL", targetId: "pt_1" });
    const res = await GET(req("sp_OTHER", token), {
      params: Promise.resolve({ id: "sp_OTHER" }),
    });
    expect(redirectStatus(res).status).toBe("invalid");
    expect(mockEnqueueRetryTarget).not.toHaveBeenCalled();
  });
});

describe("retry-link — outcome mapping (valid token)", () => {
  function validReq() {
    const token = signRetryToken({ postId: "sp_1", targetId: "pt_1" });
    return GET(req("sp_1", token), { params: Promise.resolve({ id: "sp_1" }) });
  }

  it("FAILED target → enqueues with the token's ids and ?status=processing", async () => {
    store.target = { status: "FAILED" };
    const res = await validReq();
    expect(redirectStatus(res).status).toBe("processing");
    expect(mockEnqueueRetryTarget).toHaveBeenCalledTimes(1);
    expect(mockEnqueueRetryTarget).toHaveBeenCalledWith("sp_1", "pt_1");
  });

  it("PUBLISHING target (already in flight) → ?status=processing, no DUPLICATE enqueue", async () => {
    // A prior retry / the worker is already finishing this one — it's in flight,
    // not "already published" and must NOT be re-enqueued (would be redundant).
    store.target = { status: "PUBLISHING" };
    const res = await validReq();
    expect(redirectStatus(res).status).toBe("processing");
    expect(mockEnqueueRetryTarget).not.toHaveBeenCalled();
  });

  it("PUBLISHED target (replay after success) → ?status=already, no enqueue", async () => {
    store.target = { status: "PUBLISHED" };
    const res = await validReq();
    expect(redirectStatus(res).status).toBe("already");
    expect(mockEnqueueRetryTarget).not.toHaveBeenCalled();
  });

  it("target not found → ?status=failed, no enqueue", async () => {
    store.target = null;
    const res = await validReq();
    expect(redirectStatus(res).status).toBe("failed");
    expect(mockEnqueueRetryTarget).not.toHaveBeenCalled();
  });

  it("enqueue throws → ?status=failed (never crashes the public endpoint)", async () => {
    store.target = { status: "FAILED" };
    mockEnqueueRetryTarget.mockRejectedValueOnce(new Error("redis down"));
    expect(redirectStatus(await validReq()).status).toBe("failed");
  });
});

describe("retry-link — shutdown mode", () => {
  it("a valid link does nothing while Ripple is shut down", async () => {
    shutdownMock.isShutDown.mockResolvedValueOnce(true);
    const token = signRetryToken({ postId: "sp_1", targetId: "pt_1" });
    const res = await GET(req("sp_1", token), { params: Promise.resolve({ id: "sp_1" }) });
    expect(redirectStatus(res).status).toBe("failed");
    expect(mockEnqueueRetryTarget).not.toHaveBeenCalled();
  });
});
