"use client";

import { DEFAULT_DISCORD_COMMUNITY_INVITE_URL } from "@/lib/discord/community-config";
import { useEffect, useState } from "react";
import { X } from "lucide-react";
import { DiscordIcon } from "@/components/ui/PlatformIcon";

// ⚠️ IMPORTED, NOT RE-TYPED (2026-08-14). This was a second hardcoded copy
// of the same invite string. The values happened to agree, and nothing
// asserted that they did, so an operator rotating the invite through
// DISCORD_COMMUNITY_INVITE_URL would have silently desynced this card from
// every gate in the app. lib/discord/community-config.ts is the one source
// of truth.
//
// DEFAULT is the first-paint FALLBACK only. The live value is
// `discordCommunityInviteUrl()` on the server. This card cannot call that
// (client, no process.env). GET /api/user/profile already runs before the
// card is shown (dismiss reconciliation), and now carries the accessor's
// answer, so a rotation reaches the sidebar without a redeploy. A missing
// or malformed field keeps the fallback; it never invents a third literal.
//
// Exported because components/settings/DiscordConnectionCard renders the same
// invite.
export const DISCORD_INVITE_URL = DEFAULT_DISCORD_COMMUNITY_INVITE_URL;

function inviteFromProfile(value: unknown): string | null {
  if (typeof value !== "string") return null;
  if (!value.startsWith("https://discord.gg/")) return null;
  return value;
}

// `ripple:` prefix matches the repo's other localStorage keys (e.g.
// `ripple:sidebar-collapsed`, `ripple:roadmapCardDismissed:${id}`). This is
// a same-device INSTANT cache only — see DISMISS_KEY's role below.
const DISMISS_KEY = "ripple:joinDiscordDismissed";

/**
 * Join Discord — a general community invite pinned directly above the
 * account/profile footer. Shown for every role and org kind (brand,
 * community, creator) since it is a shared community invite, not
 * plan/role-gated content. Rendered in the V2.1 footer-card idiom — hairline
 * frame, Discord's brand colour as the inset accent edge, and the 16px Discord
 * glyph beside the label. The large faded mark it used to carry on the right is
 * gone: at this card height an 8%-opacity logo read as a smudge behind the
 * dismiss control, and spec §8 keeps no ornament that carries no information.
 *
 * Dismissible, PERMANENTLY (owner directive 2026-07-23): both the X and
 * following the "Join Discord" CTA itself hide the card for good, on every
 * device — never re-shown once either happens.
 *
 * Persistence is two-layer:
 *  1. `User.joinDiscordDismissed` (prisma/schema.prisma) via PATCH/GET
 *     /api/user/profile — the SOURCE OF TRUTH, so dismissing on one device
 *     (or phone-joining Discord from a push notification) sticks on every
 *     other device/browser the same account logs into. Written best-effort,
 *     fire-and-forget: mirrors the onboarding-complete flag's philosophy
 *     (app/api/user/onboarding-complete/route.ts) — a dropped PATCH just
 *     means the NEXT mount re-checks the server and, worst case, shows the
 *     card once more; it never blocks or reverts the current dismissal.
 *  2. `ripple:joinDiscordDismissed` in localStorage — a same-device cache so
 *     a user who already dismissed doesn't wait on a network round trip (or
 *     lose the dismissal) before the card disappears. SSR-safe (state starts
 *     `null` so server and first client render agree, mirroring
 *     RoadmapNextUpCard's dismiss pattern), and any storage access is
 *     try/caught for Safari private mode.
 *
 * On mount: an already-dismissed-on-this-device cache hides the card
 * immediately with no fetch. Otherwise we ask the server once — it may have
 * been dismissed on a DIFFERENT device — and fail OPEN (show the card) if
 * that fetch errors, matching the pre-existing "storage unavailable → just
 * show the card" fallback.
 */
export function JoinDiscordCard() {
  const [dismissed, setDismissed] = useState<boolean | null>(null);
  const [inviteUrl, setInviteUrl] = useState(DISCORD_INVITE_URL);

  useEffect(() => {
    let cachedDismissed = false;
    try {
      cachedDismissed = window.localStorage.getItem(DISMISS_KEY) !== null;
    } catch {
      cachedDismissed = false; // localStorage unavailable — fall through to the server check
    }

    if (cachedDismissed) {
      setDismissed(true);
      return;
    }

    // Not dismissed on THIS device — reconcile with the server in case it
    // was dismissed elsewhere (another device, or the CTA from a different
    // session).
    let cancelled = false;
    fetch("/api/user/profile")
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { joinDiscordDismissed?: boolean; discordCommunityInviteUrl?: unknown } | null) => {
        if (cancelled) return;
        const liveInvite = inviteFromProfile(data?.discordCommunityInviteUrl);
        if (liveInvite !== null) setInviteUrl(liveInvite);
        if (data?.joinDiscordDismissed) {
          setDismissed(true);
          try {
            window.localStorage.setItem(DISMISS_KEY, "1");
          } catch {
            // best-effort cache only — the server flag is what matters
          }
        } else {
          setDismissed(false);
        }
      })
      .catch(() => {
        if (!cancelled) setDismissed(false); // network/auth hiccup — fail open, show the card
      });

    return () => {
      cancelled = true;
    };
  }, []);

  if (dismissed !== false) return null; // dismissed, or check not run yet

  /** Shared dismiss side effects for both the X and the CTA itself. */
  const persistDismiss = () => {
    setDismissed(true);
    try {
      window.localStorage.setItem(DISMISS_KEY, "1");
    } catch {
      // localStorage unavailable — the PATCH below still makes it permanent
      // cross-device; this device just loses the instant-cache fast path.
    }
    fetch("/api/user/profile", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ joinDiscordDismissed: true }),
    }).catch(() => {
      // Best-effort — if this drops, the card still stays hidden on THIS
      // device (localStorage above) for the rest of this browser's life;
      // the next mount's GET simply re-attempts the server reconciliation.
    });
  };

  const dismiss = (e: React.MouseEvent<HTMLButtonElement>) => {
    // The X sits inside the <a> — stop it from bubbling into the anchor's
    // click (which would navigate to Discord) and prevent the default
    // anchor navigation as a second layer of defense.
    e.preventDefault();
    e.stopPropagation();
    persistDismiss();
  };

  return (
    <div className="mx-3 mb-3">
      {/* ═══ V2.1 TREATMENT, DISCORD'S BRAND COLOUR ═══════════════════════
          This was a rounded, blurple-to-indigo GRADIENT card with a drop
          shadow, a hover lift, a brightness bump and a press-scale. Every one
          of those is off-language: the redesign's radius vocabulary is 12/6/4/pill, it uses no gradients,
          and expresses depth structurally: "a hairline frame plus a 2px inset
          accent edge — never a tinted pill, never a shadow" (the PlanNote idiom
          in Sidebar.tsx, which this now matches). In dark mode the gradient was
          also the single highest-chroma object on the page, pulling the eye away
          from the nav it sits under.

          Class-shaped literals are kept OUT of this comment deliberately:
          Tailwind's scanner reads the raw file, so naming a retired utility
          here would emit it back into the bundle — the same rule the sidebar's
          PlanNote docblock states.

          What is KEPT is `#5865F2` itself. Platform brand colours are
          deliberately frozen (same rule that keeps YouTube red out of
          `--color-danger`) — a Discord CTA should read as Discord. It moves
          from a full-bleed fill to the accent edge and the mark, so the brand
          survives at a weight appropriate to a footer CTA. */}
      <a
        href={inviteUrl}
        target="_blank"
        rel="noopener noreferrer"
        aria-label="Join our Discord community"
        onClick={persistDismiss}
        className="group relative flex h-12 items-center overflow-hidden rounded-xl border border-[var(--hairline)] bg-[var(--surface-secondary)] px-3 shadow-[inset_2px_0_0_#5865F2] transition-colors duration-state ease-state hover:bg-[var(--surface-hover)]"
      >
        <div className="relative z-10 flex items-center gap-2">
          <DiscordIcon className="h-4 w-4 shrink-0 text-[#5865F2]" />
          <span className="text-control font-medium text-themed">Join Discord</span>
        </div>
        <button
          type="button"
          onClick={dismiss}
          aria-label="Dismiss Join Discord"
          className="absolute right-1 top-1 z-20 flex h-6 w-6 items-center justify-center rounded-md text-themed-dim transition-colors duration-state ease-state hover:text-themed focus:outline-none focus:ring-2 focus:ring-[var(--ring)] focus-visible:ring-2"
        >
          <X className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
      </a>
    </div>
  );
}
