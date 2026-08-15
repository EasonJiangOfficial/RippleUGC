"use client";

/**
 * DiscordTrendingFeedSettings — the org-scoped Discord trending-video-drops
 * settings card (U9 of tmp/PLAN-discord-trending-drops.md, §9.1). Sibling of
 * AlertRoutingMatrix; self-hides its channel picker until Discord is
 * connected, exactly like that component.
 *
 * GET/PUT /api/brand/messaging/discord/trending-feed, POST .../retry.
 */
import { useCallback, useEffect, useState } from "react";
import { TrendingUp } from "lucide-react";
import { GlassCard } from "@/components/ui/GlassCard";
import { Toggle } from "@/components/ui/Toggle";
import { useToast } from "@/lib/toast-context";
import type { AvailableChannel } from "@/lib/approval/messaging-types";

interface FeedConfig {
  id: string;
  channelId: string;
  channelName: string | null;
  enabled: boolean;
  cadence: string;
  maxPerDrop: number;
  recencyDays: number;
  blockedAt: string | null;
  blockedReason: string | null;
  /** Count of this feed's own BLOCKED_PERMISSION deliveries — separate from
   *  `blockedAt` (the ORG-level 401 circuit breaker). A plain 403/404 on one
   *  delivery never sets `blockedAt`, so gating "Retry now" on that alone
   *  would hide it for the most common permission failure. */
  blockedDeliveryCount: number;
}

interface TrendingFeedResponse {
  connected: boolean;
  channels: readonly AvailableChannel[];
  config: FeedConfig | null;
  /** Admin (platform-feed) variant only — names of missing env vars when `connected` is false. */
  missingEnvVars?: readonly string[];
}

const NONE = "";
const CADENCES: readonly { value: string; label: string }[] = [
  { value: "DAILY", label: "Daily" },
  { value: "WEEKDAYS", label: "Weekdays" },
  { value: "WEEKLY", label: "Weekly" },
];

const REQUIRED_PERMISSIONS =
  "View Channel, Send Messages, Embed Links, Create Public Threads, Send Messages in Threads";

export interface DiscordTrendingFeedSettingsProps {
  /** GET/PUT base; POST {apiBase}/retry. Defaults to the org-scoped brand route. */
  apiBase?: string;
  title?: string;
  description?: string;
  /** Shown in place of the channel picker while `connected` is false and no env vars are reported missing. */
  notConnectedMessage?: string;
  /**
   * When true, do NOT fetch on mount — render a "Load settings" affordance
   * instead, and fetch only once it's clicked. Off by default (eager load,
   * matching the org-settings card this component started as). The admin
   * Settings tab passes `lazy` so embedding this card doesn't add a
   * background fetch to every admin settings-page render — several sibling
   * settings-group tests assert "zero fetch on mount" against a shared
   * per-test fetch mock, which an eager fetch here would silently break.
   */
  lazy?: boolean;
}

export function DiscordTrendingFeedSettings({
  apiBase = "/api/brand/messaging/discord/trending-feed",
  title = "Trending video drops",
  description = "Automatically post trending videos (with scripts, when available) into a channel of your choosing. Off by default: nothing posts until you turn it on below.",
  notConnectedMessage = "Connect Discord above to set this up.",
  lazy = false,
}: DiscordTrendingFeedSettingsProps = {}) {
  const toast = useToast();
  const [loading, setLoading] = useState(!lazy);
  const [hasLoaded, setHasLoaded] = useState(false);
  const [connected, setConnected] = useState(false);
  const [channels, setChannels] = useState<readonly AvailableChannel[]>([]);
  const [config, setConfig] = useState<FeedConfig | null>(null);
  const [missingEnvVars, setMissingEnvVars] = useState<readonly string[]>([]);
  const [selectedChannelId, setSelectedChannelId] = useState<string>(NONE);
  const [cadence, setCadence] = useState("DAILY");
  const [maxPerDrop, setMaxPerDrop] = useState(3);
  const [recencyDays, setRecencyDays] = useState(14);
  const [saving, setSaving] = useState(false);
  const [retrying, setRetrying] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch(apiBase);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json: TrendingFeedResponse = await res.json();
      setConnected(!!json.connected);
      setChannels(json.channels ?? []);
      setConfig(json.config);
      setMissingEnvVars(json.missingEnvVars ?? []);
      if (json.config) {
        setSelectedChannelId(json.config.channelId);
        setCadence(json.config.cadence);
        setMaxPerDrop(json.config.maxPerDrop);
        setRecencyDays(json.config.recencyDays);
      }
    } catch {
      // Silent — optional config, matches AlertRoutingMatrix's posture.
    } finally {
      setLoading(false);
      setHasLoaded(true);
    }
  }, [apiBase]);

  useEffect(() => {
    if (!lazy) load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lazy]);

  const channelOptions: AvailableChannel[] = (() => {
    if (config?.channelId && !channels.some((c) => c.id === config.channelId)) {
      return [{ id: config.channelId, name: config.channelName ?? config.channelId }, ...channels];
    }
    return [...channels];
  })();

  const save = useCallback(
    async (patch: Partial<{ enabled: boolean }> = {}) => {
      if (!selectedChannelId) {
        toast.error("Pick a channel first");
        return;
      }
      setSaving(true);
      try {
        const res = await fetch(apiBase, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            channelId: selectedChannelId,
            channelName: channelOptions.find((c) => c.id === selectedChannelId)?.name ?? null,
            enabled: patch.enabled ?? config?.enabled ?? false,
            cadence,
            maxPerDrop,
            recencyDays,
          }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          throw new Error(typeof data?.error === "string" ? data.error : "Failed to save");
        }
        setConfig(data.config);
        toast.success("Trending-drops feed saved");
      } catch (err) {
        toast.error(err instanceof Error ? err.message : "Failed to save");
      } finally {
        setSaving(false);
      }
    },
    [apiBase, selectedChannelId, channelOptions, cadence, maxPerDrop, recencyDays, config, toast],
  );

  const retry = useCallback(async () => {
    setRetrying(true);
    try {
      const res = await fetch(`${apiBase}/retry`, {
        method: "POST",
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(typeof data?.error === "string" ? data.error : "Retry failed");
      toast.success(
        data.reenqueued > 0
          ? `Cleared the block and re-queued ${data.reenqueued} delivery${data.reenqueued === 1 ? "" : "s"}`
          : "Cleared the block",
      );
      await load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Retry failed");
    } finally {
      setRetrying(false);
    }
  }, [apiBase, toast, load]);

  if (loading) return null;

  if (lazy && !hasLoaded) {
    return (
      <GlassCard className="p-6 space-y-4">
        <div className="flex items-center gap-2">
          <TrendingUp className="h-5 w-5 text-white/70" />
          <h3 className="text-base font-medium text-white">{title}</h3>
        </div>
        <p className="text-sm text-white/60">{description}</p>
        <button
          type="button"
          className="rounded-md bg-white/10 px-3 py-1.5 text-sm text-white hover:bg-white/20"
          onClick={() => load()}
        >
          Load settings
        </button>
      </GlassCard>
    );
  }

  return (
    <GlassCard className="p-6 space-y-4">
      <div className="flex items-center gap-2">
        <TrendingUp className="h-5 w-5 text-white/70" />
        <h3 className="text-base font-medium text-white">{title}</h3>
      </div>
      <p className="text-sm text-white/60">{description}</p>

      {!connected ? (
        <p className="text-sm text-white/50">
          {missingEnvVars.length > 0
            ? `Missing env var(s): ${missingEnvVars.join(", ")}.`
            : notConnectedMessage}
        </p>
      ) : (
        <div className="space-y-4">
          <div className="flex items-center justify-between gap-4">
            <span className="text-sm text-white/80">Channel</span>
            <select
              className="rounded-md bg-white/10 px-3 py-1.5 text-sm text-white"
              value={selectedChannelId}
              onChange={(e) => setSelectedChannelId(e.target.value)}
            >
              <option value={NONE}>Select a channel…</option>
              {channelOptions.map((c) => (
                <option key={c.id} value={c.id}>
                  #{c.name}
                </option>
              ))}
            </select>
          </div>

          <div className="flex items-center justify-between gap-4">
            <span className="text-sm text-white/80">Cadence</span>
            <select
              className="rounded-md bg-white/10 px-3 py-1.5 text-sm text-white"
              value={cadence}
              onChange={(e) => setCadence(e.target.value)}
            >
              {CADENCES.map((c) => (
                <option key={c.value} value={c.value}>
                  {c.label}
                </option>
              ))}
            </select>
          </div>

          <div className="flex items-center justify-between gap-4">
            <span className="text-sm text-white/80">Videos per drop</span>
            <input
              type="number"
              min={1}
              max={10}
              className="w-20 rounded-md bg-white/10 px-3 py-1.5 text-sm text-white"
              value={maxPerDrop}
              onChange={(e) => setMaxPerDrop(Number(e.target.value) || 1)}
            />
          </div>

          <div className="flex items-center justify-between gap-4">
            <span className="text-sm text-white/80">Recency window (days)</span>
            <input
              type="number"
              min={1}
              max={90}
              className="w-20 rounded-md bg-white/10 px-3 py-1.5 text-sm text-white"
              value={recencyDays}
              onChange={(e) => setRecencyDays(Number(e.target.value) || 1)}
            />
          </div>

          <div className="flex items-center justify-between gap-4">
            <span className="text-sm text-white/80">Enabled</span>
            <Toggle
              checked={!!config?.enabled}
              disabled={saving || !selectedChannelId}
              onChange={(next) => save({ enabled: next })}
              ariaLabel="Enable trending video drops"
            />
          </div>

          <button
            type="button"
            className="rounded-md bg-white/10 px-3 py-1.5 text-sm text-white hover:bg-white/20 disabled:opacity-50"
            disabled={saving || !selectedChannelId}
            onClick={() => save()}
          >
            {saving ? "Saving…" : "Save"}
          </button>

          {config?.blockedAt || (config?.blockedDeliveryCount ?? 0) > 0 ? (
            <div className="rounded-md border border-[color-mix(in_srgb,var(--color-danger)_30%,transparent)] bg-[color-mix(in_srgb,var(--color-danger)_10%,transparent)] p-3 space-y-2">
              <p className="text-sm text-[var(--color-danger)]">
                {config?.blockedAt
                  ? `Blocked: ${config.blockedReason ?? "a permission or token problem"}`
                  : `${config?.blockedDeliveryCount} drop${config?.blockedDeliveryCount === 1 ? "" : "s"} blocked by a permission problem`}
              </p>
              <p className="text-xs text-white/50">
                The bot needs: {REQUIRED_PERMISSIONS}. `Send Messages` alone does not permit
                posting inside a thread.
              </p>
              <button
                type="button"
                className="rounded-md bg-white/10 px-3 py-1.5 text-sm text-white hover:bg-white/20 disabled:opacity-50"
                disabled={retrying}
                onClick={retry}
              >
                {retrying ? "Retrying…" : "Retry now"}
              </button>
            </div>
          ) : null}
        </div>
      )}
    </GlassCard>
  );
}
