"use client";

/**
 * SharedFeedbackChannelPicker — the optional campaign-wide feedback channel
 * for one messaging platform (brand settings, Auto Feedback).
 *
 * A single dropdown (the standard SelectField) over the connected workspace's channels (the same
 * available-channels list the per-creator mapping uses). Picking a channel
 * PUTs { channelId, channelName } to
 * /api/brand/messaging/[platform]/feedback-channel; picking "Off" PUTs
 * { channelId: null } to turn community posting off (the default).
 *
 * When set, every rejection WITH a reason also posts a bot message to that
 * channel so every creator on the campaign can learn from the feedback. The
 * per-creator approval routing is untouched.
 *
 * Degrades gracefully like ChannelMappingTable: while the live channel list
 * is pending, the currently saved channel is still offered (and clearable).
 */

import { useState } from "react";
import { SelectField } from "@/components/ui/SelectField";
import { useToast } from "@/lib/toast-context";
import type {
  AvailableChannel,
  MessagingPlatform,
} from "@/lib/approval/messaging-types";

interface SharedFeedbackChannelPickerProps {
  readonly platform: MessagingPlatform;
  readonly channels: readonly AvailableChannel[];
  /** True when the live channel list isn't available yet. */
  readonly pending: boolean;
  /** The currently saved shared feedback channel (null = off). */
  readonly feedbackChannelId: string | null;
  readonly feedbackChannelName: string | null;
  /** Refetch the parent's state after a successful save. */
  readonly onChanged: () => void;
}

const OFF = "";

export function SharedFeedbackChannelPicker({
  platform,
  channels,
  pending,
  feedbackChannelId,
  feedbackChannelName,
  onChanged,
}: SharedFeedbackChannelPickerProps) {
  const toast = useToast();
  const [saving, setSaving] = useState(false);

  // Keep the saved channel selectable even when the live list is pending or
  // no longer contains it (renamed/archived) so the brand can see + clear it.
  const options: AvailableChannel[] = (() => {
    const hasCurrent =
      feedbackChannelId != null &&
      channels.some((c) => c.id === feedbackChannelId);
    if (feedbackChannelId != null && !hasCurrent) {
      return [
        {
          id: feedbackChannelId,
          name: feedbackChannelName ?? feedbackChannelId,
        },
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
          : options.find((c) => c.id === channelId)?.name ?? null;
      const res = await fetch(
        `/api/brand/messaging/${platform.toLowerCase()}/feedback-channel`,
        {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            channelId: channelId === OFF ? null : channelId,
            channelName,
          }),
        },
      );
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(
          typeof data?.error === "string"
            ? data.error
            : "Failed to update the shared feedback channel",
        );
      }
      toast.success(
        channelId === OFF
          ? "Shared feedback channel turned off"
          : `Shared feedback will post to ${channelName ?? channelId}`,
      );
      onChanged();
    } catch (err) {
      toast.error(
        err instanceof Error
          ? err.message
          : "Failed to update the shared feedback channel",
      );
    } finally {
      setSaving(false);
    }
  };

  const disabled = saving || (options.length === 0 && feedbackChannelId == null);

  return (
    <div className="space-y-2">
      <p className="text-body-sm text-themed-dim">
        Optional: post rejection feedback into one shared channel so every
        creator on the UGC deal can learn from it. Off by default. Creators
        still get their own decision message and email as before.
      </p>
      {pending && options.length === 0 && (
        <p className="text-body-sm text-themed-dim">
          The live channel list will appear once your{" "}
          {platform === "DISCORD" ? "Discord" : "Slack"} integration finishes
          connecting.
        </p>
      )}
      <SelectField
        aria-label="Shared feedback channel"
        data-testid={`feedback-channel-select-${platform.toLowerCase()}`}
        value={feedbackChannelId ?? OFF}
        disabled={disabled}
        onValueChange={handleSelect}
        className="max-w-xs"
        options={[
          { value: OFF, label: "Off (no shared feedback)" },
          ...options.map((c) => ({
            value: c.id,
            label: platform === "SLACK" ? `#${c.name}` : c.name,
          })),
        ]}
      />
    </div>
  );
}
