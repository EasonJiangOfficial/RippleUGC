"use client";

/**
 * BoostedAccountCards — the social connection section of a UGC Deal that runs
 * on the PARTNER RAIL (live BOOSTED, or boost-requested and waiting for the
 * call).
 *
 * ═══ WHAT THIS REPLACED, AND WHY THAT WAS WRONG ════════════════════════════
 * The deal page used to swap the whole four-card connect grid for ONE sentence
 * the moment a deal was boosted with no accounts attached. Owner, 2026-08-27,
 * twice: *"the social media connection on the page should show book meeting on
 * each social media platform card"* and *"the social media platform cards
 * sohuld be there"*. A single banner deletes the only place that tells a
 * creator which four platforms this rail even covers, and it makes the boosted
 * deal look like a page that failed to load rather than a different product.
 *
 * ═══ AND IT MUST NOT LOOK LIKE THE SELF-SERVE GRID ═════════════════════════
 * Owner, same day: *"but it shoudl be different looking for boosted"*. A card
 * that is pixel-identical to the normal one but whose button says something
 * else reads as a broken Connect button. So the treatment is the product's
 * EXISTING boosted vocabulary rather than a new one — the same recipe as
 * `BoostedRailNote` (components/posts/BoostedMark.tsx): a hard Klein edge, a
 * Klein-tinted ground, radius 0, and the shared {@link BoostedMark}. Three
 * redundant channels again, none load-bearing alone:
 *   1. STRUCTURE — the edge and the square corners, which survive greyscale,
 *      plus the dashed slot where a not-yet-connected handle will go.
 *   2. WORDS — "Partner run" and the per-card "A Ripple partner connects your
 *      <platform> account on the setup call" line, which a screen reader gets.
 *   3. COLOUR last.
 *
 * ═══ ⛳ 2026-09-01: THE PER-CARD BUTTON IS GONE. ONE PER DEAL, NOT ONE PER ══
 * ═══ PLATFORM. ════════════════════════════════════════════════════════════
 * Owner, 2026-09-01, twice, on a screenshot of this section:
 *   · *"book meeting button should only appear on social media platforms with
 *     nothing connected to boosted"*
 *   · *"combine these sections, dont mention credit balance also move book
 *     meeting button to only one place on the card"*
 * The second supersedes the first, and one deal-level button satisfies both
 * while being simpler than a per-platform rule.
 *
 * WHY 2026-08-27's REASONING NO LONGER APPLIES. That instruction — *"the
 * social media connection on the page should show book meeting on each social
 * media platform card"* — was written when this section stood ALONE, several
 * screens below the fulfilment summary, so a card with no action on it looked
 * like a dead end. It no longer stands alone: the deal page now renders the
 * fulfilment summary and these cards inside ONE card (app/campaigns/[id]/
 * page.tsx), so "Book the setup call" is already on screen, roughly 100px
 * above the grid. Repeating it four more times was five buttons for one
 * meeting, three of them on platforms already connected and needing no call
 * at all.
 *
 * ⛔ SO THIS COMPONENT NOW HAS NO BOOKING ACTION AND NO NETWORK CALL. It used
 * to fetch `/api/creator/partner-call` itself purely to source that per-card
 * href; with the button gone the fetch went with it. The deal-level button
 * gets its URL from `partnerCallBookingUrl` on the boost preview that
 * `BoostCampaignPanel` already loads, so nothing re-fetches it.
 *
 * ⛔ AND THE BUTTON'S MEANING STAYED BEHIND. A platform with nothing attached
 * keeps its own sentence, and gets a DASHED empty slot where the connected
 * cards show a handle — so "the partner has not done this one yet" is carried
 * by structure and by words, exactly as the button used to carry it, without
 * offering a fifth way to book the same call.
 *
 * ⛳ ONE SWITCH, 2026-10-12: "Cross-post to Facebook" on the Facebook card. It is
 * the deal's own setting (Campaign.boostedFacebookCrosspost, ON by default),
 * so it is the creator's to change. The write goes through
 * `onFacebookCrosspostChange`: the deal page PATCHes /api/campaigns/[id]; this
 * component still makes no network call. ON is a saved choice even before the
 * Facebook Page is linked; the per-Instagram-row line says where posts go.
 * Attach and detach are still refused.
 *
 * ⛔ THIS IS PRESENTATION OVER AN EXISTING REFUSAL, NEVER A NEW WRITE PATH FOR
 * ACCOUNTS. There is no connect button, no disconnect button and no form here, because
 * `refuseAdminControlledCampaignWrite` (lib/connected-account/campaign-bind-
 * guard.ts) already refuses a creator attaching or removing an account on an
 * admin-controlled deal. This component only stops the UI from offering an
 * action the server would refuse.
 */

import { Instagram, Youtube } from "lucide-react";

import { BoostedMark } from "@/components/posts/BoostedMark";
import { Switch } from "@/components/shadcn/switch";
import { TikTokIcon, FacebookIcon, SnapchatIcon } from "@/components/ui/PlatformIcon";
import { PENDING_BOOST_NOTE } from "@/lib/creator/partner-call";
import { formatHandle } from "@/lib/platform-display";

export interface BoostedRailAccount {
  readonly platform: string;
  readonly username: string;
  readonly swelloFacebookLinked?: boolean | null;
}

/**
 * The five platforms this rail covers, in the same order the self-serve grid
 * lists them so the two do not read as different products.
 *
 * `tint` is the platform's own token, exactly as the self-serve cards use it:
 * brand colour belongs to the GLYPH. The card's Klein treatment carries
 * "boosted"; the glyph keeps carrying "which platform".
 */
const PARTNER_RAIL_PLATFORMS = [
  { key: "INSTAGRAM", label: "Instagram", tint: "var(--color-instagram)", Icon: Instagram },
  { key: "TIKTOK", label: "TikTok", tint: "var(--color-tiktok)", Icon: TikTokIcon },
  { key: "YOUTUBE", label: "YouTube", tint: "var(--chart-youtube)", Icon: Youtube },
  { key: "FACEBOOK", label: "Facebook", tint: "var(--chart-facebook)", Icon: FacebookIcon },
  // Boosted-only (D1). Always shown, like the other four (owner 2026-10-19:
  // a hidden card tells a creator nothing about how Snapchat gets connected).
  { key: "SNAPCHAT", label: "Snapchat", tint: "currentColor", Icon: SnapchatIcon },
] as const;

export interface BoostedAccountCardsProps {
  /** Everything already attached to this deal, from any platform. */
  readonly accounts: readonly BoostedRailAccount[];
  /**
   * True while the deal is boost-REQUESTED rather than live BOOSTED — nothing
   * has been charged yet. It changes one sentence, never the structure: the
   * cards are identical either way because the creator's job is identical
   * either way (book the call, the partner does the rest).
   */
  readonly pending: boolean;
  /** The deal's Facebook cross-post setting (Campaign.boostedFacebookCrosspost). */
  readonly facebookCrosspost: boolean;
  /**
   * Set = the switch renders (also with no Instagram account yet). The page
   * owns the PATCH; this component stays fetch-free.
   */
  readonly onFacebookCrosspostChange?: (next: boolean) => void;
  /** True while the PATCH is in flight: the switch locks, it never flips early. */
  readonly savingFacebookCrosspost?: boolean;
}

/** One Instagram row's Facebook line. ON is a saved choice; the link gate is applied per post. */
function facebookStatusLine(on: boolean, linked: boolean | null | undefined): string {
  if (!on) return "Off. Boosted posts go to Instagram only.";
  if (linked === true) return "Cross-posting to Facebook";
  if (linked === false) return "On, but no Facebook Page is linked yet. Posts go to Instagram only until a Ripple partner links it.";
  return "On. We are still confirming the Facebook Page link. Posts go to Instagram only until then.";
}

export function BoostedAccountCards({
  accounts,
  pending,
  facebookCrosspost,
  onFacebookCrosspostChange,
  savingFacebookCrosspost = false,
}: BoostedAccountCardsProps) {
  const instagram = accounts.filter((a) => a.platform.toUpperCase() === "INSTAGRAM");
  // ⛔ No fetch. This is a pure read of what the partner has
  // attached so far; the one booking action on the deal lives in
  // `BoostCampaignPanel`, directly above this grid in the same card.
  return (
    <section
      data-tutorial="campaign-accounts"
      data-testid="boosted-accounts-cards"
      className="space-y-3"
    >
      {/* The strip that says "this whole section is a different kind of
          screen" — same recipe as BoostedRailNote, so the deal page and the
          planner slideout speak with one voice. */}
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 border-l-[3px] border-[var(--color-primary)] bg-[color-mix(in_srgb,var(--color-primary)_8%,transparent)] px-3 py-2">
        <BoostedMark className="shrink-0" />
        <p className="min-w-0 text-body-sm text-themed">
          {pending
            ? PENDING_BOOST_NOTE
            : "A Ripple partner runs this UGC Deal's accounts. They connect them on your call, so there is nothing to connect here."}
        </p>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        {PARTNER_RAIL_PLATFORMS.map(({ key, label, tint, Icon }) => {
          const attached = accounts.filter(
            (a) => a.platform.toUpperCase() === key,
          );
          return (
            <div
              key={key}
              data-testid={`boosted-account-card-${key.toLowerCase()}`}
              /* Radius 0 + a 3px Klein edge + a Klein ground. The self-serve
                 card is `rounded-xl`, neutral-bordered and untinted, so the
                 two cannot be mistaken for each other at a glance. */
              /* An odd last card (Snapchat, the fifth) spans the row, so it
                 never sits as a half-width orphan. */
              className="flex flex-col gap-3 sm:odd:last:col-span-2 border border-[color-mix(in_srgb,var(--color-primary)_30%,transparent)] border-l-[3px] border-l-[var(--color-primary)] bg-[color-mix(in_srgb,var(--color-primary)_5%,transparent)] p-5"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-3">
                  <div className="p-2 border border-themed">
                    <Icon className="w-4 h-4" style={{ color: tint }} />
                  </div>
                  <h3 className="text-[15px] font-medium tracking-[-0.011em] text-themed">
                    {label}
                  </h3>
                </div>
                <span className="text-micro font-mono font-semibold uppercase text-[var(--color-primary)]">
                  Partner run
                </span>
              </div>

              {key === "FACEBOOK" ? (
                <div className="space-y-2">
                  {onFacebookCrosspostChange && (
                    <label className="flex items-center justify-between gap-3 text-body-sm font-medium text-themed">
                      <span>Cross-post to Facebook</span>
                      <Switch
                        aria-label="Cross-post to Facebook"
                        aria-describedby="boosted-facebook-help"
                        checked={facebookCrosspost}
                        disabled={savingFacebookCrosspost}
                        onCheckedChange={(next) => onFacebookCrosspostChange(next === true)}
                        className="shrink-0"
                      />
                    </label>
                  )}
                  <p id="boosted-facebook-help" className="text-body-sm text-themed-muted">Boosted Instagram posts also go to the linked Facebook Page. A cross-posted post is charged as 2 platforms. Posts not sent yet use this setting, unless you changed it on the post.</p>
                  {instagram.map(a => (
                    <div key={a.username} className="border border-themed bg-[var(--surface-secondary)] px-3 py-2 text-body-sm text-themed break-words">
                      <p>{formatHandle(a.username)}</p>
                      <p data-testid="boosted-facebook-status" className="text-xs text-themed-muted">{facebookStatusLine(facebookCrosspost, a.swelloFacebookLinked)}</p>
                    </div>
                  ))}
                  {instagram.length === 0 && (
                    <p data-testid="boosted-account-empty-facebook" className="border border-dashed border-themed px-3 py-2 text-body-sm text-themed-muted">Instagram setup is needed. A Ripple partner can set up Facebook cross-posting on your call.</p>
                  )}
                  {attached.map(a => <p key={a.username} className="text-xs text-themed-muted break-words">Legacy Facebook handle: {formatHandle(a.username)}. This is not a separate Boosted connection.</p>)}
                </div>
              ) : attached.length > 0 ? (
                /* Read-only on purpose. The creator cannot detach a
                   partner-attached handle — the server refuses it — so no
                   trash button is offered. */
                <ul className="space-y-1.5">
                  {attached.map((a) => (
                    <li
                      key={`${a.platform}-${a.username}`}
                      className="border border-themed bg-[var(--surface-secondary)] px-3 py-2 text-body-sm text-themed"
                    >
                      {formatHandle(a.username)}
                    </li>
                  ))}
                </ul>
              ) : (
                /* ⛳ THE EMPTY SLOT IS THE STATE, now that the button is not.
                   Same box as the handle above it, dashed instead of solid, so
                   "this one is not connected yet" is legible in the STRUCTURE
                   and not only in the sentence — and the sentence still says
                   who does it and when. */
                <p
                  data-testid={`boosted-account-empty-${key.toLowerCase()}`}
                  className="border border-dashed border-themed px-3 py-2 text-body-sm text-themed-muted"
                >
                  Not connected yet. A Ripple partner connects your {label}{" "}
                  account on the setup call.
                </p>
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
}
