"use client";

/**
 * "Inspo channel" — a community posts Ripple's daily inspo drops into a
 * channel of its own Discord server
 * (handoffs/2026-10-22-community-discord-inspo-channel.md, D1).
 *
 * GET/PUT/DELETE /api/community/inspo-channel; Connect is a full-page hop to
 * GET /api/community/inspo-channel/connect (the bot install), which comes back
 * to /settings?inspo=<status>. That param is announced once and stripped.
 *
 * Owner rules: minimal UI, no helper sentences, status as a chip, nothing said
 * twice. So `off` gets no chip (the switch already says it), a server that was
 * never connected gets no chip (the Connect button already says it), and a
 * channel's "(can't post)" is left off the selected one (the chip says it).
 * `paused` (switch on, Ripple's own drops off) gets a neutral "Paused": the
 * switch reads on there, so without it the card would look like Posting.
 *
 * Saves are immediate: picking a channel or flipping the switch PUTs. A bad
 * status gets ONE fix (`view.recovery`): Retry re-saves the same channel (it
 * lifts a stop and re-reads the channel's permissions), Reconnect installs the
 * bot again (it re-grants permissions). Discord not answering gets Retry too
 * (load again).
 *
 * Focus: a save never takes a control away from the keyboard. The control
 * that started it stays focusable (aria-disabled, the press ignored) instead
 * of going natively disabled, and when a Retry disappears with the fixed
 * status, focus moves to the card's first control instead of <body>.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { Lightbulb } from "lucide-react";
import { Card } from "@/components/shadcn/card";
import { Button } from "@/components/ui/Button";
import { Toggle } from "@/components/ui/Toggle";
import { RippleLoader } from "@/components/shadcn/ripple-loader";
import { DiscordIcon } from "@/components/ui/PlatformIcon";
import { useImpersonation } from "@/components/ImpersonationBanner";
import { SettingsCardHeader } from "@/components/settings/SettingsCardHeader";
import { useToast } from "@/lib/toast-context";
import { safeJson } from "@/lib/safe-json";
import { cn } from "@/lib/utils";
import type { InspoChannelStatus, InspoChannelView } from "@/lib/community/inspo-channel";

export const INSPO_CHANNEL_API = "/api/community/inspo-channel";
export const INSPO_CONNECT_PATH = "/api/community/inspo-channel/connect";

export type InspoBusy = "connect" | "save" | "retry" | "disconnect" | null;
type Busy = InspoBusy;

const LOAD_FAILED = { label: "Couldn't load", tone: "warning" };

const CHIP: Partial<Record<InspoChannelStatus, { label: string; tone: string }>> = {
  posting: { label: "Posting", tone: "success" },
  missing_permission: { label: "Missing permission", tone: "warning" },
  disconnected: { label: "Disconnected", tone: "danger" },
  paused: { label: "Paused", tone: "neutral" },
  // Discord did not answer the listing: the same chip as our own load failing.
  unknown: LOAD_FAILED,
};

const CHIP_TONE: Record<string, string> = {
  success:
    "text-[var(--color-success)] border-[color-mix(in_srgb,var(--color-success)_35%,transparent)] bg-[color-mix(in_srgb,var(--color-success)_12%,transparent)]",
  warning:
    "text-[var(--color-warning)] border-[color-mix(in_srgb,var(--color-warning)_35%,transparent)] bg-[color-mix(in_srgb,var(--color-warning)_12%,transparent)]",
  danger:
    "text-[var(--color-danger)] border-[color-mix(in_srgb,var(--color-danger)_35%,transparent)] bg-[color-mix(in_srgb,var(--color-danger)_12%,transparent)]",
  neutral: "text-themed-muted border-themed bg-[var(--surface-secondary)]",
};

/** One toast per `?inspo=` outcome from the install callback. */
export const INSPO_RETURN_NOTICE: Record<string, { tone: "success" | "error" | "info"; text: string }> = {
  connected: { tone: "success", text: "Discord connected" },
  denied: { tone: "info", text: "Discord connect cancelled" },
  read_only: { tone: "error", text: "Read-only session" },
  no_guild: { tone: "error", text: "Pick a server to connect" },
  not_configured: { tone: "error", text: "Discord is not set up yet" },
  invalid_state: { tone: "error", text: "Couldn't verify that server. Try again" },
  unverified_guild: { tone: "error", text: "Couldn't verify that server. Try again" },
  guild_mismatch: { tone: "error", text: "Couldn't verify that server. Try again" },
  guild_taken: { tone: "error", text: "That server is linked to another workspace" },
  save_failed: { tone: "error", text: "Couldn't connect Discord. Try again" },
};

/** Never trust a 2xx body's shape: a bad one renders as "not connected". */
function normalizeView(raw: Partial<InspoChannelView> | null): InspoChannelView {
  return {
    connected: raw?.connected === true,
    guildName: typeof raw?.guildName === "string" ? raw.guildName : null,
    channels: Array.isArray(raw?.channels) ? raw.channels : [],
    channelId: typeof raw?.channelId === "string" ? raw.channelId : null,
    channelName: typeof raw?.channelName === "string" ? raw.channelName : null,
    enabled: raw?.enabled === true,
    status: (raw?.status as InspoChannelStatus) ?? "disconnected",
    recovery: raw?.recovery === "retry" || raw?.recovery === "reconnect" ? raw.recovery : null,
  };
}

const FOCUS_RING =
  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-primary)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--background)]";

const SELECT = cn(
  "h-9 w-full min-w-0 rounded-lg border border-[var(--border-strong)] bg-[var(--surface-secondary)] px-3 text-body-sm text-themed disabled:cursor-not-allowed disabled:opacity-50 sm:w-64",
  FOCUS_RING,
);

/** Keys that step a CLOSED select's value without opening it (Windows,
 *  ChromeOS), each firing `change`. */
const STEP_KEYS = new Set(["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Home", "End", "PageUp", "PageDown"]);

export interface InspoChannelCardViewProps {
  /** null while the first GET is in flight; "error" when it failed. */
  view: InspoChannelView | "error" | null;
  readOnly: boolean;
  busy: Busy;
  confirmingDisconnect: boolean;
  onConnect: () => void;
  onSelectChannel: (channelId: string) => void;
  onToggle: (enabled: boolean) => void;
  onRetry: () => void;
  onAskDisconnect: () => void;
  onCancelDisconnect: () => void;
  onDisconnect: () => void;
  /** Load again after a failed GET. */
  onReload: () => void;
}

/** Props-only render, so the harness can draw every state with no network. */
export function InspoChannelCardView({
  view,
  readOnly,
  busy,
  confirmingDisconnect,
  onConnect,
  onSelectChannel,
  onToggle,
  onRetry,
  onAskDisconnect,
  onCancelDisconnect,
  onDisconnect,
  onReload,
}: InspoChannelCardViewProps) {
  const chip = view === "error" ? LOAD_FAILED : view?.connected ? CHIP[view.status] : undefined;
  const pending = busy !== null;
  const locked = readOnly || pending;

  // A control that STARTS a save stays focusable while it runs: aria-disabled
  // and an ignored press, never native `disabled`, which drops focus to
  // <body>. readOnly is permanent, so it still disables for real.
  const cardRef = useRef<HTMLDivElement>(null);
  const refocus = useRef(false);
  const guarded = (kind: Busy, fn: () => void, then?: "refocus") => ({
    "aria-disabled": pending || undefined,
    "aria-busy": (kind !== null && busy === kind) || undefined,
    disabled: readOnly,
    onClick: () => {
      if (pending) return;
      if (then) refocus.current = true;
      fn();
    },
  });
  // A Retry that worked is gone from the new view; put focus back in the card.
  useEffect(() => {
    if (!refocus.current || busy !== null || view === null) return;
    refocus.current = false;
    if (document.activeElement && document.activeElement !== document.body) return;
    cardRef.current
      ?.querySelector<HTMLElement>("select:not([disabled]), button:not([disabled]):not([aria-disabled=true])")
      ?.focus();
  }, [view, busy]);
  const spinner = (kind: Busy) =>
    busy === kind && <RippleLoader variant="inline" hideLabel color="current" label="Loading" className="mr-2" />;

  // Keyboard steps through a closed select stay a local draft until Enter or
  // blur, so arrowing past three channels is one save, not three. A pointer
  // pick saves at once. The select is never disabled while saving, so it keeps
  // focus; a change during a save is ignored (React puts the value back).
  const stepping = useRef(false);
  const [draft, setDraft] = useState<string | null>(null);
  useEffect(() => setDraft(null), [view]);
  const savedChannelId = view !== null && view !== "error" ? view.channelId : null;
  const commit = (value: string | null) => {
    stepping.current = false;
    setDraft(null);
    if (value && value !== savedChannelId) onSelectChannel(value);
  };

  return (
    <Card ref={cardRef} className="p-4" data-testid="inspo-channel-card">
      <SettingsCardHeader
        icon={Lightbulb}
        meaning="idea"
        title="Inspo channel"
        action={
          // Always mounted, so a status change is announced (a live region
          // added together with its text is not). The ONE live region: it
          // also carries the loading announcement.
          <span role="status">
            {view === null && <span className="sr-only">Loading</span>}
            {chip && (
              <span
                data-testid="inspo-channel-status"
                className={cn(
                  "inline-flex h-6 items-center rounded-full border px-2.5 text-xs font-medium",
                  CHIP_TONE[chip.tone],
                )}
              >
                {chip.label}
              </span>
            )}
          </span>
        }
      />

      {view === null ? (
        <div className="flex h-9 items-center" aria-hidden>
          <RippleLoader variant="inline" hideLabel color="current" size={16} />
        </div>
      ) : view === "error" ? (
        <Button variant="secondary" size="sm" {...guarded(null, onReload, "refocus")} data-testid="inspo-channel-reload">
          Retry
        </Button>
      ) : !view.connected ? (
        <Button variant="primary" size="sm" {...guarded("connect", onConnect)} data-testid="inspo-channel-connect">
          {spinner("connect")}
          <DiscordIcon className="mr-1.5 h-4 w-4" />
          Connect Discord
        </Button>
      ) : (
        <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center">
          <div className="flex min-w-0 items-center gap-2 text-body-sm text-themed">
            <DiscordIcon className="h-4 w-4 shrink-0 text-[#5865F2]" />
            <span className="truncate" data-testid="inspo-channel-guild">
              {view.guildName ?? "Discord server"}
            </span>
          </div>

          <div className="flex min-w-0 items-center gap-3">
            <select
              aria-label="Channel"
              aria-busy={busy !== null}
              data-testid="inspo-channel-select"
              className={SELECT}
              value={draft ?? view.channelId ?? ""}
              disabled={readOnly || view.channels.length === 0}
              onKeyDown={(e) => {
                if (e.key === "Enter") commit(draft);
                else if (e.key === "Escape") {
                  // Back out of a keyboard step: the saved channel stands.
                  stepping.current = false;
                  setDraft(null);
                } else if (STEP_KEYS.has(e.key)) stepping.current = true;
              }}
              // A native popup (macOS opens one on ArrowDown) can swallow the
              // Enter keydown that picks; its keyup still reaches the select.
              onKeyUp={(e) => {
                if (e.key === "Enter" && draft !== null) commit(draft);
              }}
              onPointerDown={() => {
                stepping.current = false;
              }}
              onChange={(e) => {
                if (busy !== null) return;
                if (stepping.current) setDraft(e.target.value);
                else commit(e.target.value);
              }}
              onBlur={() => {
                if (stepping.current) commit(draft);
              }}
            >
              {!view.channelId && <option value="">Pick a channel</option>}
              {view.channelId && !view.channels.some((c) => c.id === view.channelId) && (
                // Not in the listing (Discord unreachable, the bot lost, or
                // the channel gone): the name it was saved with, not a guess.
                <option value={view.channelId}>
                  {view.channelName ? `#${view.channelName}` : "Unknown channel"}
                </option>
              )}
              {view.channels.map((c) => (
                <option key={c.id} value={c.id}>
                  #{c.name}
                  {c.canPost === false && c.id !== view.channelId ? " (can't post)" : ""}
                </option>
              ))}
            </select>
            <Toggle
              // Disconnected posts nothing, so the switch never reads on there.
              checked={view.enabled && view.status !== "disconnected"}
              onChange={onToggle}
              ariaLabel="Post inspo drops"
              testId="inspo-channel-toggle"
              // A 44px-tall hit area around the 24px track (touch target).
              switchClassName="before:absolute before:inset-x-0 before:-inset-y-2.5"
              disabled={readOnly || !view.channelId || view.channels.length === 0}
              busy={pending}
            />
          </div>

          <div className="flex flex-wrap items-center gap-2 sm:ml-auto">
            {confirmingDisconnect ? (
              <>
                {/* The ask button is gone: focus lands here, not on <body>. */}
                <Button variant="ghost" size="sm" onClick={onCancelDisconnect} disabled={locked} autoFocus>
                  Cancel
                </Button>
                <Button
                  variant="danger"
                  size="sm"
                  {...guarded("disconnect", onDisconnect)}
                  data-testid="inspo-channel-disconnect-confirm"
                >
                  {spinner("disconnect")}
                  Disconnect
                </Button>
              </>
            ) : (
              <>
                {view.recovery === "retry" && view.channelId && (
                  <Button
                    variant="secondary"
                    size="sm"
                    {...guarded("retry", onRetry, "refocus")}
                    data-testid="inspo-channel-retry"
                  >
                    {spinner("retry")}
                    Retry
                  </Button>
                )}
                {view.status === "unknown" && (
                  // Discord did not answer the listing: load again.
                  <Button
                    variant="secondary"
                    size="sm"
                    {...guarded(null, onReload, "refocus")}
                    data-testid="inspo-channel-reload"
                  >
                    Retry
                  </Button>
                )}
                {view.recovery === "reconnect" && (
                  <Button
                    variant="secondary"
                    size="sm"
                    {...guarded("connect", onConnect)}
                    data-testid="inspo-channel-reconnect"
                  >
                    {spinner("connect")}
                    Reconnect
                  </Button>
                )}
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={onAskDisconnect}
                  disabled={locked}
                  data-testid="inspo-channel-disconnect"
                >
                  Disconnect
                </Button>
              </>
            )}
          </div>
        </div>
      )}
    </Card>
  );
}

export function InspoChannelCard() {
  const toast = useToast();
  const { readOnly } = useImpersonation();
  const [view, setView] = useState<InspoChannelView | "error" | null>(null);
  // 401/403: not this community's leader. The card is theirs alone.
  const [hidden, setHidden] = useState(false);
  const [busy, setBusy] = useState<Busy>(null);
  const [confirmingDisconnect, setConfirmingDisconnect] = useState(false);

  // A failed load is its own state, never "not connected": that would show a
  // connected server a Connect button.
  const load = useCallback(async () => {
    try {
      const res = await fetch(INSPO_CHANNEL_API, { cache: "no-store" });
      if (res.status === 401 || res.status === 403) {
        setHidden(true);
        return;
      }
      if (!res.ok) {
        setView("error");
        return;
      }
      setView(normalizeView(await safeJson<Partial<InspoChannelView>>(res)));
    } catch {
      setView("error");
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  // Announce the install callback's outcome once, then strip it so a refresh
  // does not repeat it.
  useEffect(() => {
    const url = new URL(window.location.href);
    const outcome = url.searchParams.get("inspo");
    if (!outcome) return;
    const notice = INSPO_RETURN_NOTICE[outcome];
    if (notice) toast[notice.tone](notice.text);
    url.searchParams.delete("inspo");
    window.history.replaceState(window.history.state, "", url.pathname + url.search + url.hash);
  }, [toast]);

  const save = async (body: { channelId: string; enabled?: boolean }, kind: Busy) => {
    setBusy(kind);
    try {
      const res = await fetch(INSPO_CHANNEL_API, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = await safeJson<Partial<InspoChannelView> & { error?: unknown }>(res);
      if (!res.ok) {
        toast.error(typeof data?.error === "string" ? data.error : "Couldn't save. Try again");
        return;
      }
      setView(normalizeView(data));
    } catch {
      toast.error("Couldn't save. Try again");
    } finally {
      setBusy(null);
    }
  };

  const disconnect = async () => {
    setBusy("disconnect");
    try {
      const res = await fetch(INSPO_CHANNEL_API, { method: "DELETE" });
      if (!res.ok) {
        const data = await safeJson<{ error?: unknown }>(res);
        toast.error(typeof data?.error === "string" ? data.error : "Couldn't disconnect. Try again");
        return;
      }
      setConfirmingDisconnect(false);
      await load();
    } catch {
      toast.error("Couldn't disconnect. Try again");
    } finally {
      setBusy(null);
    }
  };

  if (hidden) return null;
  const saved = view === "error" ? null : view;

  return (
    <InspoChannelCardView
      view={view}
      readOnly={readOnly}
      busy={busy}
      confirmingDisconnect={confirmingDisconnect}
      onConnect={() => {
        setBusy("connect");
        window.location.assign(INSPO_CONNECT_PATH);
      }}
      onSelectChannel={(channelId) => void save({ channelId }, "save")}
      onToggle={(enabled) => saved?.channelId && void save({ channelId: saved.channelId, enabled }, "save")}
      onRetry={() => saved?.channelId && void save({ channelId: saved.channelId }, "retry")}
      onAskDisconnect={() => setConfirmingDisconnect(true)}
      onCancelDisconnect={() => setConfirmingDisconnect(false)}
      onDisconnect={() => void disconnect()}
      onReload={() => {
        setView(null);
        void load();
      }}
    />
  );
}
