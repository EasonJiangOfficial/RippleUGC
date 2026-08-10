"use client";

/**
 * The composer's "which accounts, and how do they publish" screen.
 *
 * ═══ WHY IT LIVES IN ITS OWN FILE (2026-08) ═══════════════════════════════
 * It was `PlatformsStep` inside `NewVideoComposer.tsx`, used once. The batch
 * POST flow (`BatchPostPanel`) needs the SAME screen — the same roster filter,
 * the same TikTok/YouTube/Instagram compliance controls, the same
 * always-mounted `hidden` disclosure — because a batch that publishes must
 * satisfy exactly the gates `POST /api/posts` enforces for one post. A second
 * copy would be a second place for the TikTok privacy mirror to rot, and that
 * mirror has already caused one production bug (see the `hidden` note below).
 *
 * So this is a MOVE, not a rewrite: the body below is byte-for-byte the
 * component that shipped inside the composer, plus an export.
 *
 * ⚠️ THE TYPE IMPORT FROM `NewVideoComposer` IS `import type` ON PURPOSE.
 * `NewVideoComposer` imports this module for VALUE, so a value import back
 * would be a runtime cycle. Type-only imports are erased.
 */
import { Check, ChevronDown, Film } from "lucide-react";

import { Button } from "@/components/ui/Button";
import {
  TikTokPostSettings,
  DEFAULT_TIKTOK_SETTINGS,
  type TikTokSettings,
} from "@/components/posts/TikTokPostSettings";
import {
  YouTubePostSettings,
  type YouTubeSettings,
} from "@/components/posts/YouTubePostSettings";
import {
  InstagramPostSettings,
  DEFAULT_INSTAGRAM_SETTINGS,
  type InstagramSettings,
} from "@/components/posts/InstagramPostSettings";
import {
  FacebookIcon,
  InstagramIcon,
  TikTokIcon,
  YouTubeIcon,
} from "@/components/ui/PlatformIcon";
import type { ComposerAccount } from "@/components/posts/composer/NewVideoComposer";

export function PlatformGlyph({ platform }: { readonly platform: string }) {
  const cls = "w-4 h-4";
  switch (platform.toUpperCase()) {
    case "INSTAGRAM":
      return <InstagramIcon className={`${cls} text-[var(--color-instagram)]`} />;
    case "TIKTOK":
      return <TikTokIcon className={`${cls} text-themed`} />;
    case "YOUTUBE":
      return <YouTubeIcon className={cls} />;
    case "FACEBOOK":
      return <FacebookIcon className={`${cls} text-[#1877F2]`} />;
    default:
      return <Film className={`${cls} text-themed-dim`} />;
  }
}

export function PlatformsStep({
  hasCampaigns,
  accounts,
  accountIds,
  onToggleAccount,
  onConnectAccounts,
  advancedOpen,
  onToggleAdvanced,
  tiktokSelected,
  youtubeSelected,
  instagramSelected,
  tiktokByAccount,
  resolveYouTube,
  instagramByAccount,
  setTiktokByAccount,
  setYoutubeByAccount,
  setInstagramByAccount,
}: {
  readonly hasCampaigns: boolean;
  readonly accounts: ReadonlyArray<ComposerAccount>;
  readonly accountIds: ReadonlyArray<string>;
  readonly onToggleAccount: (id: string) => void;
  readonly onConnectAccounts: () => void;
  readonly advancedOpen: boolean;
  readonly onToggleAdvanced: () => void;
  readonly tiktokSelected: ReadonlyArray<ComposerAccount>;
  readonly youtubeSelected: ReadonlyArray<ComposerAccount>;
  readonly instagramSelected: ReadonlyArray<ComposerAccount>;
  readonly tiktokByAccount: Record<string, TikTokSettings>;
  /** The SAME resolver the gate and the submit body use — see its definition. */
  readonly resolveYouTube: (accountId: string) => YouTubeSettings;
  readonly instagramByAccount: Record<string, InstagramSettings>;
  readonly setTiktokByAccount: React.Dispatch<
    React.SetStateAction<Record<string, TikTokSettings>>
  >;
  readonly setYoutubeByAccount: React.Dispatch<
    React.SetStateAction<Record<string, YouTubeSettings>>
  >;
  readonly setInstagramByAccount: React.Dispatch<
    React.SetStateAction<Record<string, InstagramSettings>>
  >;
}) {
  const hasAdvanced =
    tiktokSelected.length + youtubeSelected.length + instagramSelected.length >
    0;

  return (
    <div className="space-y-4">
      {/* The campaign picker used to live here. It is step ① now (owner,
          2026-08-02) — by the time this screen renders the flow is already
          scoped, so this step is purely "which accounts". */}
      {accounts.length === 0 ? (
        <div className="rounded-xl border border-dashed border-themed px-4 py-8 text-center">
          <p className="text-sm text-themed-muted">
            {hasCampaigns
              ? "No live accounts on this campaign yet."
              : "Create a campaign first, then connect an account to it."}
          </p>
          {/* Connecting an account IS the fix in both branches now: the
              campaign is chosen before this screen exists, so the old
              "pick a campaign above" case — where offering a connect would
              have been a false affordance (§2.1) — can no longer occur. */}
          <Button
            type="button"
            variant="secondary"
            size="sm"
            className="mt-3"
            onClick={onConnectAccounts}
          >
            Connect an account
          </Button>
        </div>
      ) : (
        <div className="space-y-2">
          {accounts.map((a) => {
            const selected = accountIds.includes(a.id);
            return (
              <button
                key={a.id}
                type="button"
                onClick={() => onToggleAccount(a.id)}
                aria-pressed={selected}
                className={`flex w-full items-center gap-3 rounded-xl border px-4 py-3 text-left transition-all ${
                  selected
                    ? "border-[var(--color-primary)] bg-[color-mix(in_srgb,var(--color-primary)_10%,transparent)]"
                    : "border-themed bg-black/5 hover:bg-black/10 dark:bg-white/5 dark:hover:bg-white/10"
                }`}
              >
                <PlatformGlyph platform={a.platform} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium text-themed">
                    @{a.username}
                  </span>
                  <span className="block text-xs capitalize text-themed-dim">
                    {a.platform.toLowerCase()}
                  </span>
                </span>
                {selected && (
                  <Check className="h-4 w-4 shrink-0 text-[var(--color-primary)]" />
                )}
              </button>
            );
          })}
        </div>
      )}

      {/* ── Advanced settings (§9 Q32) ──────────────────────────────────
          Per-platform controls are moved BEHIND the fold, not cut. TikTok's
          are load-bearing (the server refuses a TikTok target without them),
          so the expander opens itself whenever a selected account's settings
          are incomplete — the `settingsGapKey` effect in the parent. That
          effect, not `handleFinish`, is what makes this comment true: the
          finish handler runs on the SCHEDULE step, where opening a disclosure
          that lives here reveals nothing. */}
      {hasAdvanced && (
        <div className="rounded-xl border border-themed">
          <button
            type="button"
            onClick={onToggleAdvanced}
            aria-expanded={advancedOpen}
            className="flex w-full items-center gap-2 rounded-xl px-4 py-3 text-left text-sm font-medium text-themed transition-colors hover:bg-black/[0.03] dark:hover:bg-white/[0.04]"
          >
            <span className="flex-1">Advanced settings</span>
            <ChevronDown
              className={`h-4 w-4 text-themed-dim transition-transform ${
                advancedOpen ? "rotate-180" : ""
              }`}
              aria-hidden
            />
          </button>
          {/* ⚠️ MOUNTED ALWAYS, HIDDEN WHEN COLLAPSED — not `{advancedOpen && …}`.
              This panel is collapsed by default, and TikTokPostSettings owns
              the effect that mirrors the account's creator_info
              privacyLevelOptions onto `settings`. The submit gate
              (isTikTokSettingsValid) requires that mirror. While the panel was
              conditionally rendered, collapsed meant UNMOUNTED, the effect
              never ran, the mirror stayed [] — and Schedule was refused with
              "pick who can view this post" for a post whose privacy was
              already Public. Opening the panel then showed Public, because the
              <select> reads the live creator_info, so the message pointed at a
              control that was visibly already set. Verified against the live
              endpoint: it answers privacyLevelOptions
              ["PUBLIC_TO_EVERYONE","SELF_ONLY"] for a Post-for-Me account, so
              the data was never the problem — the mount was.
              `hidden` keeps the children mounted (unlike a conditional), so
              every per-platform effect runs from first render. */}
          {(tiktokSelected.length > 0 ||
            youtubeSelected.length > 0 ||
            instagramSelected.length > 0) && (
            <div
              hidden={!advancedOpen}
              className="space-y-5 border-t border-themed px-4 py-4">
              {tiktokSelected.map((a) => (
                <TikTokPostSettings
                  key={a.id}
                  accountId={a.id}
                  username={a.username}
                  settings={tiktokByAccount[a.id] ?? DEFAULT_TIKTOK_SETTINGS}
                  onChange={(next) =>
                    setTiktokByAccount((prev) => ({ ...prev, [a.id]: next }))
                  }
                />
              ))}
              {youtubeSelected.map((a) => (
                <YouTubePostSettings
                  key={a.id}
                  accountId={a.id}
                  username={a.username}
                  settings={resolveYouTube(a.id)}
                  onChange={(next) =>
                    setYoutubeByAccount((prev) => ({ ...prev, [a.id]: next }))
                  }
                />
              ))}
              {instagramSelected.map((a) => (
                <InstagramPostSettings
                  key={a.id}
                  accountId={a.id}
                  username={a.username}
                  settings={
                    instagramByAccount[a.id] ?? DEFAULT_INSTAGRAM_SETTINGS
                  }
                  onChange={(next) =>
                    setInstagramByAccount((prev) => ({ ...prev, [a.id]: next }))
                  }
                />
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
