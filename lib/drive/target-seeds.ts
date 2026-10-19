/**
 * PostTarget seed builder for Drive auto-import.
 *
 * Shared by the drive-watch poller (worker/index.ts) and the target-less-shell
 * recovery cron so the two paths cannot drift on which platform defaults are
 * required / stamped onto each target.
 */
export type DriveTargetSeed = {
  tiktokSoundUrl?: string;
  igFacebookCrosspost?: boolean;
  swelloTrialReel?: true;
  swelloUseAccountDefaults?: boolean;
  connectedAccountId: string;
  status: "PENDING_APPROVAL" | "SCHEDULED";
  tiktokPrivacyLevel?: string;
  tiktokAllowComment?: boolean;
  tiktokAllowDuet?: boolean;
  tiktokAllowStitch?: boolean;
  tiktokIsBrandOrganic?: boolean;
  tiktokIsBrandedContent?: boolean;
  youtubeTitle?: string;
  youtubePrivacy?: string;
  youtubeCategoryId?: string;
  youtubeMadeForKids?: boolean;
  igTrialReelType?: string;
};

/** Folder fields the seed builder reads (subset of DriveWatchFolder). */
export type DriveFolderPlatformDefaults = {
  tiktokSoundUrl?: string | null;
  igFacebookCrosspost?: boolean | null;
  swelloTrialReel?: boolean | null;
  swelloUseAccountDefaults?: boolean | null;
  youtubePrivacy: string | null;
  youtubeCategoryId: string | null;
  youtubeMadeForKids: boolean | null | undefined;
  tiktokPrivacyLevel: string | null;
  tiktokAllowComment: boolean;
  tiktokAllowDuet: boolean;
  tiktokAllowStitch: boolean;
  tiktokIsBrandOrganic: boolean;
  tiktokIsBrandedContent: boolean;
  igTrialReelType: string | null;
  premiumRail?: boolean | null;
};

/**
 * Build PostTarget seeds with the per-platform settings stored on the watch
 * folder. The publish worker guards throw for YouTube targets with null
 * youtubePrivacy/youtubeMadeForKids, and for TikTok targets with null
 * tiktokPrivacyLevel — skip accounts whose platform requires settings that
 * haven't been configured yet (clear warning beats a post that fails to
 * publish).
 */
export function buildDriveTargetSeeds(
  folder: DriveFolderPlatformDefaults,
  accounts: Array<{ id: string; platform: string; username: string }>,
  status: "PENDING_APPROVAL" | "SCHEDULED",
  youtubeTitle: string,
  label: string,
): DriveTargetSeed[] {
  if (folder.premiumRail && accounts.some(account => account.platform === "FACEBOOK")) {
    throw new Error("Boosted Facebook posting uses the Instagram cross-post setting. Replace the separate Facebook account in this Drive folder with its Instagram account before importing.");
  }
  if (!folder.premiumRail && accounts.some(account => account.platform === "SNAPCHAT")) {
    throw new Error("Snapchat posts only through Boosted posting. Remove the Snapchat account from this Drive folder, or switch the folder to Boosted posting.");
  }
  const seeds: DriveTargetSeed[] = [];
  for (const account of accounts) {
    if (account.platform === "YOUTUBE") {
      if (folder.premiumRail) {
        // Boosted posting is always public and not made for kids. The title
        // follows the caption, so no title, privacy or category is stamped.
        if (folder.youtubePrivacy === "public" && folder.youtubeMadeForKids === false) {
          seeds.push({ connectedAccountId: account.id, status, swelloUseAccountDefaults: true, youtubeMadeForKids: false });
        } else {
          console.warn(`${label} Skipping YouTube @${account.username}: boosted posting is public and not made for kids. Set that in the Drive folder settings.`);
        }
        continue;
      }
      if (
        !folder.youtubePrivacy ||
        folder.youtubeMadeForKids === null ||
        folder.youtubeMadeForKids === undefined
      ) {
        console.warn(
          `${label} Skipping YouTube @${account.username}: folder has no YouTube defaults configured (privacy + made-for-kids required). Configure them in the Drive watch folder settings.`,
        );
        continue;
      }
      seeds.push({
        connectedAccountId: account.id,
        status,
        youtubeTitle,
        youtubePrivacy: folder.youtubePrivacy,
        youtubeCategoryId: folder.youtubeCategoryId ?? "24",
        youtubeMadeForKids: folder.youtubeMadeForKids,
      });
    } else if (account.platform === "TIKTOK") {
      if (folder.swelloUseAccountDefaults === true) {
        seeds.push({ connectedAccountId: account.id, status, swelloUseAccountDefaults: true, ...(folder.tiktokSoundUrl ? { tiktokSoundUrl: folder.tiktokSoundUrl } : {}) });
        continue;
      }
      if (!folder.tiktokPrivacyLevel) {
        console.warn(
          `${label} Skipping TikTok @${account.username}: folder has no TikTok privacy level configured. Configure it in the Drive watch folder settings.`,
        );
        continue;
      }
      seeds.push({
        connectedAccountId: account.id,
        status,
        tiktokPrivacyLevel: folder.tiktokPrivacyLevel,
        tiktokAllowComment: folder.tiktokAllowComment,
        tiktokAllowDuet: folder.tiktokAllowDuet,
        tiktokAllowStitch: folder.tiktokAllowStitch,
        tiktokIsBrandOrganic: folder.tiktokIsBrandOrganic,
        tiktokIsBrandedContent: folder.tiktokIsBrandedContent,
      });
    } else if (account.platform === "INSTAGRAM") {
      if (typeof folder.igFacebookCrosspost === "boolean") {
        // Trial reels are a Boosted-only (Swello) choice; never on a normal folder.
        seeds.push({ connectedAccountId: account.id, status, igFacebookCrosspost: folder.igFacebookCrosspost, ...(folder.premiumRail && folder.swelloTrialReel === true ? { swelloTrialReel: true as const } : {}) });
        continue;
      }
      seeds.push({
        connectedAccountId: account.id,
        status,
        ...(folder.premiumRail
          ? {}
          : folder.igTrialReelType
            ? { igTrialReelType: folder.igTrialReelType }
            : {}),
      });
    } else {
      seeds.push({
        connectedAccountId: account.id,
        status,
      });
    }
  }
  return seeds;
}
