import { beforeEach, expect, it, vi } from "vitest";
import type { Prisma } from "@prisma/client";

// ⛔ BOOSTED POSTING HAS ENDED (owner 2026-10-21). The shared stamp now returns
// false for everyone, which makes these Swello internals dead code (no live
// caller can reach them with a boosted rail; their deletion is a follow-up).
// This suite keeps pinning the internals themselves, so it restores the
// historical stamp (`boosted && (requested ?? true)`) for this file only.
vi.mock("@/lib/plan/publish-routing", async (orig) => ({
  ...(await orig<typeof import("@/lib/plan/publish-routing")>()),
  stampPremiumRail: (campaignBoosted: boolean, requested?: boolean | null) => campaignBoosted && (requested ?? true),
}));
import { BOOSTED_TIKTOK_DEFAULTS_REQUIRED, DriveSwelloSettingsRefusal, driveTikTokFields, driveInstagramFields, lockDriveImportSettingsInTx, refuseBoostedNativeTikTok, validateDriveSwelloSettingsInTx } from "../drive-settings";
import { tikTokSettingsSchema } from "../tiktok-settings";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const native = { privacyLevel: "SELF_ONLY" as const, allowComment: false, allowDuet: false, allowStitch: false, disclosureEnabled: false, isBrandOrganic: false, isBrandedContent: false };
const defaults = { mode: "SWELLO_ACCOUNT_DEFAULTS" as const };
const sound = "https://www.tiktok.com/music/example-12345";
const snapshot = { id: "folder", userId: "user", campaignId: "campaign", updatedAt: new Date(100), swelloUseAccountDefaults: true, premiumRail: true, postToAccountIds: ["tt"] };
let current: Record<string, unknown>;
let account: Record<string, unknown>;
let mapping: Record<string, unknown>;
let accounts: Record<string, unknown>[];
const query = vi.fn(async () => []);
const available = vi.fn(async () => 1);
const tx = {
  $queryRaw: query,
  driveWatchFolder: { findUnique: async () => current },
  campaign: { findUnique: async () => ({ id: "campaign", userId: "user", fulfilment: "BOOSTED", archivedAt: null }) },
  connectedAccount: { findMany: async () => accounts },
  swelloAccountMapping: { findUnique: async () => mapping, count: available },
} as unknown as Prisma.TransactionClient;

beforeEach(() => {
  vi.clearAllMocks();
  current = { ...snapshot, isActive: true };
  account = { id: "tt", userId: "user", campaignId: "campaign", platform: "TIKTOK", provider: "PARTNER", disconnectedAt: null, accessToken: "", providerAccountId: "1", platformUserId: "partner:swello:1" };
  accounts = [account];
  available.mockResolvedValue(1);
  mapping = { id: "mapping", creatorMappingId: "creator-mapping", connectedAccountId: "tt", platform: "TIKTOK", remoteAccountId: 1, creatorMapping: { creatorUserId: "user", campaignId: "campaign", revokedAt: null }, connectedAccount: account };
});
const validate = (data: Record<string, unknown> = {}) => validateDriveSwelloSettingsInTx(tx, { userId: "user", campaignId: "campaign", existing: snapshot, data });
it("saves an explicit sound, clears native sound, and preserves omission", () => {
  expect(driveTikTokFields({ tiktokSettings: { ...defaults, soundUrl: sound } })).toMatchObject({ tiktokSoundUrl: sound });
  expect(driveTikTokFields({ tiktokSettings: { ...defaults, soundUrl: null } })).toMatchObject({ tiktokSoundUrl: null });
  expect(driveTikTokFields({ tiktokAllowComment: false })).toMatchObject({ tiktokSoundUrl: null });
  expect(driveTikTokFields({ tiktokSettings: defaults })).not.toHaveProperty("tiktokSoundUrl");
});
it("refuses sound scope changes without a fresh explicit sound choice", async () => {
  current.tiktokSoundUrl = sound;
  current.folderId = "old-folder";
  await expect(validate({ folderId: "new-folder" })).rejects.toThrow("sound");
  await expect(validate({ folderId: "new-folder", tiktokSoundUrl: null })).resolves.toBeUndefined();
});
it("rejects a sound changed after the import snapshot", async () => {
  current.tiktokSoundUrl = sound;
  await expect(lockDriveImportSettingsInTx(tx, snapshot)).rejects.toThrow("changed");
});
it("preserves same-scope sound and refuses malformed or non-TikTok intent", async () => {
  current.tiktokSoundUrl = sound;
  await expect(validate({})).resolves.toBeUndefined();
  await expect(validate({ postToAccountIds: ["other"] })).rejects.toThrow("sound");
  await expect(validate({ tiktokSoundUrl: "https://evil.example/music/123" })).rejects.toThrow("sound");
  await expect(validate({ swelloUseAccountDefaults: false })).rejects.toThrow("sound");
  await expect(validate({ swelloUseAccountDefaults: false, tiktokSoundUrl: null })).resolves.toBeUndefined();
});
it("preserves omitted Instagram intent and distinguishes false from native revocation", () => {
  expect(driveInstagramFields({})).toEqual({});
  expect(driveInstagramFields({ instagramSettings: { mode: "SWELLO", facebookCrosspost: false } })).toEqual({ igFacebookCrosspost: false, swelloTrialReel: null });
  expect(driveInstagramFields({ instagramSettings: { mode: "SWELLO", facebookCrosspost: true } })).toEqual({ igFacebookCrosspost: true, swelloTrialReel: null });
  expect(driveInstagramFields({ igTrialReelType: null })).toEqual({ igFacebookCrosspost: null, swelloTrialReel: null });
  expect(driveInstagramFields({ premiumRail: true, igTrialReelType: "manual" })).toEqual({ igFacebookCrosspost: null, igTrialReelType: null, swelloTrialReel: null });
  expect(driveInstagramFields({ instagramSettings: { trialReel: false, trialReelType: "manual" } })).toEqual({ igFacebookCrosspost: null, igTrialReelType: null, swelloTrialReel: null });
  expect(() => driveInstagramFields({ instagramSettings: { mode: "SWELLO", facebookCrosspost: false }, igTrialReelType: "manual" })).toThrow();
});

it("a Boosted save that clears Swello Instagram consent clears the saved trial reel too (D4)", () => {
  // The body the folder UI sends when the trial is off and the Instagram choice was reset.
  expect(driveInstagramFields({ premiumRail: true, igTrialReelType: null })).toEqual({ igFacebookCrosspost: null, igTrialReelType: null, swelloTrialReel: null });
  expect(driveInstagramFields({ igTrialReelType: null })).toHaveProperty("swelloTrialReel", null);
  expect(driveInstagramFields({ instagramSettings: { mode: "SWELLO", facebookCrosspost: true, trialReel: true } })).toEqual({ igFacebookCrosspost: true, swelloTrialReel: true });
  // A save with no Instagram choice at all leaves it alone.
  expect(driveInstagramFields({})).toEqual({});
});

it("only an explicit mode grants consent; native settings revoke it", () => {
  expect(driveTikTokFields({})).toEqual({});
  expect(driveTikTokFields({ tiktokSettings: defaults })).toEqual({ swelloUseAccountDefaults: true });
  expect(driveTikTokFields({ tiktokSettings: native })).toMatchObject({ swelloUseAccountDefaults: false, tiktokPrivacyLevel: "SELF_ONLY", tiktokAllowComment: false });
  expect(driveTikTokFields({ tiktokAllowComment: false })).toEqual({ swelloUseAccountDefaults: false, tiktokSoundUrl: null });
  expect(() => driveTikTokFields({ tiktokSettings: defaults, tiktokPrivacyLevel: "SELF_ONLY" })).toThrow();
  expect(tikTokSettingsSchema.safeParse({ ...defaults, allowComment: false }).success).toBe(false);
});
it("validates current owned TikTok mapping and takes locks without sending or charging", async () => { await expect(validate()).resolves.toBeUndefined(); expect(query).toHaveBeenCalled(); });
it.each(["native", "foreign", "disconnected", "platform", "identity", "revoked"])("refuses %s mapping", async reason => {
  if (reason === "native") account.provider = "POST_FOR_ME";
  if (reason === "foreign") account.userId = "other";
  if (reason === "disconnected") account.disconnectedAt = new Date();
  if (reason === "platform") mapping.platform = "INSTAGRAM";
  if (reason === "identity") account.providerAccountId = "2";
  if (reason === "revoked") (mapping.creatorMapping as Record<string, unknown>).revokedAt = new Date();
  await expect(validate()).rejects.toThrow();
});
it("rejects stale folder reads before persisting new consent", async () => { current.updatedAt = new Date(101); await expect(validate()).rejects.toThrow("changed"); });
it("rejects a normal rail or commercial disclosures", async () => {
  await expect(validate({ premiumRail: false })).rejects.toThrow();
  await expect(validate({ tiktokIsBrandOrganic: true })).rejects.toThrow("disclosures");
});
it("refuses mixed native and Swello TikTok accounts under one folder mode", async () => {
  accounts.push({ ...account, id: "native", provider: "POST_FOR_ME" });
  await expect(validate({ postToAccountIds: ["tt", "native"] })).rejects.toThrow("can't mix");
});
it("capability loss permits pausing but never a new consent grant bundled with pause", async () => {
  available.mockResolvedValue(0);
  await expect(validate({ isActive: false })).resolves.toBeUndefined();
  await expect(validate({ swelloUseAccountDefaults: true, isActive: false })).rejects.toThrow();
});
it("imports preserve saved intent when the mapping is revoked; authorization remains responsible for delivery", async () => {
  (mapping.creatorMapping as Record<string, unknown>).revokedAt = new Date();
  await expect(lockDriveImportSettingsInTx(tx, snapshot)).resolves.toEqual([account]);
});
it("imports reject changed folder intent under lock", async () => {
  current.swelloUseAccountDefaults = false;
  await expect(lockDriveImportSettingsInTx(tx, snapshot)).rejects.toThrow("changed");
});
it.each([false, true])("validates owned Instagram consent %s and requires linked Facebook only for true", async facebookCrosspost => {
  account.platform = "INSTAGRAM";
  mapping.platform = "INSTAGRAM";
  mapping.facebookLinked = false;
  const data = { swelloUseAccountDefaults: false, igFacebookCrosspost: facebookCrosspost };
  if (facebookCrosspost) await expect(validate(data)).rejects.toThrow();
  else await expect(validate(data)).resolves.toBeUndefined();
  mapping.facebookLinked = true;
  await expect(validate(data)).resolves.toBeUndefined();
});
it("rejects changed Instagram false consent under the import lock", async () => {
  current.igFacebookCrosspost = null;
  await expect(lockDriveImportSettingsInTx(tx, { ...snapshot, igFacebookCrosspost: false })).rejects.toThrow("changed");
});
it("refuses mixed native and Swello Instagram accounts for explicit false", async () => {
  account.platform = "INSTAGRAM";
  mapping.platform = "INSTAGRAM";
  accounts.push({ ...account, id: "native", provider: "POST_FOR_ME" });
  await expect(validate({ swelloUseAccountDefaults: false, igFacebookCrosspost: false, postToAccountIds: ["tt", "native"] })).rejects.toThrow("can't mix");
});
it("preserves Instagram false on import after capability loss", async () => {
  Object.assign(current, { swelloUseAccountDefaults: false, igFacebookCrosspost: false });
  account.platform = "INSTAGRAM";
  mapping.platform = "INSTAGRAM";
  mapping.facebookLinked = false;
  (mapping.creatorMapping as Record<string, unknown>).revokedAt = new Date();
  available.mockResolvedValue(0);
  await expect(lockDriveImportSettingsInTx(tx, { ...snapshot, swelloUseAccountDefaults: false, igFacebookCrosspost: false })).resolves.toEqual([account]);
});

// Owner, 2026-10-17: a Boosted folder saved with native TikTok choices imports
// posts Boosted posting can never send (schedule-snapshot.ts). Refuse the save.
type DoorCase = [label: string, data: Record<string, unknown>, existing: { premiumRail: boolean | null; swelloUseAccountDefaults: boolean | null; postToAccountIds: string[] } | null, platform: string, campaignBoosted: boolean];
const deadFolder = { premiumRail: null, swelloUseAccountDefaults: false, postToAccountIds: ["tt"] };
it.each<DoorCase>([
  ["a native TikTok save on a folder that follows the Boosted deal", { tiktokPrivacyLevel: "PUBLIC_TO_EVERYONE", swelloUseAccountDefaults: false }, deadFolder, "TIKTOK", true],
  ["re-pointing a no-consent folder at a TikTok account", { postToAccountIds: ["tt"] }, { ...deadFolder, swelloUseAccountDefaults: null }, "TIKTOK", true],
  ["switching a native folder onto the Boosted rail", { premiumRail: true }, { ...deadFolder, premiumRail: false }, "TIKTOK", true],
  ["a new Boosted folder with a native privacy level and no TikTok account", { postToAccountIds: ["ig"], tiktokPrivacyLevel: "SELF_ONLY", swelloUseAccountDefaults: false }, null, "INSTAGRAM", true],
])("refuses %s", async (_label, data, existing, platform, campaignBoosted) => {
  accounts = [{ platform }];
  await expect(refuseBoostedNativeTikTok(tx, { campaignBoosted, existing, data })).rejects.toThrow(BOOSTED_TIKTOK_DEFAULTS_REQUIRED);
});
it.each<DoorCase>([
  ["consent", { swelloUseAccountDefaults: true }, deadFolder, "TIKTOK", true],
  ["the normal rail", { tiktokPrivacyLevel: "SELF_ONLY", swelloUseAccountDefaults: false }, { ...deadFolder, premiumRail: false }, "TIKTOK", true],
  ["a normal deal (the folder never posts Boosted)", { tiktokPrivacyLevel: "SELF_ONLY", swelloUseAccountDefaults: false }, { ...deadFolder, premiumRail: true }, "TIKTOK", false],
  ["a pause (no TikTok choice is made; the saved choice is never flipped)", { isActive: false }, deadFolder, "TIKTOK", true],
  ["a caption edit", { captionMode: "FILENAME" }, deadFolder, "TIKTOK", true],
  ["a Boosted folder without TikTok", { postToAccountIds: ["ig"] }, { ...deadFolder, swelloUseAccountDefaults: null }, "INSTAGRAM", true],
])("allows %s", async (_label, data, existing, platform, campaignBoosted) => {
  accounts = [{ platform }];
  await expect(refuseBoostedNativeTikTok(tx, { campaignBoosted, existing, data })).resolves.toBeUndefined();
});

// Creator-facing copy never names the posting partner (route 409s return error.message verbatim).
it("no creator-facing Drive refusal names the posting partner", () => {
  const source = readFileSync(join(__dirname, "../drive-settings.ts"), "utf8");
  const messages = [...source.matchAll(/DriveSwelloSettingsRefusal\("((?:[^"\\]|\\.)*)"\)/g)].map(match => match[1]);
  expect(messages.length).toBeGreaterThanOrEqual(9);
  for (const message of [...messages, new DriveSwelloSettingsRefusal().message, BOOSTED_TIKTOK_DEFAULTS_REQUIRED]) expect(message).not.toMatch(/swello/i);
});
it("saves a Drive trial reel only for a trial-reel-eligible Instagram account", async () => {
  account.platform = "INSTAGRAM";
  mapping.platform = "INSTAGRAM";
  mapping.trialReelEligible = false;
  const data = { swelloUseAccountDefaults: false, igFacebookCrosspost: false, swelloTrialReel: true };
  await expect(validate(data)).rejects.toThrow(DriveSwelloSettingsRefusal);
  mapping.trialReelEligible = true;
  await expect(validate(data)).resolves.toBeUndefined();
});
it("rejects a trial reel changed after the import snapshot", async () => {
  current.swelloTrialReel = true;
  await expect(lockDriveImportSettingsInTx(tx, snapshot)).rejects.toThrow("changed");
  await expect(lockDriveImportSettingsInTx(tx, { ...snapshot, swelloTrialReel: true })).resolves.toEqual([account]);
});
