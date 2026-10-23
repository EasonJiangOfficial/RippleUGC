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
import { Button } from "@/components/ui/Button";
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
  /** Set when Discord refused or failed the channel listing (401/403/other). */
  listError?: "unauthorized" | "forbidden" | "unavailable";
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

/**
 * ⚠️ THIS CARD USED TO BE INVISIBLE, AND NOT FIGURATIVELY (owner, 2026-08-15).
 *
 * Every label, heading, control and button here was hardcoded `text-white` /
 * `bg-white/10`. It was written for a dark surface and then embedded in the
 * admin Settings tab, which renders in LIGHT mode. White on a white
 * `surface-card` is not a contrast problem, it is a blank rectangle: the owner
 * saw an empty white box between the kill switch and the Save footer and
 * reported twice that he could not choose a channel. The elements were all
 * there, rendered, focusable and clickable. He could not see them.
 *
 * So: NO hardcoded colour in this file. Text goes through the themed tokens,
 * edges through `--border-strong` (the load-bearing 3.4:1 edge, not the
 * decorative hairline), and both buttons go through `Button`, which already
 * solved the disabled-state contrast problem. Radius is 0 per the V2 spec.
 */
const FIELD_LABEL = "font-mono text-micro uppercase text-themed-muted";

/** 36px control, 1px load-bearing edge, radius 0 (docs/design/ripple-v2-visual-spec.md). */
const FIELD_CONTROL =
  "h-9 border border-[var(--border-strong)] bg-[var(--surface-secondary)] px-3 text-body-sm text-themed";

export interface DiscordTrendingFeedSettingsProps {
  /** GET/PUT base; POST {apiBase}/retry. Defaults to the org-scoped brand route. */
  apiBase?: string;
  title?: string;
  description?: string;
  /** Shown in place of the channel picker while `connected` is false and no env vars are reported missing. */
  notConnectedMessage?: string;
}

export function DiscordTrendingFeedSettings({
  apiBase = "/api/brand/messaging/discord/trending-feed",
  title = "Trending video drops",
  description = "Automatically post trending videos (with scripts, when available) into a channel of your choosing. Off by default: nothing posts until you turn it on below.",
  notConnectedMessage = "Connect Discord above to set this up.",
}: DiscordTrendingFeedSettingsProps = {}) {
  const toast = useToast();
  const [loading, setLoading] = useState(true);
  const [connected, setConnected] = useState(false);
  const [channels, setChannels] = useState<readonly AvailableChannel[]>([]);
  const [listFailed, setListFailed] = useState(false);
  const [reloading, setReloading] = useState(false);
  const [config, setConfig] = useState<FeedConfig | null>(null);
  const [missingEnvVars, setMissingEnvVars] = useState<readonly string[]>([]);
  const [selectedChannelId, setSelectedChannelId] = useState<string>(NONE);
  const [cadence, setCadence] = useState("DAILY");
  const [maxPerDrop, setMaxPerDrop] = useState(3);
  const [recencyDays, setRecencyDays] = useState(14);
  const [saving, setSaving] = useState(false);
  const [retrying, setRetrying] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await fetch(apiBase);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json: TrendingFeedResponse = await res.json();
      setConnected(!!json.connected);
      setChannels(json.channels ?? []);
      setListFailed(!!json.listError);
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
    }
  }, [apiBase]);

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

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

  return (
    <GlassCard className="p-6 space-y-4">
      <div className="flex items-center gap-2">
        <TrendingUp className="h-5 w-5 text-themed-muted" aria-hidden />
        <h3 className="text-heading-3 text-themed">{title}</h3>
      </div>
      <p className="text-body-sm text-themed-muted">{description}</p>

      {!connected ? (
        <p className="text-body-sm text-themed-dim">
          {missingEnvVars.length > 0
            ? `Missing env var(s): ${missingEnvVars.join(", ")}.`
            : notConnectedMessage}
        </p>
      ) : (
        <div className="space-y-4">
          <div className="flex items-center justify-between gap-4">
            <label
              // The select only exists when the listing loaded.
              htmlFor={listFailed ? undefined : "trending-feed-channel"}
              className={FIELD_LABEL}
            >
              Channel
            </label>
            {listFailed ? (
              // Never an empty picker that reads as "no channels" (2026-10-22).
              // The saved channel stays visible: it is what the owner looks for.
              <div className="flex flex-wrap items-center justify-end gap-3">
                {config?.channelId ? (
                  <span className="text-body-sm text-themed" data-testid="trending-feed-saved-channel">
                    #{config.channelName ?? config.channelId}
                  </span>
                ) : null}
                <span className="text-body-sm text-[var(--color-warning)]" role="status">
                  Couldn&apos;t load channels
                </span>
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  isLoading={reloading}
                  disabled={reloading}
                  onClick={async () => {
                    setReloading(true);
                    await load();
                    setReloading(false);
                  }}
                >
                  Retry
                </Button>
              </div>
            ) : (
              <select
                id="trending-feed-channel"
                className={FIELD_CONTROL}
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
            )}
          </div>

          <div className="flex items-center justify-between gap-4">
            <label htmlFor="trending-feed-cadence" className={FIELD_LABEL}>
              Cadence
            </label>
            <select
              id="trending-feed-cadence"
              className={FIELD_CONTROL}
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
            <label htmlFor="trending-feed-max" className={FIELD_LABEL}>
              Videos per drop
            </label>
            <input
              id="trending-feed-max"
              type="number"
              min={1}
              max={10}
              className={`${FIELD_CONTROL} w-20 font-mono tabular-nums`}
              value={maxPerDrop}
              onChange={(e) => setMaxPerDrop(Number(e.target.value) || 1)}
            />
          </div>

          <div className="flex items-center justify-between gap-4">
            <label htmlFor="trending-feed-recency" className={FIELD_LABEL}>
              Recency window (days)
            </label>
            <input
              id="trending-feed-recency"
              type="number"
              min={1}
              max={90}
              className={`${FIELD_CONTROL} w-20 font-mono tabular-nums`}
              value={recencyDays}
              onChange={(e) => setRecencyDays(Number(e.target.value) || 1)}
            />
          </div>

          <div className="flex items-center justify-between gap-4">
            <span className={FIELD_LABEL}>Enabled</span>
            <Toggle
              checked={!!config?.enabled}
              disabled={saving || !selectedChannelId || listFailed}
              onChange={(next) => save({ enabled: next })}
              ariaLabel="Enable trending video drops"
            />
          </div>

          <Button
            type="button"
            variant="secondary"
            size="sm"
            isLoading={saving}
            // A save re-validates the channel against the listing, which just failed.
            disabled={saving || !selectedChannelId || listFailed}
            onClick={() => save()}
          >
            {saving ? "Saving…" : "Save"}
          </Button>

          {config?.blockedAt || (config?.blockedDeliveryCount ?? 0) > 0 ? (
            <div className="space-y-2 border border-[color-mix(in_srgb,var(--color-danger)_30%,transparent)] bg-[color-mix(in_srgb,var(--color-danger)_10%,transparent)] p-3">
              {/* Status is TYPOGRAPHIC — a 7px square dot plus a micro mono
                  caps label, never a filled pill, and never colour alone. */}
              <p className="flex items-center gap-2 font-mono text-micro uppercase text-[var(--color-danger)]">
                <span
                  className="inline-block h-[7px] w-[7px] bg-[var(--color-danger)]"
                  aria-hidden
                />
                Blocked
              </p>
              <p className="text-body-sm text-themed">
                {config?.blockedAt
                  ? `Blocked: ${config.blockedReason ?? "a permission or token problem"}`
                  : `${config?.blockedDeliveryCount} drop${config?.blockedDeliveryCount === 1 ? "" : "s"} blocked by a permission problem`}
              </p>
              <p className="text-xs text-themed-muted">
                The bot needs: {REQUIRED_PERMISSIONS}. `Send Messages` alone does not permit
                posting inside a thread.
              </p>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                isLoading={retrying}
                disabled={retrying}
                onClick={retry}
              >
                {retrying ? "Retrying…" : "Retry now"}
              </Button>
            </div>
          ) : null}
        </div>
      )}
    </GlassCard>
  );
}
