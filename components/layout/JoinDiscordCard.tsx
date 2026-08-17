"use client";

import { useEffect, useState } from "react";
import { X } from "lucide-react";
import { DiscordIcon } from "@/components/ui/PlatformIcon";

const DISCORD_INVITE_URL = "https://discord.gg/KCC4QztBh";

// `ripple:` prefix matches the repo's other localStorage keys (e.g.
// `ripple:sidebar-collapsed`, `ripple:roadmapCardDismissed:${id}`). This is
// a same-device INSTANT cache only — see DISMISS_KEY's role below.
const DISMISS_KEY = "ripple:joinDiscordDismissed";

/**
 * Join Discord — a general community invite pinned directly above the
 * account/profile footer. Shown for every role and org kind (brand,
 * community, creator) since it is a shared community invite, not
 * plan/role-gated content. Purple → indigo gradient card with a large,
 * faded Discord mark clipped on the right (matches the sidebar's other
 * footer CTA cards for spacing/rounding).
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
      .then((data: { joinDiscordDismissed?: boolean } | null) => {
        if (cancelled) return;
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
    <div className="mx-4 mb-3">
      <a
        href={DISCORD_INVITE_URL}
        target="_blank"
        rel="noopener noreferrer"
        aria-label="Join our Discord community"
        onClick={persistDismiss}
        className="group relative flex h-14 items-center overflow-hidden rounded-xl bg-gradient-to-br from-[#5865F2] to-[#4338CA] px-3.5 shadow-sm transition-all duration-150 hover:-translate-y-0.5 hover:brightness-110 hover:shadow-md active:translate-y-0 active:scale-[0.98]"
      >
        <DiscordIcon
          className="pointer-events-none absolute -right-4 top-1/2 h-20 w-20 -translate-y-1/2 text-[var(--accent-fill-label)] opacity-[0.14] transition-opacity duration-150 group-hover:opacity-[0.2]"
        />
        <div className="relative z-10 flex items-center gap-2">
          <DiscordIcon className="h-4 w-4 shrink-0 text-[var(--accent-fill-label)]" />
          <span className="text-xs font-bold text-[var(--accent-fill-label)]">Join Discord</span>
        </div>
        <button
          type="button"
          onClick={dismiss}
          aria-label="Dismiss Join Discord"
          className="absolute right-1.5 top-1.5 z-20 flex h-6 w-6 items-center justify-center rounded-full text-[var(--accent-fill-label)]/60 transition-colors hover:text-[var(--accent-fill-label)] focus:outline-none focus:ring-2 focus:ring-[color-mix(in_srgb,var(--accent-fill-label)_70%,transparent)] focus-visible:ring-2"
        >
          <X className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
      </a>
    </div>
  );
}
