"use client";

/**
 * WinsChannelPicker — the org's Discord "Wins" celebration channel, shown next
 * to the Discord connection on the Alerts page.
 *
 * A single <select> over the connected guild's text channels (GET
 * /api/brand/messaging/discord/wins-channel). Picking a channel PUTs
 * { channelId, channelName }; picking "Off" PUTs { channelId: null }. Phase-2
 * auto-routing sends win-type alerts here; for now it just records the choice.
 *
 * Degrades gracefully: while the live list is pending (or a rotated token
 * makes it empty) the currently saved channel stays selectable + clearable.
 * MONEY-FREE — it only ever handles a channel id/name.
 */
import { useCallback, useEffect, useState } from "react";
import { Trophy } from "lucide-react";
import { GlassCard } from "@/components/ui/GlassCard";
import { useToast } from "@/lib/toast-context";
import type { AvailableChannel } from "@/lib/approval/messaging-types";

const OFF = "";

interface WinsChannelResponse {
  connected: boolean;
  channels: readonly AvailableChannel[];
  winsChannelId: string | null;
  winsChannelName: string | null;
}

export function WinsChannelPicker() {
  const toast = useToast();
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [connected, setConnected] = useState(false);
  const [channels, setChannels] = useState<readonly AvailableChannel[]>([]);
  const [winsChannelId, setWinsChannelId] = useState<string | null>(null);
  const [winsChannelName, setWinsChannelName] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/brand/messaging/discord/wins-channel");
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json: WinsChannelResponse = await res.json();
      setConnected(!!json.connected);
      setChannels(json.channels ?? []);
      setWinsChannelId(json.winsChannelId ?? null);
      setWinsChannelName(json.winsChannelName ?? null);
    } catch {
      // Silent — the picker just stays hidden/empty; it's optional config.
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  // Keep the saved channel selectable even when the live list is pending or no
  // longer contains it (renamed/archived), so it can still be seen + cleared.
  const options: AvailableChannel[] = (() => {
    const hasCurrent =
      winsChannelId != null && channels.some((c) => c.id === winsChannelId);
    if (winsChannelId != null && !hasCurrent) {
      return [
        { id: winsChannelId, name: winsChannelName ?? winsChannelId },
        ...channels,
      ];
    }
    return [...channels];
  })();

  const handleSelect = async (channelId: string) => {
    setSaving(true);
    try {
      const channelName =
        channelId === OFF
          ? null
          : (options.find((c) => c.id === channelId)?.name ?? null);
      const res = await fetch("/api/brand/messaging/discord/wins-channel", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          channelId: channelId === OFF ? null : channelId,
          channelName,
        }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(
          typeof data?.error === "string"
            ? data.error
            : "Failed to update the Wins channel",
        );
      }
      setWinsChannelId(channelId === OFF ? null : channelId);
      setWinsChannelName(channelName);
      toast.success(
        channelId === OFF
          ? "Wins channel turned off"
          : `Wins will post to ${channelName ?? channelId}`,
      );
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : "Failed to update the Wins channel",
      );
    } finally {
      setSaving(false);
    }
  };

  // Nothing to configure until Discord is connected (or a saved value exists).
  if (loading) return null;
  if (!connected && winsChannelId == null) return null;

  const disabled = saving || (options.length === 0 && winsChannelId == null);

  return (
    <GlassCard>
      <div className="mb-4 flex items-center gap-3 border-b border-themed pb-4">
        <Trophy className="h-5 w-5 text-emerald-500 dark:text-emerald-400" />
        <h2 className="text-base font-semibold text-themed">Wins channel</h2>
      </div>
      <p className="mb-3 text-sm text-themed-muted">
        Optional: a celebration channel for win-type alerts (breakouts, surges,
        milestones). Off by default.
      </p>
      <select
        aria-label="Wins channel"
        data-testid="wins-channel-select"
        value={winsChannelId ?? OFF}
        disabled={disabled}
        onChange={(e) => handleSelect(e.target.value)}
        className="glass-input w-full max-w-xs rounded-lg px-3 py-2 text-sm disabled:opacity-50"
      >
        <option value={OFF}>Off (no Wins channel)</option>
        {options.map((c) => (
          <option key={c.id} value={c.id}>
            {c.name}
          </option>
        ))}
      </select>
    </GlassCard>
  );
}
