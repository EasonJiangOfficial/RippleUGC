/**
 * PostTarget seed builder for Drive auto-import.
 *
 * Shared by the drive-watch poller (worker/index.ts) and the target-less-shell
 * recovery cron so the two paths cannot drift on which platform defaults are
 * required / stamped onto each target.
 */
export type DriveTargetSeed = {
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
  const seeds: DriveTargetSeed[] = [];
  for (const account of accounts) {
    if (account.platform === "YOUTUBE") {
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
      // ⛳ A CONSENTING TARGET IS STILL A LEGACY TARGET UNTIL SWELLO OWNS THE
      // POST, SO IT NEEDS A PRIVACY LEVEL LIKE ANY OTHER (2026-09-10).
      //
      // This branch used to return early on `swelloUseAccountDefaults` and seed
      // a target with NO `tiktokPrivacyLevel` at all, because Swello was going
      // to supply the account's own defaults. With dispatch off Swello supplies
      // nothing, and all three legacy publishers refuse a TikTok target with a
      // null privacy level (worker/index.ts:1454, lib/posting/batch-publish.ts:415,
      // lib/posts/retry-publish.ts:367) — so the post could not go out either
      // way. Consent is a settings preference, not ownership; ownership is
      // `publishTransport` (lib/swello/transport-selection.ts).
      //
      // ⛔ AND THE MISSING VALUE IS NOT GUESSED. A privacy level is the post's
      // AUDIENCE; inventing one would publish to the wrong people, irreversibly.
      // The folder's own unconfigured-TikTok ruling — skip the account, say so,
      // let the import be retried once it is configured — is the right answer
      // for a consenting folder too, so it is now the ONLY answer.
      if (!folder.tiktokPrivacyLevel) {
        console.warn(
          `${label} Skipping TikTok @${account.username}: folder has no TikTok privacy level configured.` +
            (folder.swelloUseAccountDefaults === true
              ? " Swello account defaults are a posting preference, not a privacy level — the post still needs one to publish."
              : "") +
            " Configure it in the Drive watch folder settings.",
        );
        continue;
      }
      // Swello's own snapshot builder tolerates a privacy level on a consenting
      // TikTok target and does not send it (lib/swello/schedule-snapshot.ts:72),
      // but REFUSES the commercial-disclosure flags outright, so a consenting
      // seed carries the privacy level and nothing else. Both rails can take it.
      if (folder.swelloUseAccountDefaults === true) {
        seeds.push({
          connectedAccountId: account.id,
          status,
          swelloUseAccountDefaults: true,
          tiktokPrivacyLevel: folder.tiktokPrivacyLevel,
        });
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
      seeds.push({
        connectedAccountId: account.id,
        status,
        ...(folder.igTrialReelType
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
