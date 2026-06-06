/**
 * Edge-case tests for publishToTikTok — the TikTok Content Posting API v2
 * direct-publish flow (lib/posting/tiktok.ts). This module had NO dedicated
 * test (direct-providers.test.ts only mocks it), so the rich publish logic
 * here was entirely uncovered:
 *
 *   1. POST /v2/post/publish/video/init/ → publish_id
 *   2. Poll /v2/post/publish/status/fetch/ until PUBLISH_COMPLETE or FAILED
 *
 * Focus areas (adversarial):
 *   - CSG compliance guard: branded content + SELF_ONLY is rejected.
 *   - disable_* flag derivation: SELF_ONLY forces comment/duet/stitch off
 *     regardless of the stale allow* values (defense-in-depth).
 *   - allow* → disable_* inversion.
 *   - Title truncation at 2200 chars.
 *   - Missing publish_id → throws.
 *   - Poll FAILED → throws with fail_reason.
 *   - Poll timeout (72 attempts × 5s = 6 minutes).
 *   - publicaly_available_post_id (sic — TikTok's real field typo) fallback
 *     to publish_id when absent / empty array.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const mockAxiosPost = vi.fn();

vi.mock("axios", async () => {
  const actual = await vi.importActual<typeof import("axios")>("axios");
  return {
    ...actual,
    default: {
      ...actual.default,
      post: (...args: unknown[]) => mockAxiosPost(...args),
    },
  };
});

import { publishToTikTok } from "../tiktok";
import type { TikTokPublishOptions } from "../tiktok";

const TIKTOK_INIT = "https://open.tiktokapis.com/v2/post/publish/video/init/";
const TIKTOK_STATUS = "https://open.tiktokapis.com/v2/post/publish/status/fetch/";

function opts(overrides: Partial<TikTokPublishOptions> = {}): TikTokPublishOptions {
  return {
    privacyLevel: "PUBLIC_TO_EVERYONE",
    allowComment: true,
    allowDuet: true,
    allowStitch: true,
    isBrandOrganic: false,
    isBrandedContent: false,
    ...overrides,
  };
}

/** Resolve init with a publish_id, then a single status poll that completes. */
function setupHappyPath(args: {
  publishId?: string;
  publicPostId?: string | string[] | undefined;
} = {}): void {
  const publishId = args.publishId ?? "pub_123";
  mockAxiosPost.mockImplementation((url: string) => {
    if (url === TIKTOK_INIT) {
      return Promise.resolve({ data: { data: { publish_id: publishId } } });
    }
    if (url === TIKTOK_STATUS) {
      const data: Record<string, unknown> = { status: "PUBLISH_COMPLETE" };
      if (args.publicPostId !== undefined) {
        data.publicaly_available_post_id = Array.isArray(args.publicPostId)
          ? args.publicPostId
          : [args.publicPostId];
      }
      return Promise.resolve({ data: { data } });
    }
    return Promise.resolve({ data: {} });
  });
}

describe("publishToTikTok — CSG compliance guard", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("rejects branded content with SELF_ONLY privacy BEFORE any network call", async () => {
    await expect(
      publishToTikTok("tok", "https://x/v.mp4", "caption", opts({
        privacyLevel: "SELF_ONLY",
        isBrandedContent: true,
      })),
    ).rejects.toThrow(/branded content with private/i);
    // Guard must fail fast — no init POST should have fired.
    expect(mockAxiosPost).not.toHaveBeenCalled();
  });

  it("allows branded content when privacy is public", async () => {
    setupHappyPath({ publicPostId: "v_ok" });
    vi.useFakeTimers();
    const p = publishToTikTok("tok", "https://x/v.mp4", "c", opts({
      privacyLevel: "PUBLIC_TO_EVERYONE",
      isBrandedContent: true,
    }));
    await vi.advanceTimersByTimeAsync(5_000);
    const r = await p;
    vi.useRealTimers();
    expect(r.platformPostId).toBe("v_ok");
  });

  it("allows brand-organic content with SELF_ONLY (only BRANDED is gated)", async () => {
    setupHappyPath({ publicPostId: "v_org" });
    vi.useFakeTimers();
    const p = publishToTikTok("tok", "https://x/v.mp4", "c", opts({
      privacyLevel: "SELF_ONLY",
      isBrandOrganic: true,
      isBrandedContent: false,
    }));
    await vi.advanceTimersByTimeAsync(5_000);
    const r = await p;
    vi.useRealTimers();
    expect(r.platformPostId).toBe("v_org");
  });
});

describe("publishToTikTok — disable_* flag derivation", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  function initBody(): {
    post_info: {
      disable_comment: boolean;
      disable_duet: boolean;
      disable_stitch: boolean;
      privacy_level: string;
      brand_content_toggle: boolean;
      brand_organic_toggle: boolean;
      title: string;
    };
    source_info: { source: string; video_url: string };
  } {
    const call = mockAxiosPost.mock.calls.find((c) => c[0] === TIKTOK_INIT);
    return call?.[1] as ReturnType<typeof initBody>;
  }

  async function runPublish(o: TikTokPublishOptions, title = "c"): Promise<void> {
    setupHappyPath({ publicPostId: "v" });
    vi.useFakeTimers();
    const p = publishToTikTok("tok", "https://x/v.mp4", title, o);
    await vi.advanceTimersByTimeAsync(5_000);
    await p;
  }

  it("inverts allow* → disable_* (allow=true means disable=false)", async () => {
    await runPublish(opts({
      privacyLevel: "PUBLIC_TO_EVERYONE",
      allowComment: true,
      allowDuet: false,
      allowStitch: true,
    }));
    const b = initBody().post_info;
    expect(b.disable_comment).toBe(false);
    expect(b.disable_duet).toBe(true);
    expect(b.disable_stitch).toBe(false);
  });

  it("SELF_ONLY forces ALL disable_* flags true even when allow* are all true (stale-row defense)", async () => {
    // A PostTarget row from before the SELF_ONLY lock could have allow*=true.
    // The wire payload must still disable everything because no one but the
    // creator can see a SELF_ONLY video.
    await runPublish(opts({
      privacyLevel: "SELF_ONLY",
      allowComment: true,
      allowDuet: true,
      allowStitch: true,
    }));
    const b = initBody().post_info;
    expect(b.disable_comment).toBe(true);
    expect(b.disable_duet).toBe(true);
    expect(b.disable_stitch).toBe(true);
    expect(b.privacy_level).toBe("SELF_ONLY");
  });

  it("forwards brand toggles + privacy level verbatim", async () => {
    await runPublish(opts({
      privacyLevel: "FOLLOWER_OF_CREATOR",
      isBrandOrganic: true,
      isBrandedContent: false,
    }));
    const b = initBody().post_info;
    expect(b.brand_organic_toggle).toBe(true);
    expect(b.brand_content_toggle).toBe(false);
    expect(b.privacy_level).toBe("FOLLOWER_OF_CREATOR");
  });

  it("uses PULL_FROM_URL source with the supplied video URL", async () => {
    await runPublish(opts(), "c");
    const src = initBody().source_info;
    expect(src.source).toBe("PULL_FROM_URL");
    expect(src.video_url).toBe("https://x/v.mp4");
  });

  it("truncates title to 2200 chars", async () => {
    const longTitle = "z".repeat(5000);
    await runPublish(opts(), longTitle);
    expect(initBody().post_info.title.length).toBe(2200);
  });

  it("passes Bearer auth on the init call", async () => {
    setupHappyPath({ publicPostId: "v" });
    vi.useFakeTimers();
    const p = publishToTikTok("secret-tok", "https://x/v.mp4", "c", opts());
    await vi.advanceTimersByTimeAsync(5_000);
    await p;
    const initCall = mockAxiosPost.mock.calls.find((c) => c[0] === TIKTOK_INIT);
    const cfg = initCall?.[2] as { headers: Record<string, string> };
    expect(cfg.headers.Authorization).toBe("Bearer secret-tok");
  });
});

describe("publishToTikTok — init failure paths", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("throws when init returns no publish_id", async () => {
    mockAxiosPost.mockResolvedValueOnce({ data: { data: {} } });
    await expect(
      publishToTikTok("tok", "https://x/v.mp4", "c", opts()),
    ).rejects.toThrow(/init failed/i);
  });

  it("throws when init returns an error envelope (no data.data)", async () => {
    mockAxiosPost.mockResolvedValueOnce({
      data: { error: { code: "spam_risk_too_many_pending_share", message: "too many" } },
    });
    await expect(
      publishToTikTok("tok", "https://x/v.mp4", "c", opts()),
    ).rejects.toThrow(/init failed/i);
  });
});

describe("publishToTikTok — poll status transitions", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("returns the first publicaly_available_post_id on PUBLISH_COMPLETE", async () => {
    setupHappyPath({ publishId: "pub_a", publicPostId: ["7300000000000000001", "extra"] });
    vi.useFakeTimers();
    const p = publishToTikTok("tok", "https://x/v.mp4", "c", opts());
    await vi.advanceTimersByTimeAsync(5_000);
    const r = await p;
    expect(r.platformPostId).toBe("7300000000000000001");
  });

  it("falls back to publish_id when publicaly_available_post_id is absent", async () => {
    // TikTok sometimes completes a SELF_ONLY/private post with no public id —
    // the code falls back to the publish_id so we never return undefined.
    setupHappyPath({ publishId: "pub_no_public", publicPostId: undefined });
    vi.useFakeTimers();
    const p = publishToTikTok("tok", "https://x/v.mp4", "c", opts({ privacyLevel: "SELF_ONLY" }));
    await vi.advanceTimersByTimeAsync(5_000);
    const r = await p;
    expect(r.platformPostId).toBe("pub_no_public");
  });

  it("falls back to publish_id when publicaly_available_post_id is an empty array", async () => {
    setupHappyPath({ publishId: "pub_empty_arr", publicPostId: [] });
    vi.useFakeTimers();
    const p = publishToTikTok("tok", "https://x/v.mp4", "c", opts());
    await vi.advanceTimersByTimeAsync(5_000);
    const r = await p;
    expect(r.platformPostId).toBe("pub_empty_arr");
  });

  it("keeps polling through PROCESSING_DOWNLOAD before completing", async () => {
    let poll = 0;
    mockAxiosPost.mockImplementation((url: string) => {
      if (url === TIKTOK_INIT) {
        return Promise.resolve({ data: { data: { publish_id: "pub_slow" } } });
      }
      // status fetch
      poll++;
      if (poll < 3) {
        return Promise.resolve({ data: { data: { status: "PROCESSING_DOWNLOAD" } } });
      }
      return Promise.resolve({
        data: { data: { status: "PUBLISH_COMPLETE", publicaly_available_post_id: ["v_final"] } },
      });
    });
    vi.useFakeTimers();
    const p = publishToTikTok("tok", "https://x/v.mp4", "c", opts());
    await vi.advanceTimersByTimeAsync(5_000);
    await vi.advanceTimersByTimeAsync(5_000);
    await vi.advanceTimersByTimeAsync(5_000);
    const r = await p;
    expect(r.platformPostId).toBe("v_final");
    expect(poll).toBe(3);
  });

  it("throws with fail_reason when status is FAILED", async () => {
    mockAxiosPost.mockImplementation((url: string) => {
      if (url === TIKTOK_INIT) {
        return Promise.resolve({ data: { data: { publish_id: "pub_fail" } } });
      }
      return Promise.resolve({
        data: { data: { status: "FAILED", fail_reason: "video_format_check_failed" } },
      });
    });
    vi.useFakeTimers();
    const p = publishToTikTok("tok", "https://x/v.mp4", "c", opts());
    const rejection = expect(p).rejects.toThrow(/video_format_check_failed/);
    await vi.advanceTimersByTimeAsync(5_000);
    await rejection;
  });

  it("throws 'unknown' fail reason when FAILED has no fail_reason", async () => {
    mockAxiosPost.mockImplementation((url: string) => {
      if (url === TIKTOK_INIT) {
        return Promise.resolve({ data: { data: { publish_id: "pub_fail2" } } });
      }
      return Promise.resolve({ data: { data: { status: "FAILED" } } });
    });
    vi.useFakeTimers();
    const p = publishToTikTok("tok", "https://x/v.mp4", "c", opts());
    const rejection = expect(p).rejects.toThrow(/failed: unknown/);
    await vi.advanceTimersByTimeAsync(5_000);
    await rejection;
  });

  it("times out after 72 polls (6 minutes) of non-terminal status", async () => {
    mockAxiosPost.mockImplementation((url: string) => {
      if (url === TIKTOK_INIT) {
        return Promise.resolve({ data: { data: { publish_id: "pub_timeout" } } });
      }
      return Promise.resolve({ data: { data: { status: "PROCESSING_UPLOAD" } } });
    });
    vi.useFakeTimers();
    const p = publishToTikTok("tok", "https://x/v.mp4", "c", opts());
    const rejection = expect(p).rejects.toThrow(/did not complete within timeout/);
    // 72 attempts × 5s = 360s. Add a margin.
    await vi.advanceTimersByTimeAsync(365_000);
    await rejection;
  });
});
