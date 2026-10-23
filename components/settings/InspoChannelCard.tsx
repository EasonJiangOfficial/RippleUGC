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
 * twice. So `off` gets no chip (the switch already says it), and a server that
 * was never connected gets no chip (the Connect button already says it).
 *
 * Saves are immediate: picking a channel or flipping the switch PUTs. "Retry"
 * re-saves the same channel, which is how a leader clears Missing permission.
 */
import { useCallback, useEffect, useState } from "react";
import { Lightbulb } from "lucide-react";
import { Card } from "@/components/shadcn/card";
import { Button } from "@/components/ui/Button";
import { Toggle } from "@/components/ui/Toggle";
import { Spinner } from "@/components/ui/Spinner";
import { DiscordIcon } from "@/components/ui/PlatformIcon";
import { useImpersonation } from "@/components/ImpersonationBanner";
import { SettingsCardHeader } from "@/components/settings/SettingsCardHeader";
import { useToast } from "@/lib/toast-context";
import { safeJson } from "@/lib/safe-json";
import { cn } from "@/lib/utils";
import type { InspoChannelStatus, InspoChannelView } from "@/lib/community/inspo-channel";

export const INSPO_CHANNEL_API = "/api/community/inspo-channel";
export const INSPO_CONNECT_PATH = "/api/community/inspo-channel/connect";

type Busy = "connect" | "save" | "retry" | "disconnect" | null;

const CHIP: Partial<Record<InspoChannelStatus, { label: string; tone: string }>> = {
  posting: { label: "Posting", tone: "success" },
  missing_permission: { label: "Missing permission", tone: "warning" },
  disconnected: { label: "Disconnected", tone: "danger" },
  paused: { label: "Paused", tone: "neutral" },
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

/** Never trust the body's shape: a bad one renders as "not connected". */
function normalizeView(raw: Partial<InspoChannelView> | null): InspoChannelView {
  return {
    connected: raw?.connected === true,
    guildName: typeof raw?.guildName === "string" ? raw.guildName : null,
    channels: Array.isArray(raw?.channels) ? raw.channels : [],
    channelId: typeof raw?.channelId === "string" ? raw.channelId : null,
    enabled: raw?.enabled === true,
    status: (raw?.status as InspoChannelStatus) ?? "disconnected",
  };
}

const SELECT =
  "h-9 w-full min-w-0 rounded-lg border border-[var(--border-strong)] bg-[var(--surface-secondary)] px-3 text-body-sm text-themed disabled:cursor-not-allowed disabled:opacity-50 sm:w-64";

export interface InspoChannelCardViewProps {
  /** null while the first GET is in flight. */
  view: InspoChannelView | null;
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
}: InspoChannelCardViewProps) {
  const chip = view?.connected ? CHIP[view.status] : undefined;
  const locked = readOnly || busy !== null;

  return (
    <Card className="p-4" data-testid="inspo-channel-card">
      <SettingsCardHeader
        icon={Lightbulb}
        meaning="idea"
        title="Inspo channel"
        action={
          chip ? (
            <span
              data-testid="inspo-channel-status"
              className={cn(
                "inline-flex h-6 items-center rounded-full border px-2.5 text-xs font-medium",
                CHIP_TONE[chip.tone],
              )}
            >
              {chip.label}
            </span>
          ) : null
        }
      />

      {view === null ? (
        <div className="flex h-9 items-center">
          <Spinner size="sm" />
        </div>
      ) : !view.connected ? (
        <Button
          variant="primary"
          size="sm"
          onClick={onConnect}
          isLoading={busy === "connect"}
          disabled={readOnly || busy !== null}
          data-testid="inspo-channel-connect"
        >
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
              data-testid="inspo-channel-select"
              className={SELECT}
              value={view.channelId ?? ""}
              disabled={locked || view.channels.length === 0}
              onChange={(e) => e.target.value && onSelectChannel(e.target.value)}
            >
              {!view.channelId && <option value="">Pick a channel</option>}
              {view.channelId && !view.channels.some((c) => c.id === view.channelId) && (
                <option value={view.channelId}>Unknown channel</option>
              )}
              {view.channels.map((c) => (
                <option key={c.id} value={c.id}>
                  #{c.name}
                  {c.canPost === false ? " (can't post)" : ""}
                </option>
              ))}
            </select>
            <Toggle
              checked={view.enabled}
              onChange={onToggle}
              ariaLabel="Post inspo drops"
              testId="inspo-channel-toggle"
              disabled={locked || !view.channelId || view.channels.length === 0}
            />
          </div>

          <div className="flex flex-wrap items-center gap-2 sm:ml-auto">
            {confirmingDisconnect ? (
              <>
                <span className="text-body-sm text-themed">Alerts stop too.</span>
                <Button variant="ghost" size="sm" onClick={onCancelDisconnect} disabled={busy !== null}>
                  Cancel
                </Button>
                <Button
                  variant="danger"
                  size="sm"
                  onClick={onDisconnect}
                  isLoading={busy === "disconnect"}
                  disabled={locked}
                  data-testid="inspo-channel-disconnect-confirm"
                >
                  Disconnect
                </Button>
              </>
            ) : (
              <>
                {view.status === "missing_permission" && view.channelId && (
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={onRetry}
                    isLoading={busy === "retry"}
                    disabled={locked}
                    data-testid="inspo-channel-retry"
                  >
                    Retry
                  </Button>
                )}
                {(view.status === "missing_permission" || view.status === "disconnected") && (
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={onConnect}
                    isLoading={busy === "connect"}
                    disabled={locked}
                    data-testid="inspo-channel-reconnect"
                  >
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
  const [view, setView] = useState<InspoChannelView | null>(null);
  const [busy, setBusy] = useState<Busy>(null);
  const [confirmingDisconnect, setConfirmingDisconnect] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await fetch(INSPO_CHANNEL_API, { cache: "no-store" });
      const raw = await safeJson<Partial<InspoChannelView>>(res);
      setView(normalizeView(res.ok ? raw : null));
    } catch {
      setView(normalizeView(null));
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
      onToggle={(enabled) => view?.channelId && void save({ channelId: view.channelId, enabled }, "save")}
      onRetry={() => view?.channelId && void save({ channelId: view.channelId }, "retry")}
      onAskDisconnect={() => setConfirmingDisconnect(true)}
      onCancelDisconnect={() => setConfirmingDisconnect(false)}
      onDisconnect={() => void disconnect()}
    />
  );
}
