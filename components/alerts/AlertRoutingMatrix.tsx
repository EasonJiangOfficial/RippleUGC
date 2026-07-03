"use client";

/**
 * AlertRoutingMatrix — the per-alert-type Discord AUTO-PING grid on the Alerts
 * page (Phase 2). Shown only when the org's Discord is connected.
 *
 * Two sections: WINS (celebrations → the shared Wins channel) and creator
 * alerts (roadmap/to-do/campaign changes → each creator's own channel). Each
 * row has an auto-ping toggle + a target <select>. Changes PATCH
 * /api/brand/messaging/discord/alert-routing (a partial merge — only the edited
 * type is sent). Everything is OFF by default, so connecting Discord changes no
 * behaviour until the org opts a type in.
 *
 * MONEY-FREE — it only ever reads/writes { autoPing, target } per alert type.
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

/** Special (non-channel-id) target values. */
const TARGET_WINS = "wins";
const TARGET_CREATORS = "creators";

export function AlertRoutingMatrix() {
  const toast = useToast();
  const [loading, setLoading] = useState(true);
  const [connected, setConnected] = useState(false);
  const [channels, setChannels] = useState<readonly AvailableChannel[]>([]);
  const [routing, setRouting] = useState<RoutingMap | null>(null);
  const [savingType, setSavingType] = useState<RoutableAlertType | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/brand/messaging/discord/alert-routing");
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json: RoutingResponse = await res.json();
      setConnected(!!json.connected);
      setChannels(json.channels ?? []);
      setRouting(json.routing);
    } catch {
      // Silent — the matrix just stays hidden; it's optional config.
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
      // Optimistic update — reverted on failure.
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
        setRouting(prev); // revert
        toast.error(
          err instanceof Error ? err.message : "Failed to save alert routing",
        );
      } finally {
        setSavingType(null);
      }
    },
    [routing, toast],
  );

  if (loading || !routing) return null;
  if (!connected) return null;

  return (
    <GlassCard>
      <div className="mb-4 flex items-center gap-3 border-b border-themed pb-4">
        <Route className="h-5 w-5 text-indigo-500 dark:text-indigo-400" />
        <h2 className="text-base font-semibold text-themed">
          Auto-ping routing
        </h2>
      </div>
      <p className="mb-4 text-sm text-themed-muted">
        Automatically post alerts to Discord. Off by default — turn on only the
        ones you want. Wins go to a shared channel; creator alerts go to each
        creator&apos;s own channel.
      </p>

      <RoutingSection
        heading="Wins"
        types={WINS_ALERT_TYPES}
        routing={routing}
        channels={channels}
        savingType={savingType}
        onChange={persist}
      />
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
        <select
          aria-label={`${ALERT_TYPE_LABEL[type]} target`}
          data-testid={`routing-target-${type}`}
          value={config.target}
          disabled={saving || !config.autoPing}
          onChange={(e) =>
            onChange(type, { ...config, target: e.target.value })
          }
          className="glass-input rounded-lg px-2 py-1 text-sm disabled:opacity-50"
        >
          {isWin ? (
            <option value={TARGET_WINS}>Wins channel</option>
          ) : (
            <option value={TARGET_CREATORS}>Each creator&apos;s channel</option>
          )}
          {channels.map((c) => (
            <option key={c.id} value={c.id}>
              #{c.name}
            </option>
          ))}
        </select>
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
              ? "bg-indigo-500"
              : "bg-gray-300 dark:bg-gray-600"
          }`}
        >
          <span
            className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${
              config.autoPing ? "translate-x-6" : "translate-x-1"
            }`}
          />
        </button>
      </div>
    </div>
  );
}
