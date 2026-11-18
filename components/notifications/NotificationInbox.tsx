"use client";

import { useEffect, useState, useCallback, useRef } from "react";
import { usePathname, useRouter } from "next/navigation";
import { motion, AnimatePresence } from "framer-motion";
import { Bell, Check, ExternalLink } from "lucide-react";
import { timeAgo } from "@/lib/relative-time";
import { notificationSurfaceFor } from "@/lib/notifications/surface";
import { RippleLoader } from "@/components/shadcn/ripple-loader";
import { useEditorT } from "@/lib/i18n/useEditorLocale";
import type { Translator } from "@/lib/i18n/catalogue";
import { pollWhileVisible } from "@/lib/hooks/poll-while-visible";

interface NotificationItem {
  readonly id: string;
  readonly type: string;
  readonly title: string;
  readonly body: string;
  readonly linkUrl: string | null;
  readonly read: boolean;
  readonly createdAt: string;
}

const POLL_INTERVAL_MS = 30_000;
/**
 * A hidden tab still polls, 4x slower: the chime and the OS notification exist
 * for exactly the tab nobody is looking at. /api/notifications/count was the
 * most-requested path in production (2026-11-16 sample: 25% of requests).
 */
const HIDDEN_POLL_INTERVAL_MS = 120_000;

/**
 * Short two-tone chime via Web Audio (no asset). Best-effort: browsers may keep
 * audio suspended until the user has interacted with the page.
 */
function playChime() {
  try {
    const w = window as unknown as {
      AudioContext?: typeof AudioContext;
      webkitAudioContext?: typeof AudioContext;
    };
    const Ctx = w.AudioContext ?? w.webkitAudioContext;
    if (!Ctx) return;
    const ctx = new Ctx();
    const beep = (freq: number, start: number, dur: number) => {
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.type = "sine";
      o.frequency.value = freq;
      o.connect(g);
      g.connect(ctx.destination);
      const t = ctx.currentTime + start;
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(0.18, t + 0.015);
      g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      o.start(t);
      o.stop(t + dur);
    };
    beep(784, 0, 0.18); // G5
    beep(1047, 0.12, 0.22); // C6
    setTimeout(() => void ctx.close().catch(() => {}), 600);
  } catch {
    /* audio unavailable — ignore */
  }
}

/**
 * Fire an OS/browser notification for the newest item (only if the user granted
 * permission). Pulls the latest notification so the alert is specific — "Warm
 * up…", "Post published", "Post failed…".
 *
 * `t` is passed in rather than read here: this is not a component, so it
 * cannot call the hook. The title is a COUNTED PAIR picked by this call site
 * (see the "NO PLURAL ENGINE" note in lib/i18n/catalogue.ts). The BODY and the
 * specific title both come from the API and are never keyed.
 */
async function fireOsNotification(
  delta: number,
  t: Translator<"workspace">,
  surface: string,
) {
  try {
    if (typeof Notification === "undefined" || Notification.permission !== "granted") return;
    let title =
      delta > 1
        ? t("inbox.osTitle.many", { count: delta })
        : t("inbox.osTitle.one");
    let body = "";
    try {
      const res = await fetch(`/api/notifications?limit=1&surface=${surface}`);
      if (res.ok) {
        const list = await res.json();
        if (Array.isArray(list) && list[0]?.title) {
          title = list[0].title as string;
          body = (list[0].body as string) ?? "";
        }
      }
    } catch {
      /* keep the generic title */
    }
    new Notification(title, { body, icon: "/icon.png", tag: "rippleugc-notification" });
  } catch {
    /* ignore */
  }
}

export function NotificationInbox() {
  const router = useRouter();
  // WHICH HAT. The bell is mounted on every surface (creator/brand via
  // AppLayout, editor + VA via WorkspaceShell, admin inside both), and one
  // human can hold all of them — so the pathname, not the session, is what
  // says whose inbox this is. See lib/notifications/surface.ts.
  const surface = notificationSurfaceFor(usePathname());
  // Outside `EditorLocaleProvider` (every creator surface) this is the English
  // translator, so the creator-side copy is byte-identical to what it was.
  const t = useEditorT("workspace");
  const [open, setOpen] = useState(false);
  const [unreadCount, setUnreadCount] = useState(0);
  const [notifications, setNotifications] = useState<readonly NotificationItem[]>([]);
  const [loading, setLoading] = useState(false);
  const dropdownRef = useRef<HTMLDivElement>(null);
  const [savingRead, setSavingRead] = useState(false);
  const [readError, setReadError] = useState(false);
  const readPendingRef = useRef(false);
  const readVersionRef = useRef(0);
  const currentSurfaceRef = useRef(surface);
  currentSurfaceRef.current = surface;
  // Last seen unread count — a real INCREASE (new arrival) triggers the chime +
  // OS notification; the initial load (prev === null) never does.
  const prevUnreadRef = useRef<number | null>(null);
  const notifPermAskedRef = useRef(false);

  const fetchUnreadCount = useCallback(async () => {
    if (readPendingRef.current) return;
    const version = readVersionRef.current;
    try {
      const res = await fetch(`/api/notifications/count?surface=${surface}`);
      if (res.ok) {
        const data = await res.json();
        if (version !== readVersionRef.current || readPendingRef.current || surface !== currentSurfaceRef.current) return;
        const next: number = data.unread ?? 0;
        const prev = prevUnreadRef.current;
        if (prev !== null && next > prev) {
          playChime();
          void fireOsNotification(next - prev, t, surface);
        }
        prevUnreadRef.current = next;
        setUnreadCount(next);
      }
    } catch {
      // Silently fail polling
    }
  }, [t, surface]);

  // Ask for OS-notification permission on first interaction with the bell (a
  // user gesture, which browsers require for the prompt).
  const requestNotifPermission = useCallback(() => {
    if (
      typeof Notification !== "undefined" &&
      Notification.permission === "default" &&
      !notifPermAskedRef.current
    ) {
      notifPermAskedRef.current = true;
      void Notification.requestPermission().catch(() => {});
    }
  }, []);

  const fetchNotifications = useCallback(async () => {
    const version = readVersionRef.current;
    setLoading(true);
    try {
      const res = await fetch(`/api/notifications?limit=20&surface=${surface}`);
      if (res.ok) {
        const data = await res.json();
        if (version === readVersionRef.current && !readPendingRef.current && surface === currentSurfaceRef.current) setNotifications(data);
      }
    } catch {
      // Silently fail
    } finally {
      setLoading(false);
    }
  }, [surface]);

  // Poll for unread count
  useEffect(() => {
    fetchUnreadCount();
    return pollWhileVisible(fetchUnreadCount, POLL_INTERVAL_MS, HIDDEN_POLL_INTERVAL_MS);
  }, [fetchUnreadCount]);

  // Fetch full list when dropdown opens
  useEffect(() => {
    if (open) {
      fetchNotifications();
    }
  }, [open, fetchNotifications]);

  // Close on outside click
  useEffect(() => {
    function handleClick(e: MouseEvent) {
      if (dropdownRef.current && !dropdownRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    }
    if (open) {
      document.addEventListener("mousedown", handleClick);
      return () => document.removeEventListener("mousedown", handleClick);
    }
  }, [open]);

  // The editor middleware and API both accept PATCH. A failed write must not
  // look saved, and an older poll must not restore its pre-write unread count.
  const markRead = async (id?: string): Promise<boolean> => {
    if (readPendingRef.current) return false;
    readPendingRef.current = true;
    readVersionRef.current++;
    setSavingRead(true);
    setReadError(false);
    let saved = false;
    try {
      const res = await fetch(`/api/notifications/read?surface=${surface}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(id ? { id } : {}),
      });
      if (!res.ok || (await res.json()).ok !== true) throw new Error("Read was not saved");
      if (surface !== currentSurfaceRef.current) return false;
      setUnreadCount((previous) => {
        const next = id ? Math.max(0, previous - 1) : 0;
        prevUnreadRef.current = next;
        return next;
      });
      setNotifications((previous) => previous.map((notification) =>
        !id || notification.id === id ? { ...notification, read: true } : notification,
      ));
      saved = true;
      return true;
    } catch {
      if (surface === currentSurfaceRef.current) setReadError(true);
      return false;
    } finally {
      readVersionRef.current++;
      readPendingRef.current = false;
      setSavingRead(false);
      if (saved && surface === currentSurfaceRef.current) void fetchNotifications();
    }
  };

  const handleMarkAllRead = () => markRead();

  const handleClickNotification = async (notification: NotificationItem) => {
    if (!notification.read && !(await markRead(notification.id))) return;
    if (notification.linkUrl) {
      setOpen(false);
      router.push(notification.linkUrl);
    }
  };

  return (
    <div className="relative" ref={dropdownRef}>
      <button
        onClick={() => {
          requestNotifPermission();
          setOpen(!open);
        }}
        /* Control focus idiom (detached halo) — see Sidebar.tsx. The bell is
           the first stop on the keyboard path and had no focus style at all. */
        className="relative flex items-center justify-center w-10 h-10 rounded-lg hover:bg-[var(--surface-hover)] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-primary)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--background)]"
        aria-label={t("inbox.bell")}
      >
        <Bell className="w-5 h-5 text-themed-muted" />
        {unreadCount > 0 && (
          <span className="absolute -top-0.5 -right-0.5 flex items-center justify-center min-w-[18px] h-[18px] px-1 text-[10px] font-bold text-white bg-red-500 rounded-full">
            {unreadCount > 99 ? "99+" : unreadCount}
          </span>
        )}
      </button>

      <AnimatePresence>
        {open && (
          <motion.div
            initial={{ opacity: 0, y: -8, scale: 0.96 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -8, scale: 0.96 }}
            transition={{ type: "spring", stiffness: 400, damping: 30 }}
            // MOBILE: the bell can sit anywhere in the header, and a 380px
            // panel anchored to its right edge hangs off-screen (it barely
            // fits a 375px viewport even when centered). On small screens the
            // panel is FIXED and spans the viewport width with side margins —
            // always fully visible regardless of the anchor — and becomes the
            // right-anchored dropdown from sm: up.
            className="fixed inset-x-3 top-16 z-50 max-h-[70vh] sm:absolute sm:inset-x-auto sm:right-0 sm:top-12 sm:w-[380px] sm:max-h-[480px] bg-[var(--surface)] rounded-xl border border-themed shadow-2xl overflow-hidden flex flex-col"
          >
            {/* Header */}
            <div className="flex items-center justify-between px-4 py-3 border-b border-themed">
              <h3 className="text-sm font-semibold text-themed">{t("inbox.title")}</h3>
              {unreadCount > 0 && (
                <button
                  onClick={handleMarkAllRead}
                  disabled={savingRead}
                  className="flex items-center gap-1 text-xs text-[var(--color-primary)] hover:text-[var(--color-primary-hover)] transition-colors"
                >
                  <Check className="w-3 h-3" />
                  {t("inbox.markAllRead")}
                </button>
              )}
            </div>

            {readError && <p role="alert" className="px-4 py-2 text-xs text-themed-muted">{t("common.error.generic")}</p>}

            {/* List */}
            <div className="flex-1 overflow-y-auto">
              {loading && notifications.length === 0 ? (
                <div className="flex items-center justify-center py-12">
                  <RippleLoader variant="inline" hideLabel label={t("inbox.loading")} size={20} />
                </div>
              ) : notifications.length === 0 ? (
                <div className="flex flex-col items-center justify-center py-12 gap-2">
                  <Bell className="w-8 h-8 text-themed-dim" />
                  <p className="text-sm text-themed-dim">{t("inbox.empty")}</p>
                </div>
              ) : (
                notifications.map((notification) => (
                  <button
                    key={notification.id}
                    disabled={savingRead}
                    onClick={() => handleClickNotification(notification)}
                    className={`w-full text-left px-4 py-3 border-b border-themed/50 hover:bg-[var(--surface-hover)] transition-colors ${
                      !notification.read ? "bg-[color-mix(in_srgb,var(--color-primary)_5%,transparent)]" : ""
                    }`}
                  >
                    <div className="flex items-start gap-3">
                      {/* Unread dot */}
                      <div className="pt-1.5 shrink-0">
                        <div
                          className={`w-2 h-2 rounded-full ${
                            notification.read ? "bg-transparent" : "bg-blue-500"
                          }`}
                        />
                      </div>
                      <div className="flex-1 min-w-0">
                        <p className={`text-sm leading-snug ${notification.read ? "text-themed-muted" : "text-themed font-medium"}`}>
                          {notification.title}
                        </p>
                        <p className="text-xs text-themed-dim mt-0.5 line-clamp-2">
                          {notification.body}
                        </p>
                        <div className="flex items-center gap-2 mt-1">
                          <span className="text-[10px] text-themed-dim">
                            {timeAgo(notification.createdAt)}
                          </span>
                          {notification.linkUrl && (
                            <ExternalLink className="w-3 h-3 text-themed-dim" />
                          )}
                        </div>
                      </div>
                    </div>
                  </button>
                ))
              )}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
