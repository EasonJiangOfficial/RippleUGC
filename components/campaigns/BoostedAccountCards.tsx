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
 *   1. STRUCTURE — the edge and the square corners, which survive greyscale.
 *   2. WORDS — "Book meeting" and the per-card "A Ripple partner connects
 *      this" line, which a screen reader gets.
 *   3. COLOUR last.
 *
 * ⛔ THIS IS PRESENTATION OVER AN EXISTING REFUSAL, NEVER A NEW WRITE PATH.
 * There is no connect button, no disconnect button and no form here, because
 * `refuseAdminControlledCampaignWrite` (lib/connected-account/campaign-bind-
 * guard.ts) already refuses a creator attaching or removing an account on an
 * admin-controlled deal. This component only stops the UI from offering an
 * action the server would refuse.
 *
 * ⛔ NO DEAD LINK. When `SiteSettings.partnerCallBookingUrl` is unset the gate
 * is ABSENT, not "blocked pending config" (see lib/creator/partner-call.ts) —
 * so the card renders without a booking action rather than with a link to
 * nowhere.
 */

import { useEffect, useState } from "react";
import { Instagram, Youtube, CalendarClock } from "lucide-react";

import { BoostedMark } from "@/components/posts/BoostedMark";
import { TikTokIcon, FacebookIcon } from "@/components/ui/PlatformIcon";
import { PENDING_BOOST_NOTE } from "@/lib/creator/partner-call";
import { formatHandle } from "@/lib/platform-display";

export interface BoostedRailAccount {
  readonly platform: string;
  readonly username: string;
}

/**
 * The four platforms this rail covers, in the same order the self-serve grid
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
}

export function BoostedAccountCards({ accounts, pending }: BoostedAccountCardsProps) {
  // Self-contained, exactly like the wizard's StepPartnerCall step: the deal
  // page has no reason to learn about site settings, and this endpoint answers
  // for the session user with no campaign id.
  const [bookingUrl, setBookingUrl] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const res = await fetch("/api/creator/partner-call", { cache: "no-store" });
        if (!res.ok) return;
        const body = (await res.json()) as { bookingUrl?: string | null };
        if (!cancelled) setBookingUrl(body.bookingUrl ?? null);
      } catch {
        // No URL ⇒ no booking action. Never a dead link, never an error state:
        // the cards are still the truth about how this deal is run.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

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
              className="flex flex-col gap-3 border border-[color-mix(in_srgb,var(--color-primary)_30%,transparent)] border-l-[3px] border-l-[var(--color-primary)] bg-[color-mix(in_srgb,var(--color-primary)_5%,transparent)] p-5"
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

              {attached.length > 0 ? (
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
                <p className="text-body-sm text-themed-muted">
                  A Ripple partner connects your {label} account on the call.
                </p>
              )}

              {bookingUrl && (
                <a
                  href={bookingUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  data-testid={`boosted-account-book-${key.toLowerCase()}`}
                  className="inline-flex h-9 w-fit items-center gap-1.5 border border-[var(--color-primary)] px-3.5 text-control font-medium text-[var(--color-primary)] transition-colors duration-state ease-state hover:bg-[color-mix(in_srgb,var(--color-primary)_12%,transparent)]"
                >
                  <CalendarClock className="h-4 w-4" aria-hidden="true" />
                  Book meeting
                </a>
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
}
