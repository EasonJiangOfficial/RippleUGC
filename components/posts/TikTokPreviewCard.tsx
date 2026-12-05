/**
 * TikTok-styled "this is what we're about to publish" preview card.
 *
 * Renders just above the planner's Submit button so the user (and any App
 * Review reviewer watching a screencast) can verify the exact content,
 * privacy choice, and interaction settings before posting. Satisfies
 * TikTok CSG Point 5: "Content Preview".
 *
 * Caption text is rendered with @mentions and #hashtags coloured in
 * TikTok's link-blue, matching how the post will appear on TikTok.
 */
"use client";

import { Lock, Globe, Users, UserCheck } from "lucide-react";
import type { TikTokSettings, TikTokPrivacyLevel } from "./TikTokPostSettings";
import { formatHandle } from "@/lib/platform-display";

interface AccountPreview {
  accountId: string;
  username: string;
  settings: TikTokSettings;
}

interface Props {
  accounts: AccountPreview[];
  /** Caption + hashtags concatenated, exactly as it will be sent to TikTok */
  caption: string;
  /** Video thumbnail source (object URL, Supabase URL, etc.) */
  videoThumbnailUrl: string | null;
  onVideoDuration?: (duration: number) => void;
  onVideoError?: () => void;
}

const PRIVACY_LABEL: Record<TikTokPrivacyLevel, string> = {
  PUBLIC_TO_EVERYONE: "Public",
  MUTUAL_FOLLOW_FRIENDS: "Friends",
  FOLLOWER_OF_CREATOR: "Followers",
  SELF_ONLY: "Only me",
};

function PrivacyIcon({ level }: { level: TikTokPrivacyLevel | "" }) {
  if (level === "SELF_ONLY") return <Lock className="w-3 h-3" />;
  if (level === "PUBLIC_TO_EVERYONE") return <Globe className="w-3 h-3" />;
  if (level === "FOLLOWER_OF_CREATOR") return <UserCheck className="w-3 h-3" />;
  if (level === "MUTUAL_FOLLOW_FRIENDS") return <Users className="w-3 h-3" />;
  return null;
}

/**
 * Render caption text with @mentions and #hashtags in TikTok-blue.
 * Splits on whitespace and prefixed tokens so non-tag whitespace and
 * punctuation are preserved verbatim.
 */
function StyledCaption({ text }: { text: string }) {
  if (!text) {
    return (
      <span className="text-themed-dim italic">
        (no caption: your video will publish without a description)
      </span>
    );
  }

  // Tokenize while keeping whitespace as separate items so we don't squash
  // formatting. Match #tags and @mentions (letters/digits/_/. in the body).
  const parts = text.split(/(\s+|#[\w.]+|@[\w.]+)/g).filter(Boolean);
  return (
    <>
      {parts.map((part, i) => {
        if (part.startsWith("#") || part.startsWith("@")) {
          return (
            /* TikTok's OWN caption-link blue. This card simulates TikTok's
               chrome, so the colour is theirs, not the palette's, and a
               token here would make the preview lie about what will ship. */
            <span key={i} className="text-[#0050f0] dark:text-[#4d8bff]">
              {part}
            </span>
          );
        }
        return <span key={i}>{part}</span>;
      })}
    </>
  );
}

function interactionSummary(s: TikTokSettings): string {
  if (s.privacyLevel === "SELF_ONLY") return "Interactions disabled (private)";
  const parts: string[] = [];
  parts.push(s.allowComment ? "Comments on" : "Comments off");
  parts.push(s.allowDuet ? "Duet on" : "Duet off");
  parts.push(s.allowStitch ? "Stitch on" : "Stitch off");
  return parts.join(" · ");
}

function disclosureSummary(s: TikTokSettings): string | null {
  if (!s.disclosureEnabled) return null;
  if (s.isBrandedContent) return "Will display ‘Paid partnership’ label";
  if (s.isBrandOrganic) return "Will display ‘Promotional content’ label";
  return null;
}

export function TikTokPreviewCard({ accounts, caption, videoThumbnailUrl, onVideoDuration, onVideoError }: Props) {
  if (accounts.length === 0) return null;

  return (
    <div
      className="border border-themed rounded-xl p-4 space-y-3 surface-secondary"
      data-testid="tiktok-preview-card"
    >
      <div className="flex items-center justify-between">
        <div className="text-sm font-medium text-themed">TikTok preview</div>
        <span className="text-[10px] uppercase tracking-wider text-themed-dim">
          Final check
        </span>
      </div>

      <div className="flex gap-3">
        {/* Video thumbnail (9:16 aspect) */}
        <div className="w-20 h-32 bg-[var(--surface-secondary)] rounded-lg overflow-hidden flex-shrink-0">
          {videoThumbnailUrl ? (
            <video
              src={videoThumbnailUrl}
              className="w-full h-full object-cover"
              muted
              playsInline
              preload="metadata"
              onError={onVideoError}
              onLoadedMetadata={(event) => {
                const { duration } = event.currentTarget;
                if (Number.isFinite(duration)) onVideoDuration?.(duration);
              }}
            />
          ) : (
            <div className="w-full h-full flex items-center justify-center text-[10px] text-themed-dim text-center px-2">
              No video selected
            </div>
          )}
        </div>

        {/* Caption with styled tags */}
        <div className="flex-1 min-w-0">
          <p className="text-sm text-themed whitespace-pre-wrap break-words leading-snug">
            <StyledCaption text={caption} />
          </p>
        </div>
      </div>

      {/* Per-account summary lines */}
      <div className="space-y-1.5 border-t border-themed pt-3">
        {accounts.map((acc) => {
          const disclosure = disclosureSummary(acc.settings);
          return (
            <div key={acc.accountId} className="text-xs text-themed-dim">
              <div className="flex items-center gap-2 flex-wrap">
                <span className="text-themed font-medium">{formatHandle(acc.username)}</span>
                <span aria-hidden>•</span>
                <span className="inline-flex items-center gap-1">
                  <PrivacyIcon level={acc.settings.privacyLevel} />
                  {acc.settings.privacyLevel
                    ? PRIVACY_LABEL[acc.settings.privacyLevel]
                    : "Privacy not set"}
                </span>
                <span aria-hidden>•</span>
                <span>{interactionSummary(acc.settings)}</span>
              </div>
              {disclosure && (
                <div className="text-[11px] text-[var(--link)] mt-0.5">
                  {disclosure}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
