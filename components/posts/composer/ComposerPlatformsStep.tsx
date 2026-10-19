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
import { formatHandle } from "@/lib/platform-display";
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
  shouldShowInstagramSettings,
  type InstagramSettings,
} from "@/components/posts/InstagramPostSettings";
import {
  FacebookIcon,
  InstagramIcon,
  SnapchatIcon,
  TikTokIcon,
  YouTubeIcon,
} from "@/components/ui/PlatformIcon";
import type { ComposerAccount } from "@/components/posts/composer/NewVideoComposer";
import { boostedUnavailableCopy } from "@/lib/swello/unavailable-copy";
import { facebookChoice, previewsFacebookCrosspost } from "@/components/posts/composer/batch-post-settings";
import { SwelloTikTokSettings } from "@/components/posts/SwelloTikTokSettings";
import { SwelloYouTubeSettings } from "@/components/posts/SwelloYouTubeSettings";
import { SwelloInstagramSettings } from "@/components/posts/SwelloInstagramSettings";
import { isFreeBoostedPlatform } from "@/lib/swello/free-platforms";
import { SNAPCHAT_WARNING } from "@/components/posts/snapchat-warning";

/** Stable empty default — a fresh `[]` per render would re-trigger memo deps. */
const EMPTY_ACCOUNTS: ReadonlyArray<ComposerAccount> = [];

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
      return <FacebookIcon className={`${cls} text-[var(--chart-facebook)]`} />;
    case "SNAPCHAT":
      return <SnapchatIcon className={`${cls} text-themed`} />;
    default:
      return <Film className={`${cls} text-themed-dim`} />;
  }
}

export function PlatformsStep({
  hasCampaigns,
  accounts,
  accountGroups,
  railControl,
  emptyNote,
  emptyNoteConnect = false,
  staleAccounts = EMPTY_ACCOUNTS,
  accountIds,
  costNote,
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
  boosted = false,
  swelloDefaultsByAccount = {},
  swelloSoundByAccount = {},
  facebookByAccount = {},
  trialReelByAccount = {},
  onSwelloConsent,
  onSwelloSound,
  onFacebook,
  onTrialReel,
}: {
  readonly hasCampaigns: boolean;
  readonly accounts: ReadonlyArray<ComposerAccount>;
  /**
   * The same accounts, under their UGC deal. One group means one heading worth
   * nothing, so the heading is dropped at that count — see the render.
   */
  readonly accountGroups?: ReadonlyArray<{
    readonly id: string;
    readonly name: string | null;
    readonly accounts: ReadonlyArray<ComposerAccount>;
  }>;
  /** Shown INSTEAD of the generic empty state when the reason is "no UGC deal
   *  has been picked yet" — a different and more actionable fact. */
  /**
   * ⛳ THE RAIL TOGGLE, ABOVE THE LIST IT CHANGES (owner, 2026-08-31: *"The
   * account list should switch"*).
   *
   * A NODE, for the same reason `costNote` is one: this component knows nothing
   * about campaigns, rails or credits, and `BatchPostPanel` shares it without
   * acquiring any of that. The caller owns the state; this owns the position.
   *
   * ⚠️ IT IS THE SAME NODE THE SCHEDULE STEP MOUNTS, NOT A SECOND CONTROL.
   * One `rail` state, one `<PostRailChoice>`, rendered wherever the creator is
   * standing — only one step is on screen at a time. Without it here the switch
   * lived a step away from the list it rewrites, so the only evidence the list
   * had changed was a toast.
   */
  readonly railControl?: React.ReactNode;
  readonly emptyNote?: string;
  /**
   * Does the `emptyNote` case still have "connect an account" as its fix?
   *
   * Default FALSE, preserving the original behaviour: the first `emptyNote`
   * ("no UGC deal picked yet") is a case where offering a connect would be a
   * false affordance. The RAIL notes split on exactly that question — a creator
   * connects their own account for normal posting, but only the Ripple team can
   * add a partner handle for boosted posting — so the button follows the note
   * rather than being tied to whether a note exists at all.
   */
  readonly emptyNoteConnect?: boolean;
  /**
   * Cannot publish. Rendered disabled, with the reason and a way out.
   *
   * OPTIONAL because `BatchPostPanel` has no stale-account concept of its own;
   * absent means "none", which is what it rendered before this component was
   * shared.
   */
  readonly staleAccounts?: ReadonlyArray<ComposerAccount>;
  readonly accountIds: ReadonlyArray<string>;
  /**
   * ⛳ WHAT THE SELECTION IS ABOUT TO COST (owner, 2026-08-27: *"you need to
   * mention the cost … posting flow … posting with boosted campaigns becuase
   * of autowarmup and posting cost"*).
   *
   * A NODE, not a number: `PREMIUM_POST` is priced PER PLATFORM TARGET, so the
   * figure moves with every press of a row on THIS screen, and the only place
   * that knows both the selected UGC Deal's rail and the live count is the
   * caller. Passing the rendered note down keeps this component free of the
   * credit system entirely, which is what lets `BatchPostPanel` go on sharing
   * it without acquiring a balance fetch it has no use for.
   */
  readonly costNote?: React.ReactNode;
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
  /** Phone posting cannot publish Instagram Trial Reels. */
  readonly boosted?: boolean;
  readonly swelloDefaultsByAccount?: Readonly<Record<string, boolean>>;
  readonly swelloSoundByAccount?: Readonly<Record<string, string>>;
  readonly facebookByAccount?: Readonly<Record<string, boolean | null>>;
  readonly onSwelloConsent?: (id: string, checked: boolean) => void;
  readonly onSwelloSound?: (id: string, value: string) => void;
  readonly onFacebook?: (id: string, value: boolean | null) => void;
  readonly trialReelByAccount?: Readonly<Record<string, boolean>>;
  readonly onTrialReel?: (id: string, value: boolean) => void;
}) {
  // ⛳ ONE FLAT GROUP when the caller has no grouping of its own. The heading is
  // dropped at a single group (see the render), so this is the same flat list
  // `BatchPostPanel` rendered before this component was shared.
  const groups = accountGroups ?? [{ id: "", name: null, accounts }];
  const hasAdvanced =
    tiktokSelected.length + youtubeSelected.length + instagramSelected.length >
    0;
  const snapchatSelected = boosted && accounts.some(
    (a) => a.platform.toUpperCase() === "SNAPCHAT" && accountIds.includes(a.id),
  );

  return (
    <div className="space-y-4">
      {/* ⛳ THE RAIL FIRST, because it decides what the rest of this step even
          contains: the account list below is the accounts of THIS rail. */}
      {railControl}
      {/* The campaign picker used to live here. It is step ① now (owner,
          2026-08-02) — by the time this screen renders the flow is already
          scoped, so this step is purely "which accounts". */}
      {accounts.length === 0 ? (
        <div className="rounded-xl border border-dashed border-themed px-4 py-8 text-center">
          <p className="text-body-sm text-themed-muted">
            {/* ⛳ "NO DEAL PICKED" IS A DIFFERENT FACT from "no accounts", and
                the fix is different too, so it gets its own sentence and no
                Connect button. Offering "Connect an account" to someone whose
                real problem is an unset deal is a false affordance. */}
            {emptyNote
              ? emptyNote
              : staleAccounts.length > 0
                ? staleAccounts.length === 1
                  ? "This UGC deal's account needs to be reconnected before Ripple can publish to it."
                  : `All ${staleAccounts.length} accounts on this UGC deal need to be reconnected before Ripple can publish to them.`
                : hasCampaigns
                  ? "No live accounts on this UGC deal yet."
                  : "Create a UGC deal first, then connect an account to it."}
          </p>
          {/* Connecting an account IS the fix in both branches now: the
              campaign is chosen before this screen exists, so the old
              "pick a campaign above" case — where offering a connect would
              have been a false affordance (§2.1) — can no longer occur. */}
          {(!emptyNote || emptyNoteConnect) && (
            <Button
              type="button"
              variant="secondary"
              size="sm"
              className="mt-3"
              onClick={onConnectAccounts}
            >
              {staleAccounts.length > 0 ? "Reconnect" : "Connect an account"}
            </Button>
          )}
        </div>
      ) : (
        /* ⛳ GROUPED BY UGC DEAL — owner: *"sort these better by ugc deal"*.
           The deal is a heading, not a subtitle repeated on every row. At ONE
           group the heading says nothing the step does not already imply, so
           it is dropped and this renders as the flat list it always was. */
        <div className="space-y-4">
          {groups.map((group) => (
            <div key={group.id || "no-deal"} className="space-y-2">
              {groups.length > 1 && (
                <p
                  data-testid={`composer-account-group-${group.id || "none"}`}
                  className="px-1 font-mono text-micro uppercase text-themed-dim"
                >
                  {group.name ?? "No UGC deal"}
                </p>
              )}
              {group.accounts.map((a) => {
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
                    : "border-themed bg-[var(--surface-secondary)] hover:bg-[var(--surface-hover)]"
                }`}
              >
                <PlatformGlyph platform={a.platform} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-body-sm font-medium text-themed">
                    {formatHandle(a.username)}
                  </span>
                  {/* ⚠️ NO DEAL ON THE ROW ANY MORE — it is the heading above.
                      Printing it on every row was the thing that made the list
                      hard to read in the first place. */}
                  <span className="block truncate text-caption capitalize text-themed-dim">
                    {a.platform.toLowerCase()}
                  </span>
                </span>
                {boosted && isFreeBoostedPlatform(a.platform) && (
                  <span
                    data-testid="composer-free-badge"
                    title="No credits"
                    className="shrink-0 rounded-full border border-[var(--color-success)] px-2 py-0.5 text-caption font-medium text-[var(--color-success)]"
                  >
                    Free
                  </span>
                )}
                {selected && (
                  <Check className="h-4 w-4 shrink-0 text-[var(--color-primary)]" />
                )}
              </button>
            );
              })}
              {boosted && group.accounts.filter(a => a.platform.toUpperCase() === "INSTAGRAM" && accountIds.includes(a.id) && a.swelloInstagramAvailable === true && a.swelloFacebookCrosspostAvailable === true).map(a => {
                const selected = previewsFacebookCrosspost(facebookByAccount[a.id], a);
                return <button
                  key={`facebook-via-${a.id}`}
                  type="button"
                  onClick={() => onFacebook?.(a.id, facebookChoice(!selected, a))}
                  aria-pressed={selected}
                  aria-label={`Facebook cross-post via ${formatHandle(a.username)}`}
                  className={`flex w-full items-center gap-3 rounded-xl border px-4 py-3 text-left transition-all ${selected ? "border-[var(--color-primary)] bg-[color-mix(in_srgb,var(--color-primary)_10%,transparent)]" : "border-themed bg-[var(--surface-secondary)] hover:bg-[var(--surface-hover)]"}`}
                >
                  <PlatformGlyph platform="FACEBOOK" />
                  <span className="min-w-0 flex-1"><span className="block text-body-sm font-medium text-themed">Facebook</span><span className="block truncate text-caption text-themed-dim">Cross-posted via Instagram · {formatHandle(a.username)}</span></span>
                  {selected && <Check className="h-4 w-4 shrink-0 text-[var(--color-primary)]" />}
                </button>;
              })}
            </div>
          ))}
        </div>
      )}

      {/* Dead accounts, shown rather than hidden. Disabled, so they cannot
          become a publishing target, but named — "my account disappeared" is
          a worse failure than "my account says why it is unavailable". */}
      {accounts.length > 0 && staleAccounts.length > 0 && (
        <div className="space-y-2">
          {staleAccounts.map((a) => (
            <div
              key={a.id}
              data-testid="composer-stale-account"
              aria-disabled
              className="flex w-full items-center gap-3 rounded-xl border border-dashed border-themed px-4 py-3 text-left opacity-60"
            >
              <PlatformGlyph platform={a.platform} />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-body-sm font-medium text-themed">
                  {formatHandle(a.username)}
                </span>
                <span className="block text-caption text-themed-dim">
                  Needs reconnect before it can publish
                </span>
              </span>
            </div>
          ))}
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={onConnectAccounts}
          >
            Reconnect
          </Button>
        </div>
      )}

      {snapchatSelected && (
        <p
          role="note"
          data-testid="composer-snapchat-warning"
          className="rounded-xl border border-[var(--color-warning)] px-4 py-3 text-caption leading-relaxed text-themed"
        >
          {SNAPCHAT_WARNING}
        </p>
      )}

      {/* THE PRICE, UNDER THE THING THAT SETS IT. Rendered by the caller and
          only ever non-null on a partner-rail UGC Deal for a credit-metered
          plan; see components/credits/ActionCostNote.tsx. */}
      {costNote}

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
            className="flex w-full items-center gap-2 rounded-xl px-4 py-3 text-left text-body-sm font-medium text-themed transition-colors hover:bg-[var(--surface-hover)]"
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
                boosted ? <div key={a.id}><SwelloTikTokSettings accountId={a.id} username={a.username} checked={swelloDefaultsByAccount[a.id] === true} onChange={checked => onSwelloConsent?.(a.id, checked)} soundUrl={swelloSoundByAccount[a.id] ?? ""} onSoundUrlChange={value => onSwelloSound?.(a.id, value)} disabled={!a.swelloTikTokDefaultsAvailable} />{!a.swelloTikTokDefaultsAvailable && <p role="alert" className="text-xs text-themed-muted">{boostedUnavailableCopy(a.swelloLinkState)}</p>}</div> :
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
                boosted ? <div key={a.id}><SwelloYouTubeSettings accountId={a.id} username={a.username} title={resolveYouTube(a.id).title} checked={swelloDefaultsByAccount[a.id] === true} onTitleChange={title => setYoutubeByAccount(prev => ({ ...prev, [a.id]: { ...resolveYouTube(a.id), title } }))} onChange={checked => onSwelloConsent?.(a.id, checked)} disabled={!a.swelloYouTubeDefaultsAvailable} />{!a.swelloYouTubeDefaultsAvailable && <p role="alert" className="text-xs text-themed-muted">{boostedUnavailableCopy(a.swelloLinkState)}</p>}</div> :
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
              {instagramSelected
                .filter(() => boosted)
                .map(a => <SwelloInstagramSettings key={a.id} accountId={a.id} username={a.username} value={facebookByAccount[a.id] ?? null} defaultFacebook={a.boostedFacebookCrosspost === true} onChange={value => onFacebook?.(a.id, value)} available={a.swelloInstagramAvailable === true} facebookAvailable={a.swelloFacebookCrosspostAvailable === true} linkState={a.swelloLinkState} trialReelAvailable={a.swelloTrialReelAvailable === true} trialReel={trialReelByAccount[a.id] === true} onTrialReelChange={value => onTrialReel?.(a.id, value)} />)}
              {instagramSelected
                .filter((a) =>
                  shouldShowInstagramSettings(a.platform, { boosted }),
                )
                .map((a) => (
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
