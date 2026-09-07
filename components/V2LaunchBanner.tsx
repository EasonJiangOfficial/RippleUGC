"use client";

/**
 * The in-app "Ripple V2 is now live" announcement.
 *
 * Owner's standing note, held until go-live: announce V2 in the app, and point
 * creators at their private Discord channel for support, with a link to it.
 *
 * ═══ IT IS AN ANNOUNCEMENT, NOT A WARNING ══════════════════════════════════
 * Tone `accent` on the `tint` plate, the same treatment
 * PlatformDegradedBanner and TikTokBusinessReconnectBanner use: this is news
 * about our own product, not a fault the creator has to go and fix. The
 * `warning` tone belongs to PostingPausedBanner and the Creator Catalyst row,
 * which report something that is actually wrong. A launch notice wearing the
 * warning colour reads as an outage.
 *
 * ═══ EVERYBODY GETS THE NEWS; ONLY SOME GET THE ROOM ═══════════════════════
 * ⚠️ `discordSupportChannelUrl` IS NULL FOR MOST CREATORS, and that is the
 * ordinary case, not an edge. The private room only exists once they have
 * linked Discord, joined the guild, AND the 10-minute provisioning sweep
 * (worker/discord-member-provision.ts) has reached them.
 *
 * So the ANNOUNCEMENT is unconditional (V2 is live for everyone, and hiding
 * the news from the majority who have no channel yet would be absurd), and the
 * SUPPORT SENTENCE adapts:
 *
 *   channel known → "message us in your private Discord channel", linking
 *                   straight into Discord. `discordChannelUrl` resolved it
 *                   server-side; this component never composes a URL, which is
 *                   how `discord.com/channels/null/null` gets shipped.
 *   no channel    → "connect Discord and we will open a private channel for
 *                   you", linking to /support.
 *
 * /support rather than a second copy of the decision tree, deliberately.
 * `resolveSupportDestination` (lib/discord/support-link.ts) already owns all
 * three not-yet-provisioned states — never linked, linked but not in the guild,
 * linked and waiting on the sweep — with the right button and the right
 * sentence for each. A banner row is one line of text; it cannot say three
 * different true things, and guessing one of them would be the fourth wrong
 * answer. It hands the creator to the page that knows.
 *
 * Neither branch ever promises a room the creator does not have.
 *
 * ═══ DISMISSAL IS PERMANENT AND CROSS-DEVICE ═══════════════════════════════
 * `useBannerDismissal` with its OWN column (`v2LaunchBannerDismissed`), not a
 * reuse of an existing flag: dismissal never expires, so folding this into
 * another banner's flag would hide the launch announcement from exactly the
 * creators who already dismissed an earlier notice. The column is the source of
 * truth and localStorage is only a same-device echo, which is the whole point
 * here: the owner opens this on more than one machine.
 *
 * ═══ THE STACK ═════════════════════════════════════════════════════════════
 * LAST in the app-shell stack (components/layout/AppLayout.tsx), below every
 * service and account notice. Order there is identity, then service state, then
 * account state, then announcements: a creator whose posting is paused or whose
 * TikTok is dead needs that row first, and this one still. All in flow, all
 * sharing BannerRow, so a second and third live row costs height rather than
 * hiding the one above it.
 *
 * ⚠️ NOT `collapsible`, AND IT IS THE ONLY ROW IN THE STACK THAT IS NOT.
 * Every sibling clamps its message to two lines below `sm` behind a More
 * toggle. Captured at 390px, that clamp ate this row down to "Have a look
 * around. If..." and put the Discord link, which is the ENTIRE POINT of the
 * announcement, behind a tap almost nobody makes. The row is not an
 * explanation with an optional action at the end; it is an action with one
 * sentence of context.
 *
 * The `action` slot is not the way out either, and ReconnectAccountsBanner
 * already proved it: a button there is `hidden sm:flex` precisely because at
 * 390px it starved that row's message down to "Rec y...". BannerRow's row does
 * not wrap.
 *
 * So the copy is short enough to wrap instead of clamp. At 390px this is three
 * lines, about 75px, and dropping the toggle gives the message back its width.
 * That is affordable because this row is LAST and DISMISSIBLE FOREVER: it can
 * never push a service notice off the screen, and a creator who is done with it
 * removes it for good.
 */

import { useEffect, useState } from "react";
import Link from "next/link";
import { Sparkles } from "lucide-react";
import { BannerRow } from "@/components/layout/BannerRow";
import { useBannerDismissal } from "@/lib/hooks/useBannerDismissal";

/** The same-device echo `useBannerDismissal` writes. Read here too, see below. */
const STORAGE_KEY = "ripple:bannerDismissed:v2Launch";

const LINK_CLASS =
  "rounded font-medium text-[var(--link)] underline underline-offset-2 transition-colors duration-state ease-state hover:text-[var(--color-primary-hover)]";

export function V2LaunchBanner() {
  const { dismissed, dismiss } = useBannerDismissal(
    STORAGE_KEY,
    "v2LaunchBannerDismissed",
    true,
  );
  const [channelUrl, setChannelUrl] = useState<string | null>(null);

  /**
   * Its own fetch rather than a prop threaded from the server layout, which is
   * the shape CommunityFundingBanner already uses: this row is mounted ABOVE
   * TrialGate on purpose, so it cannot read a provider that lives inside the
   * gates. Fails quiet: no channel resolved means the no-channel copy, which is
   * true for that creator either way.
   *
   * ⚠️ IT READS THE localStorage ECHO ITSELF, and `dismissed` is not enough on
   * its own. `useBannerDismissal` also learns the echo in an EFFECT (never
   * during render, so server and first client render agree), and both effects
   * run in the SAME commit: on the first pass `dismissed` is still false even
   * for a creator who dismissed this months ago. Without this check every one
   * of them pays a GET on every page load, forever, for a row that is never
   * drawn. The echo is only ever a fast path: an empty or unreadable one falls
   * through to the fetch, and the hook's own server reconcile is still what
   * makes the dismissal permanent.
   */
  useEffect(() => {
    if (dismissed) return;
    try {
      if (window.localStorage.getItem(STORAGE_KEY) === "1") return;
    } catch {
      // Private mode / quota: fall through and ask the server.
    }
    let cancelled = false;
    fetch("/api/user/profile")
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { discordSupportChannelUrl?: string | null } | null) => {
        if (cancelled) return;
        const url = data?.discordSupportChannelUrl;
        setChannelUrl(typeof url === "string" && url.length > 0 ? url : null);
      })
      .catch(() => {
        /* fail quiet: the no-channel copy is true for them too */
      });
    return () => {
      cancelled = true;
    };
  }, [dismissed]);

  if (dismissed) return null;

  return (
    <BannerRow
      tone="accent"
      centered
      emphasis="tint"
      icon={Sparkles}
      testId="v2-launch-banner"
      onDismiss={dismiss}
      dismissLabel="Dismiss the Ripple V2 announcement"
    >
      <span className="font-medium text-themed">Ripple V2 is now live.</span>{" "}
      Questions, or something not working?{" "}
      {channelUrl ? (
        <a
          href={channelUrl}
          target="_blank"
          rel="noopener noreferrer"
          className={LINK_CLASS}
        >
          Message us in your private Discord channel.
        </a>
      ) : (
        <>
          <Link href="/support" className={LINK_CLASS}>
            Connect Discord
          </Link>{" "}
          and we will open a private channel for you.
        </>
      )}
    </BannerRow>
  );
}
