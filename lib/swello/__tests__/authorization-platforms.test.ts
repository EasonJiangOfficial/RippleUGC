import { expect, it, vi } from "vitest";
const fixture = vi.hoisted(() => ({
  video: { id: "video", userId: "user", storagePath: "synthetic.mp4", sizeBytes: BigInt(100), mimeType: "video/mp4" },
  validate: vi.fn(),
}));
vi.mock("@/lib/prisma", () => ({ prisma: {
  scheduledPost: { findUnique: async () => ({ userId: "user", video: fixture.video }) },
  $transaction: async (fn: (tx: unknown) => unknown) => fn({
    scheduledPost: { findUniqueOrThrow: async () => ({ publishTransport: null }) },
    campaign: { findUniqueOrThrow: async () => ({ defaultHashtags: "#campaign" }) },
  }),
} }));
vi.mock("@/lib/storage", () => ({ createSignedDownloadUrl: async () => "https://example.invalid/video.mp4" }));
vi.mock("@/lib/credits/tx", () => ({ CREDIT_TX_OPTIONS: {}, acquireCreditAccountLock: vi.fn() }));
vi.mock("@/lib/credits/refund", () => ({ refundableCredits: vi.fn() }));
vi.mock("@/lib/credits/debit", () => ({ debitCreditsInTx: vi.fn() }));
vi.mock("@/lib/credits/kill-switch", () => ({ creditSpendRefusal: vi.fn() }));
vi.mock("@/lib/scheduling/hooks", () => ({ PREMIUM_POST_CREDITS: 0.5, SCHEDULED_POST_REF_TYPE: "POST", premiumPostChargeState: vi.fn(), reconcilePremiumPostCharge: vi.fn() }));
vi.mock("../config", () => ({ swelloScheduleDispatchConfig: () => ({}) }));
vi.mock("../client", () => ({ validateSwelloScheduleInput: fixture.validate }));
vi.mock("../operation-journal", () => ({ canonicalSwelloRequest: JSON.stringify, prepareSwelloOperationInTx: vi.fn() }));
vi.mock("../schedule-snapshot", () => ({ SWELLO_SOURCE_KIND: "ripple-swello-source-v2", buildSwelloScheduleSnapshotInTx: vi.fn() }));
vi.mock("@/lib/connected-account/boosted-facebook-crosspost", () => ({ inheritBoostedFacebookCrosspostForNewTargets: async () => 0 }));
import { buildSwelloScheduleSnapshotInTx } from "../schedule-snapshot";
import { authorizeSwelloSchedule } from "../authorization";

it.each([
  ["YOUTUBE", { title: "Chosen YouTube title" }, { title: "Chosen YouTube title" }],
  ["TIKTOK", {}, {}],
  ["TIKTOK", { soundUrl: "https://www.tiktok.com/music/synthetic-1234567890" }, { sound_url: "https://www.tiktok.com/music/synthetic-1234567890" }],
  ["INSTAGRAM", { soundUrl: "https://www.tiktok.com/music/synthetic-1234567890" }, {}],
  ["INSTAGRAM", {}, {}],
  ["INSTAGRAM", { facebookCrosspost: true }, { facebook_crosspost: true }],
  ["INSTAGRAM", { facebookCrosspost: false }, { facebook_crosspost: false }],
])("validates target-specific %s payload before reaching credits", async (platform, options, expected) => {
  fixture.validate.mockReset().mockImplementation(() => { throw new Error("stop before credits"); });
  vi.mocked(buildSwelloScheduleSnapshotInTx).mockResolvedValue({
    kind: "ripple-swello-source-v2", campaignId: "campaign", scheduledAt: new Date(Date.now() + 86_400_000).toISOString(),
    description: "caption", hashtags: "#post",
    video: { id: fixture.video.id, storagePath: fixture.video.storagePath, sizeBytes: "100", mimeType: fixture.video.mimeType },
    targets: [{ targetId: "target", remoteAccountId: 287, platform, ...options }],
  } as never);
  await expect(authorizeSwelloSchedule({ userId: "user", scheduledPostId: "post", revision: 1, transport: "SWELLO" })).rejects.toMatchObject({ reason: "INVALID_INPUT" });
  expect(fixture.validate).toHaveBeenCalledOnce();
  const body = fixture.validate.mock.calls[0][0];
  expect(body).toMatchObject({ accounts: [287], caption: "caption\n\n#post", ...expected });
  if (platform !== "YOUTUBE") expect(body).not.toHaveProperty("title");
  if (!("sound_url" in expected)) expect(body).not.toHaveProperty("sound_url");
});
