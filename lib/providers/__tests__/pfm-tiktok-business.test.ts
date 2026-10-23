/**
 * The TikTok dual rail — lib/providers/pfm-tiktok-business.ts and the three
 * call sites that decide which slug goes upstream.
 *
 * THE ONE THING THESE TESTS EXIST TO PREVENT: a global flip of the outbound
 * slug from `tiktok` to `tiktok_business`. Every account connected before the
 * switch holds a PFM `sa_*` issued under `tiktok`; addressing it as
 * `tiktok_business` breaks it. So "a legacy account still publishes as
 * `tiktok`" is asserted directly, not implied.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { ConnectedAccount } from "@prisma/client";

const ORIGINAL_ENV = process.env;
const mockAxiosPost = vi.fn();

vi.mock("axios", async () => {
  const actual = await vi.importActual<typeof import("axios")>("axios");
  return {
    ...actual,
    default: {
      ...actual.default,
      post: (...args: unknown[]) => mockAxiosPost(...args),
      get: vi.fn(),
    },
    isAxiosError: actual.isAxiosError,
  };
});

vi.mock("@/lib/encrypt", () => ({
  decrypt: (v: string) => v,
  encrypt: (v: string) => v,
}));

function tiktokAccount(
  overrides: Partial<ConnectedAccount> = {},
): ConnectedAccount {
  return {
    id: "acc-tt-1",
    userId: "user-1",
    platform: "TIKTOK",
    platformUserId: "tt-user-1",
    username: "creator",
    provider: "POST_FOR_ME",
    providerAccountId: "sa_legacy",
    providerPlatformSlug: null,
    accessToken: "enc",
    ...overrides,
  } as unknown as ConnectedAccount;
}

describe("pfmPlatformSlug — the per-account rail", () => {
  it("a LEGACY TikTok account (providerPlatformSlug null) stays on `tiktok`", async () => {
    const { pfmPlatformSlug } = await import("../pfm-tiktok-business");
    expect(pfmPlatformSlug("TIKTOK", null)).toBe("tiktok");
    expect(pfmPlatformSlug("TIKTOK", undefined)).toBe("tiktok");
    // Explicitly stored as the old slug — same answer.
    expect(pfmPlatformSlug("TIKTOK", "tiktok")).toBe("tiktok");
  });

  it("a RECONNECTED account stored as tiktok_business uses tiktok_business", async () => {
    const { pfmPlatformSlug } = await import("../pfm-tiktok-business");
    expect(pfmPlatformSlug("TIKTOK", "tiktok_business")).toBe("tiktok_business");
  });

  it("an unrecognised stored slug falls back to the platform slug, never upstream garbage", async () => {
    const { pfmPlatformSlug } = await import("../pfm-tiktok-business");
    expect(pfmPlatformSlug("TIKTOK", "tiktok_enterprise")).toBe("tiktok");
    expect(pfmPlatformSlug("TIKTOK", "")).toBe("tiktok");
  });

  it("no other platform is affected by a stored slug", async () => {
    const { pfmPlatformSlug } = await import("../pfm-tiktok-business");
    expect(pfmPlatformSlug("INSTAGRAM", "tiktok_business")).toBe("instagram");
    expect(pfmPlatformSlug("YOUTUBE", "tiktok_business")).toBe("youtube");
    expect(pfmPlatformSlug("FACEBOOK", "tiktok_business")).toBe("facebook");
  });

  it("a brand new connect resolves to tiktok_business for TikTok only", async () => {
    const { pfmConnectPlatformSlug } = await import("../pfm-tiktok-business");
    expect(pfmConnectPlatformSlug("TIKTOK")).toBe("tiktok_business");
    expect(pfmConnectPlatformSlug("INSTAGRAM")).toBe("instagram");
    expect(pfmConnectPlatformSlug("YOUTUBE")).toBe("youtube");
    expect(pfmConnectPlatformSlug("FACEBOOK")).toBe("facebook");
  });
});

describe("needsTikTokBusinessReconnect — who is told to act", () => {
  it("is true ONLY for a legacy POST_FOR_ME TikTok account", async () => {
    const { needsTikTokBusinessReconnect } = await import(
      "../pfm-tiktok-business"
    );
    expect(
      needsTikTokBusinessReconnect({
        platform: "TIKTOK",
        provider: "POST_FOR_ME",
        providerPlatformSlug: null,
      }),
    ).toBe(true);
  });

  it("is false once the account is on the Business rail", async () => {
    const { needsTikTokBusinessReconnect } = await import(
      "../pfm-tiktok-business"
    );
    expect(
      needsTikTokBusinessReconnect({
        platform: "TIKTOK",
        provider: "POST_FOR_ME",
        providerPlatformSlug: "tiktok_business",
      }),
    ).toBe(false);
  });

  it("is false for a TIKTOK_DIRECT account — our own TikTok app, not PFM's cap", async () => {
    const { needsTikTokBusinessReconnect } = await import(
      "../pfm-tiktok-business"
    );
    expect(
      needsTikTokBusinessReconnect({
        platform: "TIKTOK",
        provider: "TIKTOK_DIRECT",
        providerPlatformSlug: null,
      }),
    ).toBe(false);
  });

  it("is false for every non-TikTok platform", async () => {
    const { needsTikTokBusinessReconnect } = await import(
      "../pfm-tiktok-business"
    );
    for (const platform of ["INSTAGRAM", "YOUTUBE", "FACEBOOK"]) {
      expect(
        needsTikTokBusinessReconnect({
          platform,
          provider: "POST_FOR_ME",
          providerPlatformSlug: null,
        }),
      ).toBe(false);
    }
  });
});

describe("the auth URL carries the right enum", () => {
  beforeEach(() => {
    vi.resetModules();
    mockAxiosPost.mockReset();
    process.env = {
      ...ORIGINAL_ENV,
      POST_FOR_ME_API_KEY: "pfm_test_key",
      NEXTAUTH_URL: "https://app.example.com",
    };
  });
  afterEach(() => {
    process.env = ORIGINAL_ENV;
  });

  it("a TikTok connect asks PFM for a tiktok_business auth URL", async () => {
    mockAxiosPost.mockResolvedValueOnce({
      data: { url: "https://app.postforme.dev/oauth/ttb" },
    });
    const { postForMeProvider } = await import("../post-for-me");

    await postForMeProvider.buildAuthRedirectUrl({
      userId: "user-1",
      platform: "TIKTOK",
      campaignId: null,
      returnUrl: "/accounts",
    });

    const body = mockAxiosPost.mock.calls[0][1] as Record<string, unknown>;
    expect(body.platform).toBe("tiktok_business");
  });

  it("every other platform's auth URL is unchanged", async () => {
    for (const [platform, slug] of [
      ["INSTAGRAM", "instagram"],
      ["YOUTUBE", "youtube"],
      ["FACEBOOK", "facebook"],
    ] as const) {
      mockAxiosPost.mockResolvedValueOnce({
        data: { url: "https://app.postforme.dev/oauth/x" },
      });
      const { postForMeProvider } = await import("../post-for-me");
      await postForMeProvider.buildAuthRedirectUrl({
        userId: "user-1",
        platform,
        campaignId: null,
        returnUrl: "/accounts",
      });
      const call = mockAxiosPost.mock.calls.at(-1)!;
      expect((call[1] as Record<string, unknown>).platform).toBe(slug);
    }
  });
});

describe("publish routes per account, never globally", () => {
  beforeEach(() => {
    vi.resetModules();
    mockAxiosPost.mockReset();
    process.env = {
      ...ORIGINAL_ENV,
      POST_FOR_ME_API_KEY: "pfm_test_key",
      NEXTAUTH_URL: "https://app.example.com",
    };
    // publish() polls after creating; a rejected poll ends the call after the
    // create we care about has already been made.
    mockAxiosPost.mockResolvedValue({ data: { id: "sp_1" } });
  });
  afterEach(() => {
    process.env = ORIGINAL_ENV;
  });

  const options = {
    caption: "hello",
    videoUrl: "https://cdn.example.com/v.mp4",
    tiktok: {
      privacyLevel: "PUBLIC_TO_EVERYONE" as const,
      allowComment: true,
      allowDuet: true,
      allowStitch: true,
      isBrandedContent: false,
      isBrandOrganic: false,
    },
  };

  async function createBodyFor(account: ConnectedAccount) {
    const { postForMeProvider } = await import("../post-for-me");
    await postForMeProvider.publish(account, options).catch(() => {});
    const create = mockAxiosPost.mock.calls.find(([url]) =>
      String(url).endsWith("/v1/social-posts"),
    );
    expect(create, "no /v1/social-posts create was attempted").toBeDefined();
    return create![1] as {
      platform_configurations: Record<string, Record<string, unknown>>;
    };
  }

  it("a LEGACY account keeps its tiktok configuration key", async () => {
    const body = await createBodyFor(tiktokAccount());
    expect(Object.keys(body.platform_configurations)).toEqual(["tiktok"]);
    expect(body.platform_configurations.tiktok!.privacy_status).toBe("public");
  });

  it("a RECONNECTED account uses the tiktok_business configuration key", async () => {
    const body = await createBodyFor(
      tiktokAccount({
        providerPlatformSlug: "tiktok_business",
        providerAccountId: "sa_business",
      }),
    );
    expect(Object.keys(body.platform_configurations)).toEqual([
      "tiktok_business",
    ]);
    // PFM points BOTH keys at the same TiktokConfigurationDto, so the payload
    // itself is identical — only the key moves.
    expect(body.platform_configurations.tiktok_business!.privacy_status).toBe(
      "public",
    );
    expect(body.platform_configurations.tiktok_business!.caption).toBe("hello");
  });
});

describe("the batch payload is keyed by the account's own connection", () => {
  const tiktokOptions = {
    tiktok: {
      privacyLevel: "PUBLIC_TO_EVERYONE" as const,
      allowComment: true,
      allowDuet: true,
      allowStitch: true,
      isBrandOrganic: false,
      isBrandedContent: false,
    },
  };

  it("a legacy target keys platform_configurations.tiktok", async () => {
    const { buildBatchPublishBody } = await import("../pfm-batch");
    const body = buildBatchPublishBody(
      [{ providerAccountId: "sa_legacy", platform: "tiktok", options: tiktokOptions }],
      "caption",
      "https://cdn.example.com/v.mp4",
      "ext_1",
    ) as { platform_configurations: Record<string, Record<string, unknown>> };
    expect(Object.keys(body.platform_configurations)).toEqual(["tiktok"]);
    expect(body.platform_configurations.tiktok!.privacy_status).toBe("public");
  });

  it("a Business target keys platform_configurations.tiktok_business with the SAME config", async () => {
    const { buildBatchPublishBody } = await import("../pfm-batch");
    const body = buildBatchPublishBody(
      [
        {
          providerAccountId: "sa_business",
          platform: "tiktok_business",
          options: tiktokOptions,
        },
      ],
      "caption",
      "https://cdn.example.com/v.mp4",
      "ext_1",
    ) as { platform_configurations: Record<string, Record<string, unknown>> };
    expect(Object.keys(body.platform_configurations)).toEqual(["tiktok_business"]);
    // PFM points BOTH keys at the same TiktokConfigurationDto — one config
    // builder, only the key moves. Asserted so nobody forks a second builder.
    const legacy = buildBatchPublishBody(
      [{ providerAccountId: "sa_legacy", platform: "tiktok", options: tiktokOptions }],
      "caption",
      "https://cdn.example.com/v.mp4",
      "ext_1",
    ) as { platform_configurations: Record<string, Record<string, unknown>> };
    expect(body.platform_configurations.tiktok_business).toEqual(
      legacy.platform_configurations.tiktok,
    );
  });
});
