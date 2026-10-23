"use client";

import { notFound } from "next/navigation";
import { InspoChannelCardView } from "@/components/settings/InspoChannelCard";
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
  enabled: true,
  status: "posting",
};

const NOT_CONNECTED: InspoChannelView = {
  connected: false,
  guildName: null,
  channels: [],
  channelId: null,
  enabled: false,
  status: "disconnected",
};

const STATES: { label: string; view: InspoChannelView | null; busy?: "connect"; readOnly?: boolean; confirm?: boolean }[] = [
  { label: "loading", view: null },
  { label: "not connected", view: NOT_CONNECTED },
  { label: "connecting", view: NOT_CONNECTED, busy: "connect" },
  { label: "connected, no channel", view: { ...BASE, channelId: null, enabled: false, status: "off" } },
  { label: "posting", view: BASE },
  { label: "off", view: { ...BASE, enabled: false, status: "off" } },
  { label: "paused (Ripple drops off)", view: { ...BASE, status: "paused" } },
  { label: "missing permission", view: { ...BASE, channelId: "222222", status: "missing_permission" } },
  { label: "disconnected (bot lost)", view: { ...BASE, channels: [], status: "disconnected" } },
  { label: "confirm disconnect", view: BASE, confirm: true },
  { label: "view-as read-only", view: { ...BASE, channelId: "222222", status: "missing_permission" }, readOnly: true },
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
          />
        </section>
      ))}
    </div>
  );
}
