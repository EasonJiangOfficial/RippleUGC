"use client";

import { DiscordConnectionCardView } from "@/components/settings/DiscordConnectionCard";

/**
 * Visual-verification harness — the three states the Discord card must keep
 * APART: still checking, could-not-read, and simply not connected.
 *
 * Imports the REAL presentational half (props-driven, fetch-free), so it cannot
 * drift from what /settings renders. The card itself was always correct; the
 * defect was that a creator-enabled EDITOR/VA got a middleware 403 on
 * `/api/discord/link`, which drove the could-not-read branch for an account
 * that had simply never connected. This page is how that difference gets
 * looked at rather than argued about.
 *
 * Dev only. Fixture props, never a live query. See `e2e/visual/README.md`.
 */
const NOOP = () => {};

const BASE = {
  notice: null,
  confirmingDisconnect: false,
  isDisconnecting: false,
  onConnect: NOOP,
  onReload: NOOP,
  onStartDisconnect: NOOP,
  onCancelDisconnect: NOOP,
  onConfirmDisconnect: NOOP,
} as const;

const NOT_CONNECTED = {
  linked: false,
  linkedAt: null,
  discordUsername: null,
  configured: true,
  missingConfig: [],
  startPath: "/api/oauth/discord/link",
};

export default function DiscordConnectionHarness() {
  if (process.env.NODE_ENV === "production") return null;

  return (
    <div className="min-h-screen bg-[var(--background)] px-4 py-6 sm:px-6 lg:px-8">
      <div className="mx-auto max-w-3xl space-y-8">
        <h1 className="text-lg font-semibold text-themed">
          Harness: Discord connection card states
        </h1>

        <section className="space-y-3">
          <h2 className="text-sm font-semibold text-themed">
            NOT CONNECTED — what an unconnected account must see
          </h2>
          <DiscordConnectionCardView
            {...BASE}
            status={NOT_CONNECTED}
            isLoading={false}
            loadFailed={false}
          />
        </section>

        <section className="space-y-3">
          <h2 className="text-sm font-semibold text-themed">
            LOADING — the status read is still in flight
          </h2>
          <DiscordConnectionCardView
            {...BASE}
            status={null}
            isLoading
            loadFailed={false}
          />
        </section>

        <section className="space-y-3">
          <h2 className="text-sm font-semibold text-themed">
            COULD NOT READ — only for a status read that actually failed
          </h2>
          <DiscordConnectionCardView
            {...BASE}
            status={null}
            isLoading={false}
            loadFailed
          />
        </section>
      </div>
    </div>
  );
}
