"use client";

/**
 * ChannelMappingTable — per-creator channel mapping for one platform (R1).
 *
 * Each creator in the brand's roster gets a <select> of the connected
 * workspace's channels. Choosing a channel PUTs { creatorUserId, channelId,
 * channelName } to /api/brand/messaging/[platform]/channels; choosing the blank
 * "— No channel —" option DELETEs the mapping (the creator falls back to the
 * default / on-site backstop). The select is keyed to the creator so a creator's
 * post is only ever routed to their OWN channel, never another's.
 *
 * Degrades gracefully: when the provider's channel listing isn't wired yet
 * (`pending`), any existing mapping is still shown (and removable), and a hint
 * explains the live list will appear once the integration finishes.
 *
 * Design system: `components/ui/Table` (V2.1 raised frame + hairline rules),
 * themed glass-input selects, dark-mode-correct.
 */

import { useState } from "react";
import { Table, type TableColumn } from "@/components/ui/Table";
import { useToast } from "@/lib/toast-context";
import {
  messagingCreatorName,
  type AvailableChannel,
  type ChannelMapping,
  type MessagingCreator,
  type MessagingPlatform,
} from "@/lib/approval/messaging-types";

interface ChannelMappingTableProps {
  readonly platform: MessagingPlatform;
  readonly creators: readonly MessagingCreator[];
  readonly channels: readonly AvailableChannel[];
  readonly mappings: readonly ChannelMapping[];
  /** True when the live channel list isn't available yet (foundation stub). */
  readonly pending: boolean;
  /** Refetch the parent's mappings after a successful PUT/DELETE. */
  readonly onChanged: () => void;
}

const NO_CHANNEL = "";

export function ChannelMappingTable({
  platform,
  creators,
  channels,
  mappings,
  pending,
  onChanged,
}: ChannelMappingTableProps) {
  const toast = useToast();
  const [savingId, setSavingId] = useState<string | null>(null);

  const mappingFor = (creatorUserId: string): ChannelMapping | undefined =>
    mappings.find((m) => m.creatorUserId === creatorUserId);

  // Channels the brand can choose. When the live list is pending we still offer
  // the creator's currently-mapped channel as an option so the select reflects
  // (and can clear) the existing mapping.
  const optionsFor = (creatorUserId: string): AvailableChannel[] => {
    const current = mappingFor(creatorUserId);
    if (channels.length > 0) {
      const hasCurrent =
        current && channels.some((c) => c.id === current.channelId);
      if (current && !hasCurrent) {
        return [
          { id: current.channelId, name: current.channelName ?? current.channelId },
          ...channels,
        ];
      }
      return [...channels];
    }
    return current
      ? [{ id: current.channelId, name: current.channelName ?? current.channelId }]
      : [];
  };

  const handleSelect = async (
    creator: MessagingCreator,
    channelId: string,
    options: AvailableChannel[],
  ) => {
    setSavingId(creator.id);
    try {
      if (channelId === NO_CHANNEL) {
        const res = await fetch(
          `/api/brand/messaging/${platform.toLowerCase()}/channels`,
          {
            method: "DELETE",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ creatorUserId: creator.id }),
          },
        );
        if (!res.ok) throw new Error("Failed to remove mapping");
        toast.success(`Cleared channel for ${messagingCreatorName(creator)}`);
      } else {
        const channelName =
          options.find((c) => c.id === channelId)?.name ?? null;
        const res = await fetch(
          `/api/brand/messaging/${platform.toLowerCase()}/channels`,
          {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              creatorUserId: creator.id,
              channelId,
              channelName,
            }),
          },
        );
        if (!res.ok) {
          const data = await res.json().catch(() => ({}));
          throw new Error(
            typeof data?.error === "string" ? data.error : "Failed to map channel",
          );
        }
        toast.success(`Mapped ${messagingCreatorName(creator)} → ${channelName ?? channelId}`);
      }
      onChanged();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to update mapping");
    } finally {
      setSavingId(null);
    }
  };

  if (creators.length === 0) {
    return (
      <p className="text-body-sm text-themed-dim">
        No creators in your roster yet. Once creators join your brand, map each
        one to a channel here.
      </p>
    );
  }

  const columns: TableColumn<MessagingCreator>[] = [
    {
      key: "creator",
      header: "Creator",
      render: (creator) => messagingCreatorName(creator),
    },
    {
      key: "channel",
      header: "Channel",
      render: (creator) => {
        const current = mappingFor(creator.id);
        const options = optionsFor(creator.id);
        return (
          <select
            aria-label={`Channel for ${messagingCreatorName(creator)}`}
            data-testid={`channel-select-${creator.id}`}
            value={current?.channelId ?? NO_CHANNEL}
            disabled={options.length === 0 || savingId === creator.id}
            onChange={(e) => handleSelect(creator, e.target.value, options)}
            className="glass-input w-full max-w-xs px-3 py-2 text-body-sm disabled:opacity-50"
          >
            <option value={NO_CHANNEL}>No channel</option>
            {options.map((c) => (
              <option key={c.id} value={c.id}>
                {platform === "SLACK" ? `#${c.name}` : c.name}
              </option>
            ))}
          </select>
        );
      },
    },
  ];

  return (
    <div className="space-y-2">
      {pending && (
        <p className="text-body-sm text-themed-dim">
          The live channel list will appear once your {platform === "DISCORD" ? "Discord" : "Slack"}{" "}
          integration finishes connecting. Existing mappings are shown below.
        </p>
      )}
      <div className="rounded-xl border border-themed overflow-hidden">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-themed bg-[var(--surface-hover)]">
              <th className="text-left font-medium text-themed-muted px-4 py-2.5">
                Creator
              </th>
              <th className="text-left font-medium text-themed-muted px-4 py-2.5">
                Channel
              </th>
            </tr>
          </thead>
          <tbody>
            {creators.map((creator) => {
              const current = mappingFor(creator.id);
              const options = optionsFor(creator.id);
              const disabled = options.length === 0;
              return (
                <tr
                  key={creator.id}
                  data-testid="channel-mapping-row"
                  className="border-b border-themed last:border-b-0"
                >
                  <td className="px-4 py-2.5 text-themed">
                    {messagingCreatorName(creator)}
                  </td>
                  <td className="px-4 py-2.5">
                    <select
                      aria-label={`Channel for ${messagingCreatorName(creator)}`}
                      data-testid={`channel-select-${creator.id}`}
                      value={current?.channelId ?? NO_CHANNEL}
                      disabled={disabled || savingId === creator.id}
                      onChange={(e) =>
                        handleSelect(creator, e.target.value, options)
                      }
                      className="glass-input w-full max-w-xs px-3 py-2 text-sm rounded-lg disabled:opacity-50"
                    >
                      <option value={NO_CHANNEL}>No channel</option>
                      {options.map((c) => (
                        <option key={c.id} value={c.id}>
                          {platform === "SLACK" ? `#${c.name}` : c.name}
                        </option>
                      ))}
                    </select>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
