"use client";

import { useCallback, useEffect, useId, useRef, useState } from "react";
import { Trophy } from "lucide-react";
import type { LeaderboardConfig, LeaderboardSettings } from "@/app/api/community/discord-leaderboard/route";
import { useImpersonation } from "@/components/ImpersonationBanner";
import { INSPO_CONNECT_PATH } from "@/components/settings/InspoChannelCard";
import { SettingsCardHeader } from "@/components/settings/SettingsCardHeader";
import { Card } from "@/components/shadcn/card";
import { RippleLoader } from "@/components/shadcn/ripple-loader";
import { Button } from "@/components/ui/Button";
import { DiscordIcon } from "@/components/ui/PlatformIcon";
import { SelectField } from "@/components/ui/SelectField";
import { safeJson } from "@/lib/safe-json";

const API = "/api/community/discord-leaderboard";
type View = LeaderboardSettings | "error" | null;
type ConnectedSettings = Extract<LeaderboardSettings, { connected: true }>;

const DELIVERY_STATUS = {
  POSTING: "Posting…",
  UNCONFIRMED: "Delivery unconfirmed.",
  FAILED: "Could not post. Check the channel and the bot’s permissions.",
};
const LAST_SENT_FORMAT = new Intl.DateTimeFormat("en-US", {
  dateStyle: "medium",
  timeStyle: "short",
  timeZone: "UTC",
});

function LeaderboardForm({
  settings,
  readOnly,
  saving,
  onSave,
  onReload,
  onReconnect,
  needsReload,
}: {
  settings: ConnectedSettings;
  readOnly: boolean;
  saving: boolean;
  onSave: (channelId: string | null) => Promise<boolean>;
  onReload: () => void;
  onReconnect: () => void;
  needsReload: boolean;
}) {
  const channelLabel = useId();
  const [draft, setDraft] = useState<string | null>(null);
  const channelId = draft === null ? settings.channelId : draft || null;
  const channels = settings.channels ?? [];
  const savedChannel = channels.find((channel) => channel.id === settings.channelId);
  const savedChannelMissing = settings.channelId && !savedChannel;
  const noEligibleChannels = !channels.some((channel) => channel.canPost === true);
  const permissionsUnknown = channels.some((channel) => channel.canPost === null);
  const canSave = channelId !== settings.channelId && (channelId === null ||
    (!settings.paused && channels.some((channel) => channel.id === channelId && channel.canPost === true)));

  return (
    <form
      className="space-y-3"
      aria-busy={saving}
      onSubmit={async (event) => {
        event.preventDefault();
        if (saving || readOnly || !canSave) return;
        if (await onSave(channelId)) setDraft(null);
      }}
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <div className="flex min-w-0 items-center gap-2 text-body-sm text-themed">
          <DiscordIcon aria-hidden className="h-4 w-4 shrink-0" />
          <span className="truncate">{settings.guildName ?? "Discord server"}</span>
        </div>
        <span className="text-xs text-themed-muted">Daily at 16:00 UTC</span>
      </div>

      <div className="grid items-end gap-3 sm:grid-cols-[minmax(0,16rem)_auto]">
        <div className="min-w-0 space-y-1.5">
          <label className="block text-xs font-medium text-themed-muted" htmlFor={channelLabel}>Channel</label>
          <SelectField
            id={channelLabel}
            className="w-full min-w-0"
            value={channelId ?? ""}
            disabled={readOnly || saving || ((settings.paused || channels.length === 0) && !settings.channelId)}
            onValueChange={setDraft}
            options={[
              { value: "", label: "Off" },
              ...(savedChannelMissing && settings.channelId ? [{
                value: settings.channelId,
                label: settings.channelName ? `#${settings.channelName}` : "Saved channel",
                disabled: true,
              }] : []),
              ...channels.map((channel) => ({
                value: channel.id,
                label: `#${channel.name}${channel.canPost === true ? "" :
                  channel.canPost === false ? " (missing permissions)" : " (unverified)"}`,
                disabled: settings.paused || channel.canPost !== true,
              })),
            ]}
          />
        </div>
        <Button
          type="submit"
          className="justify-self-start"
          size="sm"
          disabled={readOnly || (!canSave && !saving)}
          aria-disabled={saving || undefined}
        >
          {saving ? "Saving…" : "Save leaderboard"}
        </Button>
      </div>

      {settings.paused && (
        <div className="flex flex-wrap items-center gap-2">
          <p className="text-xs text-themed-muted">
            Posting is paused while the member dashboard or leaderboard is hidden in What people see.
          </p>
          {settings.channels !== null && !needsReload && (
            <Button type="button" size="sm" variant="secondary" allowDuringImpersonation disabled={saving} onClick={onReload}>
              Reload settings
            </Button>
          )}
        </div>
      )}
      {!settings.paused && settings.channelId && (settings.deliveryStatus || settings.lastSentAt) && (
        <p className="text-xs text-themed-muted">
          {settings.deliveryStatus && <span>{DELIVERY_STATUS[settings.deliveryStatus]} </span>}
          {settings.lastSentAt && (
            <>Last posted <time dateTime={settings.lastSentAt}>{LAST_SENT_FORMAT.format(new Date(settings.lastSentAt))} UTC</time>.</>
          )}
        </p>
      )}
      {settings.needsReconnect ? (
        <div className="flex flex-wrap items-center gap-2">
          <p className="text-xs text-themed-muted">Reconnect Discord to grant Ripple’s bot the permissions it needs to post the image.</p>
          <Button type="button" size="sm" variant="secondary" disabled={readOnly || saving} onClick={onReconnect}>
            Reconnect Discord
          </Button>
        </div>
      ) : settings.channels === null || (permissionsUnknown && (noEligibleChannels || savedChannel?.canPost === null)) ? (
        <div className="flex flex-wrap items-center gap-2">
          <p className="text-xs text-themed-muted">
            {settings.channels === null ? "Discord channels couldn’t load." : "The bot’s channel permissions couldn’t be verified."}
          </p>
          <Button type="button" size="sm" variant="secondary" allowDuringImpersonation disabled={saving || needsReload} onClick={onReload}>
            Retry
          </Button>
        </div>
      ) : savedChannelMissing ? (
        <p className="text-xs text-themed-muted">The saved channel is unavailable. Pick another channel or select Off.</p>
      ) : channels.length === 0 ? (
        <p className="text-xs text-themed-muted">There are no available text channels in this server.</p>
      ) : savedChannel?.canPost === false || noEligibleChannels ? (
        <div className="flex flex-wrap items-center gap-2">
          <p className="text-xs text-themed-muted">Allow Ripple’s bot to send messages, embed links, and attach files in the channel.</p>
          {!needsReload && (
            <Button type="button" size="sm" variant="secondary" allowDuringImpersonation disabled={saving} onClick={onReload}>
              Reload channels
            </Button>
          )}
        </div>
      ) : null}
    </form>
  );
}

export function DiscordLeaderboardCardView({
  view,
  readOnly,
  saving = false,
  feedback,
  needsReload = false,
  onReload,
  onReconnect = () => window.location.assign(INSPO_CONNECT_PATH),
  onSave,
}: {
  view: View;
  readOnly: boolean;
  saving?: boolean;
  feedback?: string;
  needsReload?: boolean;
  onReload: () => void;
  onReconnect?: () => void;
  onSave: (channelId: string | null) => Promise<boolean>;
}) {
  return (
    <Card className="p-4" data-testid="discord-leaderboard-card">
      <SettingsCardHeader
        icon={Trophy}
        title="Discord leaderboard"
        description="Rank up to 10 creators by views on videos posted in the last 30 days. Each daily post includes a rankings image and links to the creators’ top Instagram posts when available. Anyone with access to the channel can see it. No @mentions."
      />

      {view === null ? (
        <RippleLoader variant="inline" label="Loading leaderboard settings" size={16} />
      ) : view === "error" ? (
        <div className="flex flex-wrap items-center gap-2">
          <p className="text-body-sm text-themed-muted">Couldn’t load leaderboard settings.</p>
          <Button type="button" size="sm" variant="secondary" allowDuringImpersonation onClick={onReload}>
            Retry
          </Button>
        </div>
      ) : !view.connected ? (
        <p className="text-body-sm text-themed-muted">Connect your server in Inspo channel to set up the leaderboard.</p>
      ) : (
        <LeaderboardForm settings={view} readOnly={readOnly || needsReload} saving={saving} needsReload={needsReload} onReload={onReload} onReconnect={onReconnect} onSave={onSave} />
      )}

      <div role="status" className="text-xs text-themed-muted">
        {readOnly && view && view !== "error" && <p className="mt-3">Read-only session</p>}
        {feedback && <p className="mt-3">{feedback}</p>}
      </div>
      {needsReload && (
        <Button type="button" className="mt-2" size="sm" variant="secondary" allowDuringImpersonation onClick={onReload}>
          Reload settings
        </Button>
      )}
    </Card>
  );
}

export function DiscordLeaderboardCard() {
  const { readOnly } = useImpersonation();
  const [view, setView] = useState<View>(null);
  const [hidden, setHidden] = useState(false);
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState("");
  const [needsReload, setNeedsReload] = useState(false);
  const savingRef = useRef(false);

  const load = useCallback(async (signal?: AbortSignal) => {
    setView(null);
    setFeedback("");
    setNeedsReload(false);
    try {
      const response = await fetch(API, { cache: "no-store", signal });
      if (response.status === 401 || response.status === 403) {
        setHidden(true);
        return;
      }
      if (!response.ok) throw new Error("Unable to load settings");
      const data = await safeJson<LeaderboardSettings>(response);
      if (!data || (data.connected !== true && data.connected !== false)) {
        throw new Error("Invalid leaderboard settings");
      }
      if (!signal?.aborted) setView(data);
    } catch {
      if (!signal?.aborted) setView("error");
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  async function save(channelId: string | null): Promise<boolean> {
    if (readOnly || needsReload || savingRef.current || !view || view === "error" || !view.connected) return false;
    savingRef.current = true;
    setSaving(true);
    setFeedback("");
    try {
      const response = await fetch(API, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ channelId, revision: view.revision }),
      });
      const data = await safeJson<LeaderboardConfig & { error?: string }>(response);
      if (!response.ok) {
        if (response.status === 409 || response.status === 422) setNeedsReload(true);
        setFeedback(typeof data?.error === "string" ? data.error : "Couldn’t save the leaderboard. Try again.");
        return false;
      }
      if (!data || typeof data.revision !== "string") throw new Error("Invalid leaderboard settings");
      setView({ ...view, ...data });
      setFeedback(data.channelId ? "Leaderboard saved." : "Leaderboard turned off.");
      return true;
    } catch {
      setFeedback("Couldn’t save the leaderboard. Try again.");
      return false;
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }

  if (hidden) return null;
  return (
    <DiscordLeaderboardCardView
      view={view}
      readOnly={readOnly}
      saving={saving}
      feedback={feedback}
      needsReload={needsReload}
      onReload={() => void load()}
      onSave={save}
    />
  );
}
