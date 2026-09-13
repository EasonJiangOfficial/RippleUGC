/**
 * Edge-case tests for getPostForMePublishStatus — the one-shot status check
 * (lib/providers/post-for-me.ts) used by the retry-target route as the real
 * duplicate guard before re-publishing. It was never directly tested.
 *
 * It reads /v1/social-post-results filtered by post_id and maps the result
 * row → { status: "pending" | "published" | "failed" }. The mapping has
 * several adversarial branches:
 *   - no result row yet            → pending
 *   - success:false                → failed
 *   - error present (any success)  → failed (error wins over success)
 *   - success:true + platform_data.id → published
 *   - success:true but NO platform_data.id → pending (not published!)
 *   - error as object vs string    → JSON.stringify vs verbatim
 *   - wrong post_id in the row      → treated as no row (pending)
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const ORIGINAL_ENV = process.env;
const mockAxiosGet = vi.fn();

vi.mock("axios", async () => {
  const actual = await vi.importActual<typeof import("axios")>("axios");
  return {
    ...actual,
    default: {
      ...actual.default,
      get: (...args: unknown[]) => mockAxiosGet(...args),
      post: vi.fn(),
    },
    isAxiosError: actual.isAxiosError,
  };
});

// post-for-me imports prisma + sync helpers at module top; stub them so the
// import resolves in the node env without a DB.
vi.mock("@/lib/prisma", () => ({
  prisma: { platformPost: { upsert: vi.fn(), findMany: async () => [] }, connectedAccount: { findUnique: async () => ({ campaign: null }) } },
}));
vi.mock("@/lib/sync/campaign-pay-snapshot", () => ({
  loadCampaignPaySnapshot: async () => ({
    paymentPerVideoSnapshot: null,
    basePayMinViewsSnapshot: null,
    viewBonusesSnapshot: null,
    viewBonusModeSnapshot: null,
  }),
}));

/** A single results row keyed by post_id. */
function resultsFor(rows: unknown[]): { data: { data: unknown[] } } {
  return { data: { data: rows } };
}

describe("getPostForMePublishStatus", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.resetModules();
    process.env = { ...ORIGINAL_ENV };
    process.env.POST_FOR_ME_API_KEY = "pfm_test_key";
  });

  afterEach(() => {
    process.env = ORIGINAL_ENV;
  });

  it("returns pending when no result row exists yet (empty data)", async () => {
    mockAxiosGet.mockResolvedValueOnce(resultsFor([]));
    const { getPostForMePublishStatus } = await import("../post-for-me");
    expect(await getPostForMePublishStatus("sp_1")).toEqual({ status: "pending" });
  });

  it("queries /v1/social-post-results filtered by post_id (NOT social_post_id)", async () => {
    mockAxiosGet.mockResolvedValueOnce(resultsFor([]));
    const { getPostForMePublishStatus } = await import("../post-for-me");
    await getPostForMePublishStatus("sp_query");
    const [url, opts] = mockAxiosGet.mock.calls[0];
    expect(url).toBe(`${process.env.POST_FOR_ME_API_BASE ?? "https://api.postforme.dev"}/v1/social-post-results`);
    expect((opts as { params: Record<string, string> }).params).toEqual({ post_id: "sp_query" });
  });

  it("returns published with platformPostId when success:true + platform_data.id", async () => {
    mockAxiosGet.mockResolvedValueOnce(
      resultsFor([{ id: "r1", post_id: "sp_ok", success: true, platform_data: { id: "ig_media_1" } }]),
    );
    const { getPostForMePublishStatus } = await import("../post-for-me");
    expect(await getPostForMePublishStatus("sp_ok")).toEqual({
      status: "published",
      platformPostId: "ig_media_1",
    });
  });

  it("returns failed with verbatim string error when success:false", async () => {
    mockAxiosGet.mockResolvedValueOnce(
      resultsFor([{ id: "r2", post_id: "sp_fail", success: false, error: "TikTok rejected the video" }]),
    );
    const { getPostForMePublishStatus } = await import("../post-for-me");
    expect(await getPostForMePublishStatus("sp_fail")).toEqual({
      status: "failed",
      error: "TikTok rejected the video",
    });
  });

  it("treats a present error as failed even when success is true (error wins)", async () => {
    mockAxiosGet.mockResolvedValueOnce(
      resultsFor([{ id: "r3", post_id: "sp_both", success: true, error: "partial failure", platform_data: { id: "x" } }]),
    );
    const { getPostForMePublishStatus } = await import("../post-for-me");
    const status = await getPostForMePublishStatus("sp_both");
    expect(status.status).toBe("failed");
  });

  it("JSON-stringifies an object-shaped error", async () => {
    mockAxiosGet.mockResolvedValueOnce(
      resultsFor([{ id: "r4", post_id: "sp_obj", success: false, error: { code: 42, reason: "bad codec" } }]),
    );
    const { getPostForMePublishStatus } = await import("../post-for-me");
    const status = await getPostForMePublishStatus("sp_obj");
    expect(status.status).toBe("failed");
    if (status.status === "failed") {
      expect(status.error).toContain("bad codec");
      expect(status.error).toContain("42");
    }
  });

  it("returns pending when success:true but platform_data.id is missing (not yet final)", async () => {
    // This is the subtle one: a row can exist with success:true before the
    // platform post id has been recorded. Returning "published" here with an
    // undefined id would corrupt downstream. The code must stay pending.
    mockAxiosGet.mockResolvedValueOnce(
      resultsFor([{ id: "r5", post_id: "sp_nopid", success: true, platform_data: null }]),
    );
    const { getPostForMePublishStatus } = await import("../post-for-me");
    expect(await getPostForMePublishStatus("sp_nopid")).toEqual({ status: "pending" });
  });

  it("returns pending when the only row has a different post_id (no match)", async () => {
    mockAxiosGet.mockResolvedValueOnce(
      resultsFor([{ id: "r6", post_id: "sp_OTHER", success: true, platform_data: { id: "x" } }]),
    );
    const { getPostForMePublishStatus } = await import("../post-for-me");
    expect(await getPostForMePublishStatus("sp_target")).toEqual({ status: "pending" });
  });

  it("picks the matching row out of several with different post_ids", async () => {
    mockAxiosGet.mockResolvedValueOnce(
      resultsFor([
        { id: "ra", post_id: "sp_A", success: true, platform_data: { id: "AAA" } },
        { id: "rb", post_id: "sp_B", success: true, platform_data: { id: "BBB" } },
      ]),
    );
    const { getPostForMePublishStatus } = await import("../post-for-me");
    expect(await getPostForMePublishStatus("sp_B")).toEqual({
      status: "published",
      platformPostId: "BBB",
    });
  });

  it("returns failed with 'unknown' when success:false and no error detail", async () => {
    // success:false with no error string — the failed branch JSON-stringifies
    // `error ?? "unknown"`, producing the literal string \"unknown\".
    mockAxiosGet.mockResolvedValueOnce(
      resultsFor([{ id: "r7", post_id: "sp_noinfo", success: false }]),
    );
    const { getPostForMePublishStatus } = await import("../post-for-me");
    const status = await getPostForMePublishStatus("sp_noinfo");
    expect(status.status).toBe("failed");
    if (status.status === "failed") {
      expect(status.error).toContain("unknown");
    }
  });
});
