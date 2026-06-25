import { describe, expect, it } from "vitest";
import {
  buildBatchPublishBody,
  demuxBatchResults,
  type BatchPublishTarget,
  type PfmSocialPostResult,
} from "@/lib/providers/pfm-batch";

describe("buildBatchPublishBody", () => {
  it("builds one PFM body with all social account ids and merged platform configurations", () => {
    const targets: BatchPublishTarget[] = [
      {
        providerAccountId: "sa_ig",
        platform: "INSTAGRAM",
        options: { instagram: { trialReelType: "manual" } },
      },
      {
        providerAccountId: "sa_tt",
        platform: "TIKTOK",
        options: {
          tiktok: {
            privacyLevel: "SELF_ONLY",
            allowComment: true,
            allowDuet: false,
            allowStitch: true,
            isBrandOrganic: false,
            isBrandedContent: true,
          },
        },
      },
      {
        providerAccountId: "sa_yt",
        platform: "YOUTUBE",
        options: {
          youtube: {
            title: "Launch video",
            privacyStatus: "unlisted",
            madeForKids: false,
          },
        },
      },
      {
        providerAccountId: "sa_fb",
        platform: "FACEBOOK",
      },
    ];

    expect(
      buildBatchPublishBody(
        targets,
        "caption text",
        "https://cdn.example.com/video.mp4",
        "post-batch-post_123",
      ),
    ).toEqual({
      caption: "caption text",
      social_accounts: ["sa_ig", "sa_tt", "sa_yt", "sa_fb"],
      media: [{ url: "https://cdn.example.com/video.mp4" }],
      external_id: "post-batch-post_123",
      platform_configurations: {
        instagram: {
          caption: "caption text",
          placement: "reels",
          trial_reel_type: "manual",
        },
        tiktok: {
          caption: "caption text",
          privacy_status: "private",
          allow_comment: true,
          allow_duet: false,
          allow_stitch: true,
          disclose_branded_content: true,
          disclose_your_brand: false,
        },
        youtube: {
          title: "Launch video",
          privacy_status: "unlisted",
          made_for_kids: false,
        },
        facebook: {
          caption: "caption text",
          placement: "reels",
        },
      },
    });
  });

  it("uses normal Instagram reels config when no trial reel type is set", () => {
    const body = buildBatchPublishBody(
      [{ providerAccountId: "sa_ig", platform: "instagram", options: {} }],
      "caption",
      "https://cdn.example.com/v.mp4",
      "ext_1",
    ) as { platform_configurations: Record<string, unknown> };

    expect(body.platform_configurations.instagram).toEqual({
      caption: "caption",
      placement: "reels",
      share_to_feed: true,
    });
  });

  it("maps non-private TikTok privacy levels to PFM public", () => {
    for (const privacyLevel of [
      "PUBLIC_TO_EVERYONE",
      "MUTUAL_FOLLOW_FRIENDS",
      "FOLLOWER_OF_CREATOR",
      "public",
    ] as const) {
      const body = buildBatchPublishBody(
        [
          {
            providerAccountId: `sa_${privacyLevel}`,
            platform: "TIKTOK",
            options: {
              tiktok: {
                privacyLevel,
                allowComment: true,
                allowDuet: true,
                allowStitch: true,
                isBrandOrganic: false,
                isBrandedContent: false,
              },
            },
          },
        ],
        "caption",
        "https://cdn.example.com/v.mp4",
        `ext_${privacyLevel}`,
      ) as { platform_configurations: { tiktok: { privacy_status: string } } };

      expect(body.platform_configurations.tiktok.privacy_status).toBe("public");
    }
  });

  it("throws when a batch target is missing a provider account id", () => {
    expect(() =>
      buildBatchPublishBody(
        [{ providerAccountId: "   ", platform: "INSTAGRAM" }],
        "caption",
        "https://cdn.example.com/v.mp4",
        "ext_1",
      ),
    ).toThrow(/providerAccountId/);
  });

  it("throws when TikTok or YouTube required per-platform options are missing", () => {
    expect(() =>
      buildBatchPublishBody(
        [{ providerAccountId: "sa_tt", platform: "TIKTOK" }],
        "caption",
        "https://cdn.example.com/v.mp4",
        "ext_1",
      ),
    ).toThrow(/TikTok batch publish requires options\.tiktok/);

    expect(() =>
      buildBatchPublishBody(
        [{ providerAccountId: "sa_yt", platform: "YOUTUBE" }],
        "caption",
        "https://cdn.example.com/v.mp4",
        "ext_1",
      ),
    ).toThrow(/YouTube batch publish requires options\.youtube/);
  });

  it("throws on an empty target list or unsupported platform", () => {
    expect(() =>
      buildBatchPublishBody([], "caption", "https://cdn.example.com/v.mp4", "ext_1"),
    ).toThrow(/at least one target/);

    expect(() =>
      buildBatchPublishBody(
        [{ providerAccountId: "sa_x", platform: "LINKEDIN" as never }],
        "caption",
        "https://cdn.example.com/v.mp4",
        "ext_1",
      ),
    ).toThrow(/does not support platform LINKEDIN/);
  });
});

describe("demuxBatchResults", () => {
  it("maps successful result rows by social_account_id", () => {
    const result = demuxBatchResults(
      [
        row("sa_ig", { success: true, platform_data: { id: "ig_media_1" } }),
        row("sa_tt", { success: true, platform_data: { id: "tt_video_1" } }),
      ],
      ["sa_ig", "sa_tt"],
    );

    expect(result.get("sa_ig")).toEqual({
      success: true,
      platformPostId: "ig_media_1",
    });
    expect(result.get("sa_tt")).toEqual({
      success: true,
      platformPostId: "tt_video_1",
    });
  });

  it("keeps missing result rows pending instead of marking them failed", () => {
    const result = demuxBatchResults(
      [row("sa_ig", { success: true, platform_data: { id: "ig_media_1" } })],
      ["sa_ig", "sa_tt", "sa_yt"],
    );

    expect(result.get("sa_ig")).toEqual({
      success: true,
      platformPostId: "ig_media_1",
    });
    expect(result.get("sa_tt")).toEqual({ success: null });
    expect(result.get("sa_yt")).toEqual({ success: null });
  });

  it("keeps success:true rows without a platform id pending", () => {
    const result = demuxBatchResults(
      [row("sa_ig", { success: true, platform_data: null })],
      ["sa_ig"],
    );

    expect(result.get("sa_ig")).toEqual({ success: null });
  });

  it("maps failed rows and extracts nested platform error codes", () => {
    const result = demuxBatchResults(
      [
        row("sa_tt", {
          success: false,
          error: "Failed to post to TikTok",
          details: {
            error: {
              response: {
                data: {
                  error: {
                    code: "reached_active_user_cap",
                    message: "Daily cap reached",
                  },
                },
              },
            },
          },
        }),
      ],
      ["sa_tt"],
    );

    expect(result.get("sa_tt")).toEqual({
      success: false,
      error: "Failed to post to TikTok (reached_active_user_cap)",
    });
  });

  it("uses nested detail message when no platform error code exists", () => {
    const result = demuxBatchResults(
      [
        row("sa_ig", {
          success: false,
          error: "Failed to post to Instagram",
          details: { error: { message: "Video codec is unsupported" } },
        }),
      ],
      ["sa_ig"],
    );

    expect(result.get("sa_ig")).toEqual({
      success: false,
      error: "Failed to post to Instagram (Video codec is unsupported)",
    });
  });

  it("stringifies object-shaped errors and falls back to unknown when no detail exists", () => {
    const result = demuxBatchResults(
      [
        row("sa_obj", {
          success: false,
          error: { code: "bad_request", reason: "bad media url" },
        }),
        row("sa_unknown", { success: false }),
      ],
      ["sa_obj", "sa_unknown"],
    );

    expect(result.get("sa_obj")).toEqual({
      success: false,
      error: '{"code":"bad_request","reason":"bad media url"}',
    });
    expect(result.get("sa_unknown")).toEqual({
      success: false,
      error: '"unknown"',
    });
  });

  it("treats a present error as failure even when success is true", () => {
    const result = demuxBatchResults(
      [row("sa_ig", { success: true, error: "platform rejected", platform_data: { id: "x" } })],
      ["sa_ig"],
    );

    expect(result.get("sa_ig")).toEqual({
      success: false,
      error: "platform rejected",
    });
  });

  it("ignores extra rows for accounts outside the requested batch", () => {
    const result = demuxBatchResults(
      [
        row("sa_ig", { success: true, platform_data: { id: "ig_media_1" } }),
        row("sa_extra", { success: false, error: "should not leak" }),
        { success: false, error: "missing account id" },
      ],
      ["sa_ig", "sa_tt"],
    );

    expect([...result.keys()]).toEqual(["sa_ig", "sa_tt"]);
    expect(result.get("sa_ig")).toEqual({
      success: true,
      platformPostId: "ig_media_1",
    });
    expect(result.get("sa_tt")).toEqual({ success: null });
  });

  it("lets terminal rows override pending rows for the same account and failures override success", () => {
    const result = demuxBatchResults(
      [
        row("sa_ig", { success: true, platform_data: null }),
        row("sa_ig", { success: true, platform_data: { id: "ig_media_1" } }),
        row("sa_ig", { success: false, error: "late platform failure" }),
      ],
      ["sa_ig"],
    );

    expect(result.get("sa_ig")).toEqual({
      success: false,
      error: "late platform failure",
    });
  });
});

function row(
  socialAccountId: string,
  overrides: Omit<PfmSocialPostResult, "social_account_id">,
): PfmSocialPostResult {
  return {
    id: `result_${socialAccountId}`,
    post_id: "sp_batch",
    social_account_id: socialAccountId,
    ...overrides,
  };
}
