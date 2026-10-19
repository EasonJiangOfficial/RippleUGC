import type { InstagramSettings } from "@/components/posts/InstagramPostSettings";
import type { TikTokSettings } from "@/components/posts/TikTokPostSettings";
import type { YouTubeSettings } from "@/components/posts/YouTubePostSettings";
import { accountMatchesRail } from "@/lib/connected-account/rails";
import { postRailCost, type PostRail } from "@/lib/credits/premium-post-cost";
import { priceCredits } from "@/lib/credits/rates";
import { scheduleLeadTime, type LeadTime } from "@/lib/scheduling/lead-time";
import { isTikTokSettingsValid, DEFAULT_TIKTOK_SETTINGS } from "@/components/posts/TikTokPostSettings";
import { isYouTubeSettingsValid } from "@/components/posts/YouTubePostSettings";
import { tikTokSoundUrlSchema } from "@/lib/swello/tiktok-sound-settings";
import type { PlatformSettingsGap } from "@/lib/planner/composer-steps";
import { postNeedsApproval, type ApprovalCampaignInput } from "@/lib/approval/gate";
import { billableBoostedTargetCount } from "@/lib/swello/free-platforms";

export interface BatchPostSettings {
  readonly rail: PostRail;
  /** Creator-owned hold for this video. Brand policy may still require approval. */
  readonly creatorRequireApproval?: boolean;
  readonly selectedAccountIds: ReadonlyArray<string>;
  readonly tiktokByAccount: Readonly<Record<string, TikTokSettings>>;
  readonly youtubeByAccount: Readonly<Record<string, YouTubeSettings>>;
  readonly instagramByAccount: Readonly<Record<string, InstagramSettings>>;
  /** Separate because boosted Instagram uses a different wire DTO. */
  readonly facebookByAccount: Readonly<Record<string, boolean | null>>;
  /** Boosted Instagram trial reel, per account. Only true is a choice. */
  readonly trialReelByAccount?: Readonly<Record<string, boolean>>;
  readonly swelloDefaultsByAccount?: Readonly<Record<string, boolean>>;
  readonly swelloSoundByAccount?: Readonly<Record<string, string>>;
}

export type BatchPostSettingsByRef = Readonly<Record<string, BatchPostSettings>>;

export interface BatchSettingsAccount {
  readonly id: string;
  readonly platform: string;
  readonly provider?: string | null;
  readonly username?: string;
  readonly boostedFacebookCrosspost?: boolean | null;
  readonly swelloTikTokDefaultsAvailable?: boolean;
  readonly swelloYouTubeDefaultsAvailable?: boolean;
  readonly swelloInstagramAvailable?: boolean;
  readonly swelloFacebookCrosspostAvailable?: boolean;
  readonly swelloTrialReelAvailable?: boolean;
}

export interface ResolvedBatchPostSettings extends BatchPostSettings {
  readonly accounts: ReadonlyArray<BatchSettingsAccount>;
}

const EMPTY_SETTINGS: BatchPostSettings = {
  rail: "NORMAL",
  creatorRequireApproval: true,
  selectedAccountIds: [],
  tiktokByAccount: {},
  youtubeByAccount: {},
  instagramByAccount: {},
  facebookByAccount: {},
};

/** The effective Facebook value, for display and price: an explicit choice, or
 * else the UGC deal where its Page is linked. null follows the deal. */
export const previewsFacebookCrosspost = (
  choice: boolean | null | undefined,
  account: Pick<BatchSettingsAccount, "boostedFacebookCrosspost" | "swelloFacebookCrosspostAvailable">,
) => typeof choice === "boolean" ? choice : account.boostedFacebookCrosspost === true && account.swelloFacebookCrosspostAvailable === true;

/** The value to store for a Facebook switch position. An OFF is ALWAYS false,
 * so a later Page relink or deal-ON cannot re-enable (and bill) it. An ON is
 * null (follow the deal) only when the deal itself is ON, else true. */
export const facebookChoice = (
  next: boolean,
  account: Pick<BatchSettingsAccount, "boostedFacebookCrosspost">,
): boolean | null => next ? (account.boostedFacebookCrosspost === true ? null : true) : false;

/** Facebook seeds null (follow the UGC deal); the server resolves it once, at
 * authorization. A stored choice exists only where the creator differs. */
export function seedBatchPostSettings(rail: PostRail, accounts: ReadonlyArray<BatchSettingsAccount>): BatchPostSettings {
  // Snapchat is never preselected: it isn't reliable yet, so it is opt-in.
  const selected = accounts.filter(account => accountMatchesRail(account, rail) && account.platform.toUpperCase() !== "SNAPCHAT");
  return { ...EMPTY_SETTINGS, rail, selectedAccountIds: selected.map(account => account.id),
    facebookByAccount: Object.fromEntries(selected.filter(account => account.platform === "INSTAGRAM").map(account => [account.id, null])),
    swelloDefaultsByAccount: Object.fromEntries(selected.filter(account => rail === "BOOSTED" && ((account.platform === "TIKTOK" && account.swelloTikTokDefaultsAvailable) || (account.platform === "YOUTUBE" && account.swelloYouTubeDefaultsAvailable))).map(account => [account.id, true])),
  };
}

export function batchPlatformGaps(settings: ResolvedBatchPostSettings): PlatformSettingsGap[] {
  return settings.accounts.flatMap<PlatformSettingsGap>(account => {
    const platform = account.platform.toUpperCase();
    const username = account.username ?? account.id;
    if (settings.rail === "BOOSTED") {
      // Snapchat has no settings: Swello posts it as Spotlight, for free.
      if (platform === "SNAPCHAT") return [];
      const available = platform === "TIKTOK" ? account.swelloTikTokDefaultsAvailable : platform === "YOUTUBE" ? account.swelloYouTubeDefaultsAvailable : account.swelloInstagramAvailable;
      if (!available) return [{ username, reason: "swello-unavailable" as const }];
      if (platform === "INSTAGRAM") {
        if (settings.trialReelByAccount?.[account.id] === true && !account.swelloTrialReelAvailable) return [{ username, reason: "swello-trial-reel" as const }];
        return settings.facebookByAccount[account.id] === true && !account.swelloFacebookCrosspostAvailable ? [{ username, reason: "swello-facebook" as const }] : [];
      }
      if (!settings.swelloDefaultsByAccount?.[account.id]) return [{ username, reason: "swello-consent" as const }];
      if (platform === "TIKTOK") {
        const sound = settings.swelloSoundByAccount?.[account.id];
        return sound && !tikTokSoundUrlSchema.safeParse(sound).success ? [{ username, reason: "swello-sound" as const }] : [];
      }
      const title = settings.youtubeByAccount[account.id]?.title?.trim();
      return title && title.length > 100 ? [{ username, reason: "youtube-title" as const }] : [];
    }
    if (platform === "TIKTOK") {
      const value = settings.tiktokByAccount[account.id] ?? DEFAULT_TIKTOK_SETTINGS;
      return isTikTokSettingsValid(value) ? [] : [{ username, reason: !value.privacyLevel ? "tiktok-privacy" as const : "tiktok-capabilities" as const }];
    }
    if (platform === "YOUTUBE") {
      const value = settings.youtubeByAccount[account.id];
      return value && isYouTubeSettingsValid(value) ? [] : [{ username, reason: !value || value.madeForKids === null ? "youtube-kids" as const : "youtube-title" as const }];
    }
    return [];
  });
}

/** Resolve only the named video's explicit choices; another row is never a default. */
export function resolveBatchPostSettings(args: {
  readonly ref: string;
  readonly settingsByRef: BatchPostSettingsByRef;
  readonly campaignAccounts: ReadonlyArray<BatchSettingsAccount>;
}): ResolvedBatchPostSettings {
  const chosen = args.settingsByRef[args.ref] ?? EMPTY_SETTINGS;
  const wanted = new Set(chosen.selectedAccountIds);
  const accounts = args.campaignAccounts.filter(
    (account) => wanted.has(account.id) && accountMatchesRail(account, chosen.rail),
  );
  return { ...chosen, accounts, selectedAccountIds: accounts.map(({ id }) => id) };
}

function selectedMap<T>(
  settings: ResolvedBatchPostSettings,
  platform: string,
  source: Readonly<Record<string, T>>,
): Record<string, T> {
  return Object.fromEntries(
    settings.accounts
      .filter((account) => account.platform.toUpperCase() === platform && account.id in source)
      .map((account) => [account.id, source[account.id]]),
  );
}

/** Serialize the exact row payload fragment consumed by POST/PATCH post doors. */
export function serializeBatchPostSettings(
  settings: ResolvedBatchPostSettings,
): Record<string, unknown> {
  const body: Record<string, unknown> = {
    premiumRail: settings.rail === "BOOSTED",
    accountIds: settings.selectedAccountIds,
  };
  const tiktok = settings.rail === "BOOSTED" ? Object.fromEntries(settings.accounts.filter(account => account.platform === "TIKTOK" && settings.swelloDefaultsByAccount?.[account.id] === true).map(account => [account.id, { mode: "SWELLO_ACCOUNT_DEFAULTS", soundUrl: settings.swelloSoundByAccount?.[account.id] || null }])) : selectedMap(settings, "TIKTOK", settings.tiktokByAccount);
  if (Object.keys(tiktok).length) body.tiktokSettings = tiktok;
  const youtube = settings.rail === "BOOSTED" ? Object.fromEntries(settings.accounts.filter(account => account.platform === "YOUTUBE" && settings.swelloDefaultsByAccount?.[account.id] === true).map(account => { const title = settings.youtubeByAccount[account.id]?.title?.trim(); return [account.id, { mode: "SWELLO_ACCOUNT_DEFAULTS", ...(title ? { title } : {}), madeForKids: false }]; })) : selectedMap(settings, "YOUTUBE", settings.youtubeByAccount);
  if (Object.keys(youtube).length) body.youtubeSettings = youtube;

  const instagram =
    settings.rail === "BOOSTED"
      ? Object.fromEntries(
          settings.accounts
            .filter(
              (account) =>
                account.platform.toUpperCase() === "INSTAGRAM" &&
                (typeof settings.facebookByAccount[account.id] === "boolean" || settings.trialReelByAccount?.[account.id] === true),
            )
            .map((account) => [
              account.id,
              // A trial reel needs an explicit Facebook choice (C1): the one
              // the creator sees, so the deal's default is frozen for it.
              settings.trialReelByAccount?.[account.id] === true
                ? { mode: "SWELLO", facebookCrosspost: previewsFacebookCrosspost(settings.facebookByAccount[account.id], account), trialReel: true }
                : { mode: "SWELLO", facebookCrosspost: settings.facebookByAccount[account.id] },
            ]),
        )
      : selectedMap(settings, "INSTAGRAM", settings.instagramByAccount);
  if (Object.keys(instagram).length) body.instagramSettings = instagram;
  return body;
}

export function batchPostCost(settings: ResolvedBatchPostSettings): {
  readonly destinations: number;
  readonly credits: number;
} {
  const facebookDestinations =
    settings.rail === "BOOSTED"
      ? settings.accounts.filter(
          (account) =>
            account.platform.toUpperCase() === "INSTAGRAM" &&
            account.swelloInstagramAvailable !== false &&
            previewsFacebookCrosspost(settings.facebookByAccount[account.id], account),
        ).length
      : 0;
  // Free Boosted platforms (Snapchat) cost nothing.
  const destinations = billableBoostedTargetCount(settings.accounts.map(account => account.platform)) + facebookDestinations;
  if (destinations === 0) return { destinations: 0, credits: 0 };
  return {
    destinations,
    credits:
      postRailCost({
        rail: settings.rail,
        unitCredits: priceCredits("PREMIUM_POST"),
        platformCount: destinations,
      }).credits ?? 0,
  };
}

export function batchPostLeadTime(
  settings: Pick<BatchPostSettings, "rail">,
  options: {
    readonly campaign?: ApprovalCampaignInput | null;
    readonly creatorRequireApproval?: boolean | null;
    readonly planning?: boolean;
  } = {},
): LeadTime {
  return scheduleLeadTime({
    boosted: settings.rail === "BOOSTED",
    needsApproval: !options.planning && postNeedsApproval(options.campaign, {
      creatorRequireApproval: options.creatorRequireApproval,
    }),
  });
}
