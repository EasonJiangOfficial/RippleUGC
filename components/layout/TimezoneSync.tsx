"use client";

import { useEffect } from "react";

/**
 * Saves the browser's IANA time zone on User.timezone so the daily video
 * target reminders land at the creator's own 8 AM / 2 PM / 7 PM.
 *
 * One PATCH per browser per zone change: the last zone the server accepted is
 * kept in localStorage per user, so an unchanged zone sends nothing. Renders
 * nothing. The parent does not mount it while acting as someone else (that
 * PATCH would move the creator's reminders onto the admin's clock). In the
 * read-only modes (preview a role, student view) middleware 403s the PATCH;
 * the tab then stops asking until it is closed.
 *
 * ponytail: a zone saved from another device is not read back; each device
 * re-sends only when its own zone changes. Read GET /api/user/profile first
 * if that ever matters.
 */
const READ_ONLY_KEY = "ripple.tz.readonly";

export function TimezoneSync({ userId }: { userId: string }) {
  useEffect(() => {
    let zone: string;
    try {
      zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    } catch {
      return;
    }
    if (!zone) return;
    const key = `ripple.tz.${userId}`;
    try {
      if (localStorage.getItem(key) === zone) return;
      if (sessionStorage.getItem(READ_ONLY_KEY)) return;
    } catch {
      // Storage blocked: still send once per mount.
    }
    fetch("/api/user/profile", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ timezone: zone }),
    })
      .then((res) => {
        if (res?.status === 403) {
          try {
            sessionStorage.setItem(READ_ONLY_KEY, "1");
          } catch {
            // Not remembered; the next load asks again.
          }
        }
        if (!res?.ok) return;
        try {
          localStorage.setItem(key, zone);
        } catch {
          // Not remembered; the next load sends it again.
        }
      })
      .catch(() => {});
  }, [userId]);
  return null;
}
