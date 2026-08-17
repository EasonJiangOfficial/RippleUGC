"use client";

import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/shadcn/select";

/**
 * AlertRoutingMatrix — Discord auto-ping routing on the Alerts page (Phase 2).
 * Shown only when the org's Discord is connected.
 *
 * One card: WINS (shared celebration channel + view-milestone auto-ping) and
 * creator alerts (roadmap/to-do/campaign changes -> each creator's channel).
 * Changes PATCH /api/brand/messaging/discord/alert-routing (partial merge) and
 * PUT /api/brand/messaging/discord/wins-channel for the shared wins channel.
 *
 * MONEY-FREE — only reads/writes { autoPing, target } per alert type + channel id.
 */
import { useCallback, useEffect, useState } from "react";
import { Route } from "lucide-react";
import { GlassCard } from "@/components/ui/GlassCard";
import { useToast } from "@/lib/toast-context";
import type { AvailableChannel } from "@/lib/approval/messaging-types";
import {
  WINS_ALERT_TYPES,
  CREATOR_ALERT_TYPES,
  ALERT_TYPE_LABEL,
  alertGroup,
  type RoutableAlertType,
  type AlertRouteConfig,
} from "@/lib/alerts/alert-routing";

type RoutingMap = Record<RoutableAlertType, AlertRouteConfig>;

interface RoutingResponse {
  connected: boolean;
  channels: readonly AvailableChannel[];
  routing: RoutingMap;
}

interface WinsChannelResponse {
  connected: boolean;
  channels: readonly AvailableChannel[];
  winsChannelId: string | null;
  winsChannelName: string | null;
}

const TARGET_WINS = "wins";
const TARGET_CREATORS = "creators";
const WINS_OFF = "";

export function AlertRoutingMatrix() {
  const toast = useToast();
  const [loading, setLoading] = useState(true);
  const [connected, setConnected] = useState(false);
  const [channels, setChannels] = useState<readonly AvailableChannel[]>([]);
  const [routing, setRouting] = useState<RoutingMap | null>(null);
  const [savingType, setSavingType] = useState<RoutableAlertType | null>(null);
  const [winsChannelId, setWinsChannelId] = useState<string | null>(null);
  const [winsChannelName, setWinsChannelName] = useState<string | null>(null);
  const [savingWinsChannel, setSavingWinsChannel] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [routingRes, winsRes] = await Promise.all([
        fetch("/api/brand/messaging/discord/alert-routing"),
        fetch("/api/brand/messaging/discord/wins-channel"),
      ]);
      if (!routingRes.ok) throw new Error(`HTTP ${routingRes.status}`);
      const json: RoutingResponse = await routingRes.json();
      setConnected(!!json.connected);
      setChannels(json.channels ?? []);
      setRouting(json.routing);

      if (winsRes.ok) {
        const winsJson: WinsChannelResponse = await winsRes.json();
        setWinsChannelId(winsJson.winsChannelId ?? null);
        setWinsChannelName(winsJson.winsChannelName ?? null);
        if (!json.connected && winsJson.connected) setConnected(true);
        if (json.channels.length === 0 && winsJson.channels?.length) {
          setChannels(winsJson.channels);
        }
      }
    } catch {
      // Silent — optional config.
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const persist = useCallback(
    async (type: RoutableAlertType, next: AlertRouteConfig) => {
      setSavingType(type);
      const prev = routing;
      setRouting((r) => (r ? { ...r, [type]: next } : r));
      try {
        const res = await fetch(
          "/api/brand/messaging/discord/alert-routing",
          {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ routing: { [type]: next } }),
          },
        );
        if (!res.ok) {
          const data = await res.json().catch(() => ({}));
          throw new Error(
            typeof data?.error === "string" ? data.error : "Failed to save",
          );
        }
        const json: { routing?: RoutingMap } = await res.json();
        if (json.routing) setRouting(json.routing);
      } catch (err) {
        setRouting(prev);
        toast.error(
          err instanceof Error ? err.message : "Failed to save alert routing",
        );
      } finally {
        setSavingType(null);
      }
    },
    [routing, toast],
  );

  const winsChannelOptions: AvailableChannel[] = (() => {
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

  const handleWinsChannelSelect = async (channelId: string) => {
    setSavingWinsChannel(true);
    try {
      const channelName =
        channelId === WINS_OFF
          ? null
          : (winsChannelOptions.find((c) => c.id === channelId)?.name ?? null);
      const res = await fetch("/api/brand/messaging/discord/wins-channel", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          channelId: channelId === WINS_OFF ? null : channelId,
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
      setWinsChannelId(channelId === WINS_OFF ? null : channelId);
      setWinsChannelName(channelName);
      toast.success(
        channelId === WINS_OFF
          ? "Wins channel turned off"
          : `Wins will post to ${channelName ?? channelId}`,
      );
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : "Failed to update the Wins channel",
      );
    } finally {
      setSavingWinsChannel(false);
    }
  };

  if (loading || !routing) return null;
  if (!connected) return null;

  const winsChannelDisabled =
    savingWinsChannel ||
    (winsChannelOptions.length === 0 && winsChannelId == null);

  return (
    <GlassCard>
      <div className="mb-4 flex items-center gap-3 border-b border-themed pb-4">
        <Route className="h-5 w-5 text-[var(--link)]" />
        <h2 className="text-base font-semibold text-themed">
          Auto-ping routing
        </h2>
      </div>
      <p className="mb-4 text-sm text-themed-muted">
        Automatically post alerts to Discord. Off by default — turn on only the
        ones you want. Wins go to a shared channel; creator alerts go to each
        creator&apos;s own channel.
      </p>

      <div className="mb-5">
        <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-themed-muted">
          Wins
        </h3>
        <div className="space-y-2">
          <div className="rounded-lg border border-themed px-3 py-2">
            <label
              htmlFor="wins-channel-select"
              className="mb-1 block text-sm font-medium text-themed"
            >
              Wins channel
            </label>
            <p className="mb-2 text-xs text-themed-dim">
              Celebration channel for win-type alerts. Off by default.
            </p>
            <Select value={(winsChannelId ?? WINS_OFF) || "__empty__"} onValueChange={(v) => void handleWinsChannelSelect(v)} disabled={winsChannelDisabled}>
              <SelectTrigger className="glass-input w-full max-w-xs rounded-lg px-3 py-2 text-sm disabled:opacity-50" id="wins-channel-select" aria-label="Wins channel">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>

              <SelectItem value={WINS_OFF}>Off (no Wins channel)</SelectItem>
              {winsChannelOptions.map((c) => (
                <SelectItem key={c.id} value={c.id}>
                  {c.name}
                </SelectItem>
              ))}
                          </SelectContent>
            </Select>
          </div>
          {WINS_ALERT_TYPES.map((type) => (
            <RoutingRow
              key={type}
              type={type}
              config={routing[type]}
              channels={channels}
              saving={savingType === type}
              onChange={persist}
            />
          ))}
        </div>
      </div>

      <RoutingSection
        heading="Creator alerts"
        types={CREATOR_ALERT_TYPES}
        routing={routing}
        channels={channels}
        savingType={savingType}
        onChange={persist}
      />
    </GlassCard>
  );
}

interface RoutingSectionProps {
  heading: string;
  types: readonly RoutableAlertType[];
  routing: RoutingMap;
  channels: readonly AvailableChannel[];
  savingType: RoutableAlertType | null;
  onChange: (type: RoutableAlertType, next: AlertRouteConfig) => void;
}

function RoutingSection({
  heading,
  types,
  routing,
  channels,
  savingType,
  onChange,
}: RoutingSectionProps) {
  return (
    <div className="mb-5 last:mb-0">
      <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-themed-muted">
        {heading}
      </h3>
      <div className="space-y-2">
        {types.map((type) => (
          <RoutingRow
            key={type}
            type={type}
            config={routing[type]}
            channels={channels}
            saving={savingType === type}
            onChange={onChange}
          />
        ))}
      </div>
    </div>
  );
}

interface RoutingRowProps {
  type: RoutableAlertType;
  config: AlertRouteConfig;
  channels: readonly AvailableChannel[];
  saving: boolean;
  onChange: (type: RoutableAlertType, next: AlertRouteConfig) => void;
}

function RoutingRow({
  type,
  config,
  channels,
  saving,
  onChange,
}: RoutingRowProps) {
  const isWin = alertGroup(type) === "wins";

  return (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-themed px-3 py-2">
      <span className="text-sm font-medium text-themed">
        {ALERT_TYPE_LABEL[type]}
      </span>
      <div className="flex items-center gap-3">
        <Select value={config.target || "__empty__"} onValueChange={(v) =>
            onChange(type, { ...config, target: v })} disabled={saving || !config.autoPing}>
          <SelectTrigger className="glass-input rounded-lg px-2 py-1 text-sm disabled:opacity-50" id={`routing-target-${type}`} aria-label={`${ALERT_TYPE_LABEL[type]} target`}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>

          {isWin ? (
            <SelectItem value={TARGET_WINS}>Wins channel</SelectItem>
          ) : (
            <SelectItem value={TARGET_CREATORS}>Each creator&apos;s channel</SelectItem>
          )}
          {channels.map((c) => (
            <SelectItem key={c.id} value={c.id}>
              #{c.name}
            </SelectItem>
          ))}
                  </SelectContent>
        </Select>
        <button
          type="button"
          role="switch"
          aria-checked={config.autoPing}
          aria-label={`Auto-ping ${ALERT_TYPE_LABEL[type]}`}
          data-testid={`routing-toggle-${type}`}
          disabled={saving}
          onClick={() =>
            onChange(type, { ...config, autoPing: !config.autoPing })
          }
          className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors disabled:opacity-50 ${
            config.autoPing
              ? "bg-[var(--accent-fill)]"
              : "bg-[var(--border-strong)]"
          }`}
        >
          <span
            className={`inline-block h-4 w-4 transform rounded-full bg-[var(--accent-fill-label)] transition-transform ${
              config.autoPing ? "translate-x-6" : "translate-x-1"
            }`}
          />
        </button>
      </div>
    </div>
  );
}
