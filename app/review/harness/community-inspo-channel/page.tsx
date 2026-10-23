"use client";

import { notFound } from "next/navigation";
import { InspoChannelCardView, type InspoBusy } from "@/components/settings/InspoChannelCard";
import type { InspoChannelView } from "@/lib/community/inspo-channel";

/**
 * Visual-verification harness: the community "Inspo channel" card in every
 * state, with no network and no Discord. Each panel is the REAL view component
 * driven by props, so it is what /settings renders. Dev only.
 */

const NOOP = () => {};

const CHANNELS = [
  { id: "111111", name: "inspo-drops", canPost: true },
  { id: "222222", name: "general", canPost: false },
  { id: "333333", name: "announcements", canPost: null },
];

const BASE: InspoChannelView = {
  connected: true,
  guildName: "Acme Creators",
  channels: CHANNELS,
  channelId: "111111",
  channelName: "inspo-drops",
  enabled: true,
  status: "posting",
  recovery: null,
};

const NOT_CONNECTED: InspoChannelView = {
  connected: false,
  guildName: null,
  channels: [],
  channelId: null,
  channelName: null,
  enabled: false,
  status: "disconnected",
  recovery: null,
};

/** Linked to #general, which the bot cannot post in. */
const GENERAL = { ...BASE, channelId: "222222", channelName: "general", status: "missing_permission" as const };

const STATES: {
  label: string;
  view: InspoChannelView | "error" | null;
  busy?: InspoBusy;
  readOnly?: boolean;
  confirm?: boolean;
}[] = [
  { label: "loading", view: null },
  { label: "load failed", view: "error" },
  { label: "not connected", view: NOT_CONNECTED },
  { label: "connecting", view: NOT_CONNECTED, busy: "connect" },
  { label: "connected, no channel", view: { ...BASE, channelId: null, channelName: null, enabled: false, status: "off" } },
  { label: "posting", view: BASE },
  { label: "saving (switch keeps focus)", view: BASE, busy: "save" },
  { label: "off", view: { ...BASE, enabled: false, status: "off" } },
  { label: "paused (Ripple drops off)", view: { ...BASE, status: "paused" } },
  { label: "missing permission: stopped (Retry)", view: { ...BASE, status: "missing_permission", recovery: "retry" } },
  { label: "retrying", view: { ...BASE, status: "missing_permission", recovery: "retry" }, busy: "retry" },
  { label: "missing permission: install lacks it (Reconnect)", view: { ...GENERAL, recovery: "reconnect" } },
  { label: "missing permission: channel overwrite (Retry)", view: { ...GENERAL, recovery: "retry" } },
  { label: "disconnected (bot lost)", view: { ...BASE, channels: [], status: "disconnected", recovery: "reconnect" } },
  { label: "Discord unreachable", view: { ...BASE, channels: [], status: "unknown" } },
  { label: "confirm disconnect", view: BASE, confirm: true },
  { label: "view-as read-only", view: { ...GENERAL, recovery: "reconnect" }, readOnly: true },
];

export default function CommunityInspoChannelHarness() {
  if (process.env.NODE_ENV === "production") notFound();
  return (
    <div className="mx-auto w-full max-w-6xl space-y-5">
      {STATES.map((s) => (
        <section key={s.label} data-state={s.label} className="space-y-1.5">
          <p className="font-mono text-xs text-themed-dim">{s.label}</p>
          <InspoChannelCardView
            view={s.view}
            readOnly={s.readOnly ?? false}
            busy={s.busy ?? null}
            confirmingDisconnect={s.confirm ?? false}
            onConnect={NOOP}
            onSelectChannel={NOOP}
            onToggle={NOOP}
            onRetry={NOOP}
            onAskDisconnect={NOOP}
            onCancelDisconnect={NOOP}
            onDisconnect={NOOP}
            onReload={NOOP}
          />
        </section>
      ))}
    </div>
  );
}
