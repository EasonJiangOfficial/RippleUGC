"use client";

/**
 * MessagingIntegrationCard — one messaging platform (Discord or Slack) inside
 * the shared Messaging Integrations section (MessagingSettingsCard).
 *
 * Rendered on BOTH org lenses. `lens` swaps the one-line purpose blurb only —
 * see PURPOSE_BY_LENS — because a COMMUNITY org has no held-post/approval
 * queue. WHICH platforms a lens gets is decided by the caller from
 * MESSAGING_PLATFORMS_BY_LENS, not here.
 *
 * Not connected → a "Connect <platform>" button that starts the OAuth flow
 * (GET /api/oauth/discord | /api/oauth/slack — built in parallel; we link to the
 * start URLs). Connected → a "Connected" badge plus the per-creator
 * ChannelMappingTable. Loads { connected, creators, mappings } from the channel
 * route and { connected, channels } from the available-channels route; an empty
 * live list is treated as "pending" so the table degrades gracefully.
 *
 * Discord additionally offers DiscordManualSetup — invite the bot via the
 * install link, then paste the server ID (+ optional default channel) — as an
 * alternative to OAuth. A successful manual save calls back into `load`, which
 * flips the card to connected exactly like the OAuth redirect does.
 *
 * Design system: GlassCard section, themed tokens, lucide brand glyphs.
 */

import { useCallback, useEffect, useState } from "react";
import { CheckCircle2, MessageSquare, Hash, Link2, Send } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { Spinner } from "@/components/ui/Spinner";
import { useToast } from "@/lib/toast-context";
import { ChannelMappingTable } from "@/components/brand/messaging/ChannelMappingTable";
import { DiscordManualSetup } from "@/components/brand/messaging/DiscordManualSetup";
import { SharedFeedbackChannelPicker } from "@/components/brand/messaging/SharedFeedbackChannelPicker";
import {
  type AvailableChannel,
  type AvailableChannelsResponse,
  type ChannelMapping,
  type ChannelsResponse,
  type MessagingCreator,
  type MessagingLens,
  type MessagingPlatform,
} from "@/lib/approval/messaging-types";

interface MessagingIntegrationCardProps {
  readonly platform: MessagingPlatform;
  /**
   * Which org lens is rendering this card. COPY ONLY — it does not change the
   * chrome, the controls, or the endpoints. Defaults to the brand wording.
   */
  readonly lens?: MessagingLens;
}

/**
 * The one-line "what this connection is for" blurb under the platform name.
 *
 * A COMMUNITY org is metrics-only: it has no Post Approval card
 * (components/settings/CommunitySettingsSections) and no held-post queue at
 * all, so the brand's "Send held posts … for Approve / Reject" would name a
 * feature the reader does not have.
 */
const PURPOSE_BY_LENS: Record<MessagingLens, (label: string) => string> = {
  brand: (label) => `Send held posts to ${label} for Approve / Reject.`,
  community: (label) =>
    `Send each member their daily digest and alerts in ${label}.`,
};

const META: Record<
  MessagingPlatform,
  { label: string; icon: typeof MessageSquare; oauthPath: string; accent: string }
> = {
  DISCORD: {
    label: "Discord",
    icon: MessageSquare,
    oauthPath: "/api/oauth/discord",
    accent: "text-[var(--color-primary)]",
  },
  SLACK: {
    label: "Slack",
    icon: Hash,
    oauthPath: "/api/oauth/slack",
    accent: "text-[var(--color-success)]",
  },
};

/** Section label — micro caps mono, the spec's label voice. */
const SECTION_LABEL = "mb-3 text-[11px] font-semibold uppercase tracking-[0.14em] text-themed-muted";

export function MessagingIntegrationCard({
  platform,
  lens = "brand",
}: MessagingIntegrationCardProps) {
  const meta = META[platform];
  const Icon = meta.icon;
  const slug = platform.toLowerCase();
  const toast = useToast();

  const [loading, setLoading] = useState(true);
  const [sendingDigest, setSendingDigest] = useState(false);
  const [connected, setConnected] = useState(false);
  const [creators, setCreators] = useState<readonly MessagingCreator[]>([]);
  const [mappings, setMappings] = useState<readonly ChannelMapping[]>([]);
  const [channels, setChannels] = useState<readonly AvailableChannel[]>([]);
  const [channelsPending, setChannelsPending] = useState(false);
  const [feedbackChannelId, setFeedbackChannelId] = useState<string | null>(null);
  const [feedbackChannelName, setFeedbackChannelName] = useState<string | null>(
    null,
  );

  const load = useCallback(async () => {
    try {
      const [chRes, availRes, feedbackRes] = await Promise.all([
        fetch(`/api/brand/messaging/${slug}/channels`, { cache: "no-store" }),
        fetch(`/api/brand/messaging/${slug}/available-channels`, {
          cache: "no-store",
        }),
        fetch(`/api/brand/messaging/${slug}/feedback-channel`, {
          cache: "no-store",
        }),
      ]);

      if (chRes.ok) {
        const data = (await chRes.json()) as ChannelsResponse;
        setConnected(!!data.connected);
        setCreators(data.creators ?? []);
        setMappings(data.mappings ?? []);
      }
      // available-channels (real backend): { connected, channels }. A populated
      // list → render the live <select>. Otherwise (workspace not connected for
      // listing, creds unset, or a 502 upstream failure) there's no live list
      // yet, so flag "pending": the table shows a graceful hint and still keeps
      // any existing per-creator mappings. We read the body even on a 502 so an
      // upstream failure degrades to the pending state rather than vanishing.
      const avail = (await availRes
        .json()
        .catch(() => null)) as AvailableChannelsResponse | null;
      const liveChannels = avail?.channels ?? [];
      setChannels(liveChannels);
      setChannelsPending(liveChannels.length === 0);
      // Shared feedback channel (optional, off by default). A failed read just
      // leaves the picker at "Off" — degrades like the other loads.
      if (feedbackRes.ok) {
        const feedback = (await feedbackRes.json().catch(() => null)) as {
          feedbackChannelId?: string | null;
          feedbackChannelName?: string | null;
        } | null;
        setFeedbackChannelId(feedback?.feedbackChannelId ?? null);
        setFeedbackChannelName(feedback?.feedbackChannelName ?? null);
      }
    } catch {
      // Surface nothing destructive — a failed load just renders the connect CTA.
    } finally {
      setLoading(false);
    }
  }, [slug]);

  useEffect(() => {
    void load();
  }, [load]);

  // Fire the daily-digest sweep for THIS org right now (force=true → re-sends
  // even for creators already sent today). Backend scopes to the caller's org.
  const sendDigestNow = useCallback(async () => {
    setSendingDigest(true);
    try {
      const res = await fetch("/api/brand/messaging/discord/send-digest-now", {
        method: "POST",
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        sent?: number;
      };
      if (res.ok && data.ok) {
        const n = data.sent ?? 0;
        toast.success(
          n === 0
            ? "No opted-in creators with mapped channels"
            : `Daily digest sent to ${n} creator${n === 1 ? "" : "s"}`,
        );
      } else {
        toast.error("Could not send digests. Check the Discord connection");
      }
    } catch {
      toast.error("Could not send digests");
    } finally {
      setSendingDigest(false);
    }
  }, [toast]);

  return (
    // `surface-card` already supplies the fill, the hairline and radius 0 —
    // the extra `border border-themed rounded-2xl` was re-declaring both.
    <div className="surface-card p-5">
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <Icon className={`h-5 w-5 ${meta.accent}`} />
          <div>
            <h3 className="text-body-sm font-semibold text-themed">
              {meta.label}
            </h3>
            <p className="text-body-sm text-themed-dim">
              {PURPOSE_BY_LENS[lens](meta.label)}
            </p>
          </div>
        </div>

        {loading ? (
          <Spinner size="sm" />
        ) : connected ? (
          // Status is typographic, never a filled pill (visual spec § Status).
          <span
            data-testid={`${slug}-connected`}
            className="inline-flex items-center gap-1.5 rounded-full bg-[color-mix(in_srgb,var(--color-success)_12%,transparent)] text-[var(--color-success)] px-2.5 py-1 text-xs font-medium"
          >
            <CheckCircle2 className="h-3.5 w-3.5" />
            Connected
          </span>
        ) : (
          // OAuth start route (built in parallel). A plain link navigates the
          // browser into the provider's consent screen.
          <a href={meta.oauthPath} data-testid={`connect-${slug}`}>
            <Button variant="secondary" size="sm" type="button">
              <Link2 className="h-4 w-4 mr-1.5" />
              Connect {meta.label}
            </Button>
          </a>
        )}
      </div>

      {!loading && platform === "DISCORD" && (
        <DiscordManualSetup connected={connected} onConnected={load} />
      )}

      {!loading && connected && (
        <div className="mt-5 border-t border-themed pt-5">
          <p className={SECTION_LABEL}>Channel mapping</p>
          <ChannelMappingTable
            platform={platform}
            creators={creators}
            channels={channels}
            mappings={mappings}
            pending={channelsPending}
            onChanged={load}
          />
        </div>
      )}

      {!loading && connected && (
        <div className="mt-5 border-t border-themed pt-5">
          <p className={SECTION_LABEL}>Shared feedback channel</p>
          <SharedFeedbackChannelPicker
            platform={platform}
            channels={channels}
            pending={channelsPending}
            feedbackChannelId={feedbackChannelId}
            feedbackChannelName={feedbackChannelName}
            onChanged={load}
          />
        </div>
      )}

      {!loading && connected && platform === "DISCORD" && (
        <div className="mt-5 border-t border-themed pt-5">
          <p className={SECTION_LABEL}>Daily digest</p>
          <div className="flex items-center justify-between gap-3">
            <p className="text-body-sm text-themed-dim">
              Creates today&apos;s planner rows, builds each creator&apos;s digest
              (roadmap, wins, videos by brand), and sends it now.
            </p>
            <Button
              variant="secondary"
              size="sm"
              type="button"
              onClick={sendDigestNow}
              isLoading={sendingDigest}
              disabled={sendingDigest}
              className="shrink-0"
              data-testid="discord-send-digest-now"
            >
              {!sendingDigest && <Send className="h-4 w-4 mr-1.5" />}
              Send daily digest
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
