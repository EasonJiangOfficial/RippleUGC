"use client";

import { useCallback, useEffect, useState } from "react";

/**
 * Remembers that an app-shell banner was dismissed. Dismissal is PERMANENT:
 * once the creator hits the X, that banner never comes back for them.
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
 * SCOPE TODAY: per browser (localStorage), which satisfies reload, route
 * change and new tab but NOT a different device. The owner's ruling is
 * per-USER, which needs a server column; the house pattern for exactly that
 * is `User.joinDiscordDismissed` + PATCH /api/user/profile, with localStorage
 * kept as the instant same-device cache (components/layout/JoinDiscordCard).
 * When that column is authorised, add the GET/PATCH round trip here and every
 * caller inherits it unchanged.
 *
 * The read happens in an effect, never during render, so the server and the
 * first client render agree (the house pattern — see useSidebarCollapse).
 */
export function useBannerDismissal(storageKey: string): {
  dismissed: boolean;
  dismiss: () => void;
} {
  const [dismissed, setDismissed] = useState(false);

  useEffect(() => {
    if (typeof window === "undefined") return;
    try {
      if (window.localStorage.getItem(storageKey) === "1") setDismissed(true);
    } catch {
      // localStorage unavailable — a notice we cannot prove was dismissed is
      // safer shown than hidden.
    }
  }, [storageKey]);

  const dismiss = useCallback(() => {
    setDismissed(true);
    if (typeof window === "undefined") return;
    try {
      window.localStorage.setItem(storageKey, "1");
    } catch {
      // Private mode / quota — honoured for this mount, but it will not
      // survive the reload until the server column lands.
    }
  }, [storageKey]);

  return { dismissed, dismiss };
}
