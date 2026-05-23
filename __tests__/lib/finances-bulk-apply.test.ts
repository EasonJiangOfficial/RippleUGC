/**
 * Tests for `applyBulkAction` — the client orchestrator that fan-outs each
 * selected earning to /api/finances/post-payment. We assert:
 *
 *  - One PATCH per selected id (Promise.all behavior)
 *  - The request body matches `buildBulkActionBody` for each action
 *  - Individual failures don't sink the batch — they're reported in `failed`
 *  - HTTP error JSON.error is surfaced; falls back to "HTTP N" otherwise
 *  - Network throws are caught and reported with the error message
 */
import { describe, it, expect, vi } from "vitest";
import { applyBulkAction, type FetchLike } from "@/lib/finances/bulk-apply";

function okJson(body: unknown = { success: true }) {
  return {
    ok: true,
    status: 200,
    json: () => Promise.resolve(body),
  };
}
function errJson(status: number, body: unknown) {
  return {
    ok: false,
    status,
    json: () => Promise.resolve(body),
  };
}

describe("applyBulkAction — happy path", () => {
  it("PATCHes /api/finances/post-payment once per selected id", async () => {
    const fetchImpl = vi.fn(async () => okJson()) as unknown as FetchLike;
    const res = await applyBulkAction({
      earningIds: ["a", "b", "c"],
      action: "default",
      fetchImpl,
    });

    expect((fetchImpl as unknown as ReturnType<typeof vi.fn>).mock.calls)
      .toHaveLength(3);
    expect(res.total).toBe(3);
    expect(res.succeeded.sort()).toEqual(["a", "b", "c"]);
    expect(res.failed).toEqual([]);
  });

  it("sends 'default' action body shape (un-ignore + clear override)", async () => {
    const fetchImpl = vi.fn(async () => okJson()) as unknown as FetchLike;
    await applyBulkAction({
      earningIds: ["row-1"],
      action: "default",
      fetchImpl,
    });
    const call = (fetchImpl as unknown as ReturnType<typeof vi.fn>).mock
      .calls[0];
    expect(call[0]).toBe("/api/finances/post-payment");
    const init = call[1] as { method: string; body: string };
    expect(init.method).toBe("PATCH");
    expect(JSON.parse(init.body)).toEqual({
      earningId: "row-1",
      ignorePayment: false,
      paymentOverride: null,
    });
  });

  it("sends 'ignore' body shape", async () => {
    const fetchImpl = vi.fn(async () => okJson()) as unknown as FetchLike;
    await applyBulkAction({
      earningIds: ["row-2"],
      action: "ignore",
      fetchImpl,
    });
    const init = (fetchImpl as unknown as ReturnType<typeof vi.fn>).mock
      .calls[0][1] as { body: string };
    expect(JSON.parse(init.body)).toEqual({
      earningId: "row-2",
      ignorePayment: true,
    });
  });
});

describe("applyBulkAction — partial failures don't sink the batch", () => {
  it("collects successes and failures separately", async () => {
    const fetchImpl = vi.fn(async (_url, init) => {
      const body = JSON.parse((init as { body: string }).body);
      if (body.earningId === "fail-me") {
        return errJson(404, { error: "Not found" });
      }
      return okJson();
    }) as unknown as FetchLike;

    const res = await applyBulkAction({
      earningIds: ["ok-1", "fail-me", "ok-2"],
      action: "default",
      fetchImpl,
    });

    expect(res.total).toBe(3);
    expect(res.succeeded.sort()).toEqual(["ok-1", "ok-2"]);
    expect(res.failed).toEqual([
      { earningId: "fail-me", error: "Not found" },
    ]);
  });

  it("falls back to 'HTTP N' when the error body is not parseable", async () => {
    const fetchImpl = vi.fn(async () => ({
      ok: false,
      status: 500,
      json: () => Promise.reject(new Error("bad json")),
    })) as unknown as FetchLike;

    const res = await applyBulkAction({
      earningIds: ["x"],
      action: "ignore",
      fetchImpl,
    });
    expect(res.failed).toEqual([{ earningId: "x", error: "HTTP 500" }]);
  });

  it("catches network-level throws", async () => {
    const fetchImpl = vi.fn(async () => {
      throw new Error("offline");
    }) as unknown as FetchLike;

    const res = await applyBulkAction({
      earningIds: ["x"],
      action: "default",
      fetchImpl,
    });
    expect(res.failed).toEqual([{ earningId: "x", error: "offline" }]);
  });
});

describe("applyBulkAction — empty selection", () => {
  it("returns an empty result without calling fetch", async () => {
    const fetchImpl = vi.fn() as unknown as FetchLike;
    const res = await applyBulkAction({
      earningIds: [],
      action: "default",
      fetchImpl,
    });
    expect(
      (fetchImpl as unknown as ReturnType<typeof vi.fn>).mock.calls,
    ).toHaveLength(0);
    expect(res).toEqual({ total: 0, succeeded: [], failed: [] });
  });
});
