"use client";

import { notFound } from "next/navigation";
import type { LeaderboardSettings } from "@/app/api/community/discord-leaderboard/route";
import { DiscordLeaderboardCardView } from "@/components/settings/DiscordLeaderboardCard";

const connected = {
  connected: true,
  guildName: "Coaching Studio",
  channels: [
    { id: "10001", name: "general", canPost: false },
    { id: "10002", name: "creator-leaderboard", canPost: true },
    { id: "10003", name: "community-wins", canPost: true },
  ],
  channelId: "10002",
  channelName: "creator-leaderboard",
  revision: "fixture",
  needsReconnect: false,
  paused: false,
  deliveryStatus: null,
  lastSentAt: "2026-11-09T16:00:00.000Z",
} satisfies LeaderboardSettings;

const cases = [
  { name: "Scheduled", view: connected },
  { name: "Off", view: { ...connected, channelId: null, channelName: null, lastSentAt: null } },
  { name: "Disconnected", view: { connected: false } },
  { name: "Channel listing unavailable", view: { ...connected, channels: null } },
  {
    name: "Missing server permissions",
    view: { ...connected, needsReconnect: true, channels: connected.channels.map((channel) => ({ ...channel, canPost: false })) },
  },
  { name: "Could not post", view: { ...connected, deliveryStatus: "FAILED" } },
  { name: "Privacy paused", view: { ...connected, paused: true } },
  { name: "Read-only preview", view: connected, readOnly: true },
  { name: "Loading", view: null },
  { name: "Load failed", view: "error" },
] satisfies Array<{
  name: string;
  view: LeaderboardSettings | "error" | null;
  readOnly?: boolean;
}>;

export default function DiscordLeaderboardHarness() {
  if (process.env.NODE_ENV === "production") notFound();

  return (
    <main className="mx-auto max-w-3xl space-y-4 p-4 sm:p-6">
      <h1 className="text-lg font-semibold text-themed">Discord leaderboard settings</h1>
      {cases.map((fixture) => (
        <section key={fixture.name} className="space-y-1.5">
          <h2 className="text-xs font-medium text-themed-muted">{fixture.name}</h2>
          <DiscordLeaderboardCardView view={fixture.view} readOnly={Boolean("readOnly" in fixture && fixture.readOnly)} onReload={() => {}} onReconnect={() => {}} onSave={async () => true} />
        </section>
      ))}
    </main>
  );
}
