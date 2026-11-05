"use client";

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
import { Toggle } from "@/components/ui/Toggle";
import { Button } from "@/components/ui/Button";
import { SelectField } from "@/components/ui/SelectField";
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
  /** Set when Discord refused or failed the channel listing (401/403/other). */
  listError?: string;
}

interface WinsChannelResponse {
  connected: boolean;
  channels: readonly AvailableChannel[];
  listError?: string;
  winsChannelId: string | null;
  winsChannelName: string | null;
}

const TARGET_WINS = "wins";
const TARGET_CREATORS = "creators";
/** Every routing picker's width (fits a typical "#channel" label). */
const ROUTING_PICKER_WIDTH = "w-48 max-w-full";

const SENTINEL_LABEL: Record<string, string> = {
  [TARGET_WINS]: "Wins channel",
  [TARGET_CREATORS]: "Each creator's channel",
};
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
  const [listFailed, setListFailed] = useState(false);
  const [reloading, setReloading] = useState(false);

  // `loading` starts true; a Retry reload keeps the card on screen.
  const load = useCallback(async () => {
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
      let failed = !!json.listError;

      if (winsRes.ok) {
        const winsJson: WinsChannelResponse = await winsRes.json();
        setWinsChannelId(winsJson.winsChannelId ?? null);
        setWinsChannelName(winsJson.winsChannelName ?? null);
        if (!json.connected && winsJson.connected) setConnected(true);
        if (json.channels.length === 0 && winsJson.channels?.length) {
          setChannels(winsJson.channels);
          failed = false;
        }
      }
      setListFailed(failed);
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
        <Route className="h-5 w-5 text-[var(--color-primary)]" />
        <h2 className="text-heading-3 text-themed">Auto-ping routing</h2>
      </div>
      <p className="mb-4 text-body text-themed-muted">
        Automatically post alerts to Discord. Off by default: turn on only the
        ones you want. Wins go to a shared channel; creator alerts go to each
        creator&apos;s own channel.
      </p>

      {listFailed ? (
        // Never an empty picker that reads as "no channels" (2026-10-22).
        <div className="mb-4 flex items-center gap-3">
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
      ) : null}

      <div className="mb-5">
        <h3 className="mb-2 text-[11px] font-semibold uppercase tracking-[0.14em] text-themed-muted">
          Wins
        </h3>
        <div className="space-y-2">
          <div className="border border-[var(--hairline)] px-3 py-2">
            <label
              htmlFor="wins-channel-select"
              className="mb-1 block text-body-sm font-medium text-themed"
            >
              Wins channel
            </label>
            <p className="mb-2 text-body-sm text-themed-dim">
              Celebration channel for win-type alerts. Off by default.
            </p>
            <SelectField
              id="wins-channel-select"
              aria-label="Wins channel"
              data-testid="wins-channel-select"
              value={winsChannelId ?? WINS_OFF}
              disabled={winsChannelDisabled}
              onValueChange={(v) => void handleWinsChannelSelect(v)}
              className="max-w-xs"
              options={[
                { value: WINS_OFF, label: "Off (no Wins channel)" },
                ...winsChannelOptions.map((c) => ({ value: c.id, label: `#${c.name}` })),
              ]}
            />
          </div>
          {WINS_ALERT_TYPES.map((type) => (
            <RoutingRow
              key={type}
              type={type}
              config={routing[type]}
              channels={winsChannelOptions}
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
        channels={winsChannelOptions}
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
      <h3 className="mb-2 text-[11px] font-semibold uppercase tracking-[0.14em] text-themed-muted">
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
  const listed = [
    isWin
      ? { value: TARGET_WINS, label: SENTINEL_LABEL[TARGET_WINS] }
      : { value: TARGET_CREATORS, label: SENTINEL_LABEL[TARGET_CREATORS] },
    ...channels.map((c) => ({ value: c.id, label: `#${c.name}` })),
  ];
  // A saved target missing from the list (the other group's sentinel, a
  // failed listing, a deleted channel) still reads as set, never a blank
  // trigger.
  const options =
    config.target && !listed.some((o) => o.value === config.target)
      ? [
          ...listed,
          {
            value: config.target,
            label: SENTINEL_LABEL[config.target] ?? "Saved channel (unavailable)",
          },
        ]
      : listed;
  const selectedLabel = options.find((o) => o.value === config.target)?.label;

  return (
    <div className="flex flex-wrap items-center justify-between gap-3 border border-[var(--hairline)] px-3 py-2">
      <span className="text-body-sm font-medium text-themed">
        {ALERT_TYPE_LABEL[type]}
      </span>
      <div className="flex min-w-0 max-w-full items-center gap-3">
        <SelectField
          aria-label={`${ALERT_TYPE_LABEL[type]} target`}
          data-testid={`routing-target-${type}`}
          value={config.target}
          disabled={saving || !config.autoPing}
          onValueChange={(v) => onChange(type, { ...config, target: v })}
          // One fixed width on every row, so the pickers read as one aligned
          // column; a long label truncates and shows in full on hover.
          className={ROUTING_PICKER_WIDTH}
          title={selectedLabel}
          options={options}
        />
        {/* The canonical Toggle. This row used to hand-roll its own switch
            (map §3A #13) — same role/aria/testId contract, one implementation. */}
        <Toggle
          checked={config.autoPing}
          onChange={(next) => onChange(type, { ...config, autoPing: next })}
          ariaLabel={`Auto-ping ${ALERT_TYPE_LABEL[type]}`}
          testId={`routing-toggle-${type}`}
          disabled={saving}
        />
      </div>
    </div>
  );
}
