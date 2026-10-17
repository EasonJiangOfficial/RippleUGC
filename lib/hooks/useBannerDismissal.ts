"use client";

import { useCallback, useEffect, useState } from "react";

/**
 * Remembers that an app-shell banner was dismissed. Dismissal is PERMANENT and
 * PER USER: once the creator hits the X, that banner never comes back for them
 * — on that browser, on their phone, on any browser they sign into.
 *
 * WHY THIS EXISTS: every dismissible shell banner used to hold `dismissed` in
 * plain component state, so the X hid the row only until the next remount — a
 * reload, a route change that remounted the shell, a new tab. Owner: "if I
 * exit from an announcment it should not come back", and, on the reconnect
 * notice specifically, "even the reconnect banner if I hit x it shouldnt show
 * up for me again". One rule for every banner: gone means gone.
 *
 * ⚠️ NO CONDITION SIGNATURE, NO TTL, ON PURPOSE. An earlier draft brought the
 * reconnect notice back when a different account broke, and after 24h while
 * the same one was still dead. The owner heard that argument (a permanently
 * hidden reconnect notice can mean a creator never reconnects and their posts
 * stop) and ruled against it. Do not reintroduce a return condition here
 * without the owner asking for one.
 *
 * ⚠️ THIS IS PRESENTATION ONLY. It hides a row. It never touches the
 * predicate that decides whether the underlying condition is true, and in
 * particular nothing about `NON_ADMIN_PROVIDER` or account health changes —
 * the creator simply stops being told about it in this one place.
 *
 * PERSISTENCE IS TWO-LAYER, copied from components/layout/JoinDiscordCard —
 * the house pattern for exactly this:
 *  1. A `User` boolean column (`postingPausedBannerDismissed` /
 *     `reconnectBannerDismissed`) read through GET /api/user/profile and
 *     written through PATCH /api/user/profile. THE SOURCE OF TRUTH — it is
 *     what makes the dismissal follow the user to another device.
 *  2. `localStorage[storageKey]` — a same-device echo, so the X feels instant
 *     and a returning user does not wait on a round trip.
 *     Pass null for authenticated profile-only persistence with no browser
 *     cache. In that mode a failed PATCH only hides this mounted notice.
 *
 * RECONCILE RULE, both directions, deliberately asymmetric:
 *  - local says dismissed, server does not → STAY DISMISSED, no fetch. The
 *    local echo can only ever hide, never re-show. (This is the dropped-PATCH
 *    case; the flag is write-once-true, so the worst outcome is that one
 *    device's dismissal never reached the column.)
 *  - server says dismissed, local does not → hide, and write the local echo so
 *    the next mount on this device needs no fetch. This is the whole point:
 *    the new browser.
 *  - neither, or the fetch fails → SHOW. A notice we cannot prove was
 *    dismissed is safer shown than hidden.
 * Nothing here ever un-dismisses; the column is only ever set to true.
 *
 * The PATCH is fire-and-forget (the onboarding-complete flag's philosophy): a
 * dropped write never blocks or reverts the dismissal the user just made.
 *
 * The read happens in an effect, never during render, so the server and the
 * first client render agree (the house pattern — see useSidebarCollapse).
 *
 * `active` is whether the banner's underlying condition is true at all —
 * posting actually paused, accounts actually stale. Hooks cannot be called
 * conditionally, so without it every page load would spend a profile GET per
 * banner deciding whether to hide a row that was never going to render. It
 * gates the network only; it is not a dismissal state and it never touches the
 * health predicate that produced it.
 */
type BannerField =
  | "postingPausedBannerDismissed"
  | "reconnectBannerDismissed"
  | "platformDegradedBannerDismissed"
  | "tiktokBusinessBannerDismissed"
  | "v2LaunchBannerDismissed"
  | "discordLinkDeadlineBannerDismissed"
  | "discordRejoinBannerDismissed"
  | "youtubeDirectBannerDismissed";

export function useBannerDismissal(
  // Null uses only the authenticated profile; never a cross-user browser cache.
  storageKey: string | null,
  profileField: BannerField,
  active: boolean,
): {
  dismissed: boolean;
  dismiss: () => void;
} {
  const [dismissed, setDismissed] = useState(false);

  useEffect(() => {
    if (!active) return;
    if (typeof window === "undefined") return;
    let cached = false;
    try {
      cached = storageKey !== null && window.localStorage.getItem(storageKey) === "1";
    } catch {
      // localStorage unavailable — fall through to the server check.
    }
    if (cached) {
      setDismissed(true);
      return;
    }

    // Not dismissed on THIS device — ask the column, which may have been set
    // from another one.
    let cancelled = false;
    fetch("/api/user/profile")
      .then((res) => (res.ok ? res.json() : null))
      .then((data: Partial<Record<BannerField, boolean>> | null) => {
        if (cancelled || !data?.[profileField]) return;
        setDismissed(true);
        try {
          if (storageKey !== null) window.localStorage.setItem(storageKey, "1");
        } catch {
          // best-effort echo only — the column is what matters
        }
      })
      .catch(() => {
        // Network/auth hiccup — fail open and show the banner.
      });

    return () => {
      cancelled = true;
    };
  }, [storageKey, profileField, active]);

  const dismiss = useCallback(() => {
    setDismissed(true);
    if (typeof window === "undefined") return;
    try {
      if (storageKey !== null) window.localStorage.setItem(storageKey, "1");
    } catch {
      // Private mode / quota — the PATCH below still makes it permanent
      // cross-device; this device just loses the instant-echo fast path.
    }
    fetch("/api/user/profile", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ [profileField]: true }),
    }).catch(() => {
      // Best-effort — the banner still stays hidden on this device.
    });
  }, [storageKey, profileField]);

  return { dismissed, dismiss };
}
