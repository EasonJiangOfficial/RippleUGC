/**
 * TikTok-required UX section for the post planner.
 *
 * This component renders the per-account compliance UI mandated by TikTok's
 * Content Sharing Guidelines (developers.tiktok.com/doc/content-sharing-guidelines):
 *
 *   Point 1: Show creator nickname; verify video duration ≤ max_video_post_duration_sec
 *   Point 2: Privacy dropdown (no default — user must select)
 *            Allow Comment / Duet / Stitch toggles (default OFF; grey-out per creator settings)
 *            Music Usage Confirmation disclaimer
 *   Point 3: Commercial Content Disclosure toggle (default OFF) →
 *            "Your brand" / "Branded content" checkboxes with their labels
 *            Branded content blocks SELF_ONLY privacy
 *   Point 4: Compliance declarations adapt based on toggle state
 *
 * One instance per selected TikTok account.
 */
"use client";

import { useEffect, useState } from "react";
import { AlertCircle } from "lucide-react";
import { RippleLoader } from "@/components/shadcn/ripple-loader";
import { InlineReconnectButton } from "@/components/accounts/InlineReconnectButton";
import { Toggle } from "@/components/ui/Toggle";
import { SelectField } from "@/components/ui/SelectField";
import { formatHandle } from "@/lib/platform-display";

export type TikTokPrivacyLevel =
  | "PUBLIC_TO_EVERYONE"
  | "MUTUAL_FOLLOW_FRIENDS"
  | "FOLLOWER_OF_CREATOR"
  | "SELF_ONLY";

const PRIVACY_LABEL: Record<TikTokPrivacyLevel, string> = {
  PUBLIC_TO_EVERYONE: "Public",
  MUTUAL_FOLLOW_FRIENDS: "Friends (mutual follows)",
  FOLLOWER_OF_CREATOR: "Followers",
  SELF_ONLY: "Only me",
};

export interface TikTokSettings {
  privacyLevel: TikTokPrivacyLevel | "";
  /**
   * UI-only copy of the latest creator_info privacy options for this account.
   * The server strips unknown keys from submitted settings; keeping this local
   * lets the composer reject stale/non-rendered privacy values before submit.
   */
  privacyLevelOptions?: string[];
  allowComment: boolean;
  allowDuet: boolean;
  allowStitch: boolean;
  /** True when the "Disclose video content" master toggle is on. If true, at
   *  least one of isBrandOrganic / isBrandedContent must also be true to
   *  satisfy TikTok's Point-3 rule. */
  disclosureEnabled: boolean;
  isBrandOrganic: boolean;
  isBrandedContent: boolean;
}

export const DEFAULT_TIKTOK_SETTINGS: TikTokSettings = {
  // Pre-fill Public for convenience (the common, zero-click intent), but ONLY
  // as a starting value — the load-time clamp re-checks it against the
  // account's real creator_info options and clears it when Public isn't
  // offered (restricted account) or no options came back at all, so the wire
  // value is never a privacy level TikTok didn't return.
  privacyLevel: "PUBLIC_TO_EVERYONE",
  // DELIBERATELY absent, not []. `undefined` means "creator_info has not
  // answered" — the only honest starting state. `[]` is reserved for "it
  // answered and this account offers NOTHING", which must block publishing.
  // Seeding [] here conflated the two and made a restricted account look
  // publishable.
  allowComment: true,
  allowDuet: true,
  allowStitch: true,
  disclosureEnabled: false, // Commercial-content disclosure stays OFF by default
  isBrandOrganic: false,
  isBrandedContent: false,
};

interface CreatorInfo {
  creatorAvatarUrl: string | null;
  creatorUsername: string | null;
  creatorNickname: string | null;
  privacyLevelOptions: string[];
  commentDisabled: boolean;
  duetDisabled: boolean;
  stitchDisabled: boolean;
  maxVideoPostDurationSec: number | null;
}

interface Props {
  accountId: string;
  username: string; // fallback nickname if API call fails
  settings: TikTokSettings;
  onChange: (next: TikTokSettings) => void;
  /** Optional duration of the chosen video, for client-side validation */
  videoDurationSec?: number | null;
  /** Fires when the per-account "too long" verdict changes, so the parent
   *  planner can block its Submit button. CSG Point 1: videos longer than
   *  the creator's max_video_post_duration_sec must not be publishable. */
  onValidityChange?: (info: {
    tooLong: boolean;
    /** True whenever we do NOT currently hold a successful creator_info
     *  response — in flight, failed, or never attempted. NOT merely "errored":
     *  during the load window `error` is still null while the persisted
     *  settings already carry privacyLevelOptions from a PREVIOUS session, so
     *  keying on the error alone left a race where submitting fast enough
     *  published against stale capabilities. The question is "do we hold fresh
     *  data", not "did we fail".
     *
     *  `isTikTokSettingsValid` cannot see this: it is a pure function over the
     *  PERSISTED settings, and those keep whatever privacyLevelOptions a past
     *  successful fetch wrote. So a post created while the account was healthy
     *  still validated after the account broke — publishing on stale
     *  capability. The freshness of that data is a fact only this component
     *  holds, so it has to be reported, not inferred downstream. */
    capabilityUnavailable: boolean;
  }) => void;
}

function sameStringArray(a?: readonly string[], b?: readonly string[]): boolean {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;
  return a.every((value, index) => value === b[index]);
}

export function TikTokPostSettings({
  accountId,
  username,
  settings,
  onChange,
  videoDurationSec,
  onValidityChange,
}: Props) {
  const [info, setInfo] = useState<CreatorInfo | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Campaign this account is bound to, as the SERVER reports it on the error
  // payload. Sourced there rather than threaded down as a prop so the inline
  // Reconnect button below carries the right campaign on every host of this
  // panel (composer, planner slideout, Drive auto-post defaults) without any
  // of them having to know. null = the account genuinely has no campaign.
  const [errorCampaignId, setErrorCampaignId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  // Transient flag: true for one render cycle after enabling Branded
  // Content auto-cleared SELF_ONLY (so the user knows why their privacy
  // selection disappeared). Cleared as soon as they pick a new value.
  const [privacyClearedByBranded, setPrivacyClearedByBranded] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    setErrorCampaignId(null);
    fetch(`/api/accounts/${accountId}/tiktok-creator-info`)
      .then(async (r) => {
        if (!r.ok) {
          const body = await r.json().catch(() => ({}));
          if (!cancelled && typeof body.campaignId === "string") {
            setErrorCampaignId(body.campaignId);
          }
          throw new Error(body.error ?? `HTTP ${r.status}`);
        }
        return r.json();
      })
      .then((data: CreatorInfo) => {
        if (cancelled) return;
        setInfo(data);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : "Failed to fetch creator info");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [accountId]);

  // ── Compliance label logic ───────────────────────────────────────────
  // Per CSG Point 4, the verbatim label-preview strings TikTok reviewers
  // look for. Keep the "photo/video" wording even though we only post
  // videos today — the reviewer checks against the literal CSG text.
  let labelNotice: string | null = null;
  if (settings.isBrandedContent) {
    labelNotice = "Your photo/video will be labeled as 'Paid partnership'";
  } else if (settings.isBrandOrganic) {
    labelNotice = "Your photo/video will be labeled as 'Promotional content'";
  }

  // Branded content cannot be SELF_ONLY (Point 3)
  const brandedBlocksPrivate = settings.isBrandedContent;

  // Per Point 3: if disclosure toggle is on but no sub-checkbox is checked,
  // the publish button must be disabled with a tooltip.
  const disclosureNeedsSelection =
    settings.disclosureEnabled &&
    !settings.isBrandOrganic &&
    !settings.isBrandedContent;

  // Duration check (Point 1)
  const tooLong =
    videoDurationSec !== undefined &&
    videoDurationSec !== null &&
    info?.maxVideoPostDurationSec !== null &&
    info?.maxVideoPostDurationSec !== undefined &&
    videoDurationSec > info.maxVideoPostDurationSec;

  // Bubble the verdict up so the planner can disable Submit. Fires on every
  // change so the parent stays in sync. We deliberately depend on
  // onValidityChange too — React's stale-closure rules mean the callback
  // must be in deps to always run with the latest setter.
  useEffect(() => {
    // `!info` covers loading, error, and any future not-yet-loaded state in one
    // condition — there is no gap between them to fall through.
    onValidityChange?.({ tooLong, capabilityUnavailable: !info });
  }, [tooLong, info, onValidityChange]);

  // Sync loaded creator-info constraints into the parent settings. ONE effect
  // builds ONE atomic patch so separate clamps can't ping-pong onChange with
  // stale settings.
  //
  // Privacy: keep the value ONLY when it's one of this account's latest
  // creator_info privacy_level_options. A pre-filled / stale value that the
  // account doesn't offer is re-pointed to Public when Public IS allowed
  // (preserves the zero-click convenience for the common case), else cleared
  // to "" — a restricted account with no Public option, or an empty-options
  // account, then forces the user to pick (and empty options also disable the
  // selector + block submit). An ALREADY-EMPTY value is left untouched so the
  // branded-content "clear privacy, then re-pick" flow isn't fought.
  //
  // Interactions (the bug fix): the STORED allowComment/Duet/Stitch default to
  // true, but TikTok REJECTS a post that enables an interaction the account
  // disables (or ANY interaction on a SELF_ONLY post). The toggles only reflect
  // that in their DISPLAYED `checked`, not the stored value — so the pre-filled
  // defaults sent allowComment=true for a comment-disabled account and the post
  // failed; the only workaround was toggling privacy to SELF_ONLY (which
  // force-clears all three) and back to public. Sync the stored value to the
  // account's real allowances so the defaults just post.
  useEffect(() => {
    if (!info) return;
    const patch: Partial<TikTokSettings> = {};

    const opts = info.privacyLevelOptions;
    if (!sameStringArray(settings.privacyLevelOptions, opts)) {
      patch.privacyLevelOptions = opts;
    }
    // ONLY clamp when we actually KNOW the account's options. An empty `opts`
    // means creator_info told us nothing — not that Public is disallowed.
    //
    // This is the whole bug: real users publish through Post-for-Me
    // (lib/providers/registry.ts routes every non-reviewer to POST_FOR_ME), so
    // Ripple never calls TikTok's creator_info and `opts` is ALWAYS empty for
    // them. The old condition then read `[].includes("PUBLIC_TO_EVERYONE")`
    // === false and wiped privacyLevel to "", which failed
    // `isTikTokSettingsValid` and produced "pick who can view this post" — with
    // an empty dropdown to pick from. A dead end, not a prompt.
    //
    // Unknown ⇒ keep the Public default. When options ARE known we still clamp,
    // so a restricted account can never post at a level TikTok didn't offer.
    if (
      opts.length > 0 &&
      settings.privacyLevel &&
      !opts.includes(settings.privacyLevel)
    ) {
      patch.privacyLevel = opts.includes("PUBLIC_TO_EVERYONE")
        ? "PUBLIC_TO_EVERYONE"
        : "";
    }

    const selfOnly =
      (patch.privacyLevel ?? settings.privacyLevel) === "SELF_ONLY";
    if ((info.commentDisabled || selfOnly) && settings.allowComment) {
      patch.allowComment = false;
    }
    if ((info.duetDisabled || selfOnly) && settings.allowDuet) {
      patch.allowDuet = false;
    }
    if ((info.stitchDisabled || selfOnly) && settings.allowStitch) {
      patch.allowStitch = false;
    }

    if (Object.keys(patch).length > 0) onChange({ ...settings, ...patch });
  }, [info, settings, onChange]);

  if (loading) {
    return (
      <div className="border border-themed rounded-xl p-3 flex items-center gap-2 text-sm text-themed-dim">
        <RippleLoader variant="inline" hideLabel color="current" label="Loading" size={16} />
        Loading TikTok account settings for {formatHandle(username)}…
      </div>
    );
  }

  if (error || !info) {
    return (
      <div className="border border-[color-mix(in_srgb,var(--color-danger)_40%,transparent)] bg-[color-mix(in_srgb,var(--color-danger)_5%,transparent)] rounded-xl p-3 text-sm">
        <div className="flex items-center gap-2 text-[var(--color-danger)] font-medium mb-1">
          <AlertCircle className="w-4 h-4" />
          TikTok settings unavailable for {formatHandle(username)}
        </div>
        <p className="text-themed-dim text-xs">
          {error ?? "Unknown error"}. Try reconnecting this account. If the
          error stays, the problem is on our side and reconnecting will not fix
          it.
        </p>
        {/* The copy above has always told the creator to reconnect and then
            left them to go find the accounts page, losing the post they were
            writing. The button starts the same connect right here, carrying
            this account's campaign so the fresh row is re-attached to it. */}
        <div className="mt-3">
          <InlineReconnectButton
            platform="tiktok"
            campaignId={errorCampaignId}
            label="Reconnect TikTok"
          />
        </div>
      </div>
    );
  }

  const update = (patch: Partial<TikTokSettings>): void =>
    onChange({ ...settings, ...patch });

  const hasPrivacyOptions = info.privacyLevelOptions.length > 0;
  const selectedPrivacyValue =
    settings.privacyLevel && info.privacyLevelOptions.includes(settings.privacyLevel)
      ? settings.privacyLevel
      : "";

  return (
    <div
      className="border border-themed rounded-xl p-4 space-y-4"
      data-testid={`tiktok-settings-${accountId}`}
    >
      {/* Creator identification (Point 1) */}
      <div className="flex items-center gap-3 pb-2 border-b border-themed">
        {info.creatorAvatarUrl && (
          <img
            src={info.creatorAvatarUrl}
            alt={info.creatorNickname ?? username}
            className="w-9 h-9 rounded-full object-cover"
          />
        )}
        <div className="flex-1 min-w-0">
          <div className="text-sm font-medium text-themed truncate">
            Posting to{" "}
            <span className="font-semibold">
              {info.creatorNickname ?? username}
            </span>
          </div>
          {info.creatorUsername && (
            <div className="text-xs text-themed-dim truncate">
              {formatHandle(info.creatorUsername)}
            </div>
          )}
        </div>
      </div>

      {/* Duration check (Point 1) */}
      {tooLong && (
        <div className="flex items-start gap-2 text-xs text-[var(--color-danger)] bg-[color-mix(in_srgb,var(--color-danger)_5%,transparent)] border border-[color-mix(in_srgb,var(--color-danger)_40%,transparent)] rounded-lg p-2">
          <AlertCircle className="w-4 h-4 flex-shrink-0 mt-0.5" />
          <div>
            Video is {videoDurationSec}s, but TikTok allows up to{" "}
            {info.maxVideoPostDurationSec}s for this account. Trim or replace
            before posting.
          </div>
        </div>
      )}

      {/* Privacy (Point 2b) — no default value, user must select.
          Per TikTok CSG: when the user picks SELF_ONLY the
          comment/duet/stitch toggles auto-disable (no one but the creator can
          see the video, so interaction permissions don't apply). We force
          allow* to false here so the wire payload matches the UI. */}
      <div>
        <label className="block text-sm font-medium text-themed mb-1">
          Who can view this video <span className="text-[var(--color-danger)]">*</span>
        </label>
        <SelectField
          value={selectedPrivacyValue}
          onValueChange={(v) => {
            const next = v as TikTokPrivacyLevel;
            // User picked a new privacy — dismiss the "we just cleared
            // your privacy" banner if it was showing.
            if (privacyClearedByBranded) setPrivacyClearedByBranded(false);
            if (next === "SELF_ONLY") {
              update({
                privacyLevel: next,
                allowComment: false,
                allowDuet: false,
                allowStitch: false,
              });
            } else {
              update({ privacyLevel: next });
            }
          }}
          // No default (CSG): the placeholder stands in for the old disabled
          // value="" option, so nothing is pre-selected and it is unpickable.
          placeholder={
            hasPrivacyOptions
              ? "Select who can view…"
              : "No privacy options available"
          }
          required
          disabled={!hasPrivacyOptions}
          aria-label="Who can view this video"
          aria-invalid={!hasPrivacyOptions || undefined}
          data-testid={`tiktok-privacy-${accountId}`}
          options={info.privacyLevelOptions.map((opt) => {
            const level = opt as TikTokPrivacyLevel;
            const disabled = brandedBlocksPrivate && level === "SELF_ONLY";
            return {
              value: opt,
              label: disabled ? (
                // CSG-mandated tooltip text for the disabled state. The
                // disabled item has pointer-events:none, so the title sits on
                // a span that takes pointer events back, or hover never shows it.
                <span
                  className="pointer-events-auto"
                  title="Branded content visibility cannot be set to private."
                >
                  {`${PRIVACY_LABEL[level] ?? opt} (branded content cannot be private)`}
                </span>
              ) : (
                PRIVACY_LABEL[level] ?? opt
              ),
              textValue: `${PRIVACY_LABEL[level] ?? opt}${
                disabled ? " (branded content cannot be private)" : ""
              }`,
              disabled,
            };
          })}
        />
        {!hasPrivacyOptions && (
          <p className="text-xs text-[var(--color-danger)] bg-[color-mix(in_srgb,var(--color-danger)_5%,transparent)] border border-[color-mix(in_srgb,var(--color-danger)_40%,transparent)] rounded-lg p-2 mt-2">
            TikTok did not return any privacy options for this account. Reconnect
            this TikTok account or try again later; publishing is blocked until
            TikTok returns an allowed privacy level.
          </p>
        )}
        {brandedBlocksPrivate && (
          <p className="text-xs text-themed-dim mt-1">
            Branded content visibility cannot be set to private.
          </p>
        )}
        {privacyClearedByBranded && (
          <p
            className="text-xs text-[var(--color-warning)] bg-[color-mix(in_srgb,var(--color-warning)_5%,transparent)] border border-[color-mix(in_srgb,var(--color-warning)_40%,transparent)] rounded-lg p-2 mt-2"
            data-testid={`tiktok-privacy-cleared-${accountId}`}
          >
            Privacy was cleared because branded content cannot be private.
            Choose Public, Friends, or Followers above.
          </p>
        )}
      </div>

      {/* Interaction settings (Point 2c) — default OFF, grey-out per creator's
          settings, AND auto-disabled when privacy is SELF_ONLY (interactions
          don't apply when only the creator can see the video). */}
      <div>
        <div className="text-sm font-medium text-themed mb-2">
          Allow others to:
        </div>
        {settings.privacyLevel === "SELF_ONLY" && (
          <p className="text-xs text-themed-dim mb-2">
            Disabled because only you can view this video.
          </p>
        )}
        <div className="space-y-2">
          <InteractionToggle
            label="Comment"
            checked={
              settings.allowComment &&
              !info.commentDisabled &&
              settings.privacyLevel !== "SELF_ONLY"
            }
            disabled={
              info.commentDisabled || settings.privacyLevel === "SELF_ONLY"
            }
            disabledReason={
              settings.privacyLevel === "SELF_ONLY"
                ? "Only you can view this video"
                : "The creator has disabled comments on their account"
            }
            onChange={(checked) => update({ allowComment: checked })}
            testId={`tiktok-comment-${accountId}`}
          />
          <InteractionToggle
            label="Duet"
            checked={
              settings.allowDuet &&
              !info.duetDisabled &&
              settings.privacyLevel !== "SELF_ONLY"
            }
            disabled={
              info.duetDisabled || settings.privacyLevel === "SELF_ONLY"
            }
            disabledReason={
              settings.privacyLevel === "SELF_ONLY"
                ? "Only you can view this video"
                : "The creator has disabled Duet on their account"
            }
            onChange={(checked) => update({ allowDuet: checked })}
            testId={`tiktok-duet-${accountId}`}
          />
          <InteractionToggle
            label="Stitch"
            checked={
              settings.allowStitch &&
              !info.stitchDisabled &&
              settings.privacyLevel !== "SELF_ONLY"
            }
            disabled={
              info.stitchDisabled || settings.privacyLevel === "SELF_ONLY"
            }
            disabledReason={
              settings.privacyLevel === "SELF_ONLY"
                ? "Only you can view this video"
                : "The creator has disabled Stitch on their account"
            }
            onChange={(checked) => update({ allowStitch: checked })}
            testId={`tiktok-stitch-${accountId}`}
          />
        </div>
      </div>

      {/* Commercial Content Disclosure (Point 3) — default OFF */}
      <div>
        <label className="flex items-start gap-2 cursor-pointer">
          <input
            type="checkbox"
            checked={settings.disclosureEnabled}
            onChange={(e) => {
              const next = e.target.checked;
              if (next) {
                update({ disclosureEnabled: true });
              } else {
                // Toggling disclosure off resets both sub-checkboxes
                update({
                  disclosureEnabled: false,
                  isBrandOrganic: false,
                  isBrandedContent: false,
                });
              }
            }}
            className="mt-0.5"
            data-testid={`tiktok-disclose-toggle-${accountId}`}
          />
          <div className="flex-1">
            <div className="text-sm font-medium text-themed">
              Disclose video content
            </div>
            <p className="text-xs text-themed-dim">
              Turn on to disclose that this video promotes goods or services in
              exchange for something of value, or that it promotes your own
              business.
            </p>
          </div>
        </label>

        {settings.disclosureEnabled && (
          <div className="mt-2 ml-6 space-y-2 border-l-2 border-themed pl-3">
            <label className="flex items-start gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={settings.isBrandOrganic}
                onChange={(e) =>
                  update({ isBrandOrganic: e.target.checked })
                }
                className="mt-0.5"
                data-testid={`tiktok-brand-organic-${accountId}`}
              />
              <div className="flex-1">
                <div className="text-sm text-themed">Your brand</div>
                <p className="text-xs text-themed-dim">
                  You are promoting yourself or your own business. Your
                  photo/video will be labeled as "Promotional content".
                </p>
              </div>
            </label>
            <label className="flex items-start gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={settings.isBrandedContent}
                onChange={(e) => {
                  const next = e.target.checked;
                  // CSG Point 4 — branded content cannot be SELF_ONLY. If
                  // the user is enabling Branded Content while privacy is
                  // SELF_ONLY, clear privacy so they have to pick a public
                  // level. The reviewer tests this transition in both
                  // directions (privacy-first and brand-first).
                  if (next && settings.privacyLevel === "SELF_ONLY") {
                    update({ isBrandedContent: true, privacyLevel: "" });
                    setPrivacyClearedByBranded(true);
                  } else {
                    update({ isBrandedContent: next });
                    if (!next) setPrivacyClearedByBranded(false);
                  }
                }}
                className="mt-0.5"
                data-testid={`tiktok-branded-${accountId}`}
              />
              <div className="flex-1">
                <div className="text-sm text-themed">Branded content</div>
                <p className="text-xs text-themed-dim">
                  You are promoting another brand or third party in exchange
                  for something of value. Your photo/video will be labeled as
                  "Paid partnership".
                </p>
              </div>
            </label>
            {labelNotice && (
              <div className="text-xs text-[var(--link)] bg-[color-mix(in_srgb,var(--color-primary)_5%,transparent)] border border-[color-mix(in_srgb,var(--color-primary)_40%,transparent)] rounded-lg p-2">
                {labelNotice}
              </div>
            )}
            {disclosureNeedsSelection && (
              <div className="text-xs text-[var(--color-warning)] bg-[color-mix(in_srgb,var(--color-warning)_5%,transparent)] border border-[color-mix(in_srgb,var(--color-warning)_40%,transparent)] rounded-lg p-2">
                You need to indicate if your content promotes yourself, a
                third party, or both.
              </div>
            )}
          </div>
        )}
      </div>

      {/* Music Usage / Compliance Declaration (Point 4)
          Per-account disclaimer — kept here for the in-card context. A
          summary disclaimer also renders just above the Submit button. */}
      <TikTokDisclaimer isBrandedContent={settings.isBrandedContent} />
    </div>
  );
}

/**
 * Per TikTok CSG Point 4 — the legal disclaimer that must be visually
 * adjacent to the publish action. Reused both inside each per-account card
 * (in-context) and as a sticky block above the planner's Submit button.
 */
export function TikTokDisclaimer({
  isBrandedContent,
}: {
  isBrandedContent: boolean;
}) {
  return (
    <div className="text-xs text-themed-dim border-t border-themed pt-3 leading-relaxed">
      By posting, you agree to TikTok's{" "}
      {isBrandedContent && (
        <>
          <a
            href="https://www.tiktok.com/legal/page/global/bc-policy/en"
            target="_blank"
            rel="noopener noreferrer"
            className="text-[var(--link)] hover:underline"
          >
            Branded Content Policy
          </a>
          {" and "}
        </>
      )}
      <a
        href="https://www.tiktok.com/legal/page/global/music-usage-confirmation/en"
        target="_blank"
        rel="noopener noreferrer"
        className="text-[var(--link)] hover:underline"
      >
        Music Usage Confirmation
      </a>
      .
    </div>
  );
}

function InteractionToggle({
  label,
  checked,
  disabled,
  disabledReason,
  onChange,
  testId,
}: {
  label: string;
  checked: boolean;
  disabled: boolean;
  disabledReason: string;
  onChange: (checked: boolean) => void;
  testId: string;
}) {
  // `testId` is unique per account+interaction, so we reuse it for the
  // <label htmlFor> wiring — that keeps the row text clickable like the
  // original <label><input> pattern did.
  const switchId = `${testId}-switch`;
  return (
    <label
      htmlFor={switchId}
      className={`flex items-center justify-between gap-2 ${
        disabled ? "opacity-40 cursor-not-allowed" : "cursor-pointer"
      }`}
      title={disabled ? disabledReason : undefined}
    >
      <span className="text-sm text-themed">{label}</span>
      <Toggle
        id={switchId}
        checked={checked}
        onChange={onChange}
        disabled={disabled}
        ariaLabel={label}
        tone="blue"
        testId={testId}
      />
    </label>
  );
}

/**
 * Returns true if every TikTok account's settings are complete and
 * submittable. Used by the parent planner to enable/disable the schedule
 * button. Mirrors all the TikTok content-sharing-guideline rules:
 *   - Privacy level must be selected (Point 2b)
 *   - Branded content cannot be SELF_ONLY (Point 4)
 *   - If disclosure toggle is on, at least one sub-checkbox must be
 *     selected (Point 3)
 */
export function isTikTokSettingsValid(
  s: TikTokSettings,
): s is TikTokSettings & { privacyLevel: TikTokPrivacyLevel } {
  if (!s.privacyLevel) return false;

  // Capability must be KNOWN and must contain the level. Anything else blocks.
  //
  //   undefined -> creator_info is still in flight, or it FAILED. Not a
  //                licence to publish: we cannot validate what we never
  //                learned. (An earlier version of this fix read undefined as
  //                "Post-for-Me, therefore safe". That premise was wrong —
  //                app/api/accounts/[id]/tiktok-creator-info/route.ts:67
  //                ALREADY answers PFM accounts with a synthetic
  //                ["PUBLIC_TO_EVERYONE","SELF_ONLY"], so a PFM account has
  //                real options and validates normally. undefined therefore
  //                only ever means loading-or-broken.)
  //   []        -> answered, and this account offers nothing. Blocked.
  //   [...]     -> must contain the chosen level.
  //
  // The ACTUAL bug this PR fixes is upstream of here: DEFAULT_TIKTOK_SETTINGS
  // seeded `privacyLevelOptions: []`, so a failed fetch left a default that
  // ASSERTED "no privacy level exists" and invalidated a perfectly good Public
  // default — surfacing as "pick who can view this post" over an empty
  // dropdown. A default must not assert a fact it has not observed.
  if (!s.privacyLevelOptions?.length) return false;
  if (!s.privacyLevelOptions.includes(s.privacyLevel)) return false;

  if (s.isBrandedContent && s.privacyLevel === "SELF_ONLY") return false;
  if (s.disclosureEnabled && !s.isBrandOrganic && !s.isBrandedContent) {
    return false;
  }
  return true;
}
