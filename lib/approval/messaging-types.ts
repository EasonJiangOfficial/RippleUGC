/**
 * Client-safe shapes for the brand messaging-integration UI (Auto Feedback).
 *
 * Mirrors the JSON returned by the per-creator channel-mapping routes. Pure
 * types — NO server imports — shared by the settings component and its tests.
 */

export type MessagingPlatform = "DISCORD" | "SLACK";

/**
 * Which org lens is rendering the messaging surface. Same two values as
 * `AlertsVariant`; declared here because the ALLOWLIST below is a data
 * question (which integrations may this lens reach?), not an alerts one.
 */
export type MessagingLens = "brand" | "community";

/**
 * PLATFORM ALLOWLIST — which integrations each lens may see and operate.
 *
 * The CHROME of the messaging surface is shared verbatim between the lenses
 * (components/brand/messaging/MessagingSettingsCard); THIS is the seam, and it
 * is deliberately narrow.
 *
 * COMMUNITY is DISCORD-ONLY, for two independent reasons:
 *
 *  1. WRONG-ORG WRITES. Every messaging/OAuth endpoint behind these cards is
 *     guarded by `requireBrandSession()`, which is `requireOrgSession()` with
 *     NO org-kind filter and which deliberately PREFERS a BRAND membership
 *     (lib/brand-auth.ts — `orgType !== COMMUNITY_ORG_TYPE`). A user who leads
 *     BOTH a brand and a community would therefore, from a COMMUNITY surface,
 *     read and mutate their BRAND org's connection. The Slack OAuth callback
 *     also lands the user back on `/brand/settings`, a brand destination.
 *     Community-scoped equivalents would have to resolve through
 *     `requireCommunityLeader()` (lib/community/auth.ts); they do not exist.
 *  2. DEAD END. Nothing on the community side CONSUMES a Slack connection —
 *     the community alert consumers (AlertsDigestToggle, AlertRoutingMatrix)
 *     are Discord-only — so a connected Slack workspace would route nothing.
 *
 * KNOWN, PRE-EXISTING, NOT FIXED HERE: reason (1) applies to DISCORD on the
 * community lens too, and has since that card first shipped there. Community
 * keeps Discord because it is the integration the community digest/routing
 * features actually consume; closing the wrong-org hole properly needs
 * community-scoped `/api/community/messaging/*` routes, which is a separate
 * piece of work. This allowlist at least stops the blast radius from GROWING.
 */
export const MESSAGING_PLATFORMS_BY_LENS: Record<
  MessagingLens,
  readonly MessagingPlatform[]
> = {
  brand: ["DISCORD", "SLACK"],
  community: ["DISCORD"],
};

/** A creator in the brand's roster (mappable to a channel). */
export interface MessagingCreator {
  readonly id: string;
  readonly name: string | null;
  readonly email: string;
}

/** A current creator → channel mapping. */
export interface ChannelMapping {
  readonly creatorUserId: string;
  readonly channelId: string;
  readonly channelName: string | null;
}

/** GET /api/brand/messaging/[platform]/channels response. */
export interface ChannelsResponse {
  readonly connected: boolean;
  readonly creators: readonly MessagingCreator[];
  readonly mappings: readonly ChannelMapping[];
}

/** An available channel in the connected workspace. */
export interface AvailableChannel {
  readonly id: string;
  readonly name: string;
}

/**
 * GET /api/brand/messaging/[platform]/available-channels response.
 *
 * Mirrors the real backend route (lib/messaging/{discord,slack}.fetchChannels):
 *   - `connected: true`  + a populated `channels` list → render the live <select>.
 *   - `connected: false` (no workspace, or creds unset) → no live list yet; the
 *     UI shows a graceful "connect / pending" hint and keeps existing mappings.
 *   - On an upstream list failure the route answers 502 with
 *     `{ error, connected: true, channels: [] }` — also treated as "no live list".
 */
export interface AvailableChannelsResponse {
  readonly connected: boolean;
  readonly channels: readonly AvailableChannel[];
  /** Present only on the 502 upstream-failure path. */
  readonly error?: string;
}

/** The brand's current Discord connection, as shown in the manual-setup UI. */
export interface DiscordConnectionSummary {
  readonly guildId: string;
  readonly guildName: string | null;
  /** Fallback channel for creators without a per-creator mapping. */
  readonly channelId: string | null;
}

/**
 * GET /api/brand/messaging/discord/manual response.
 *
 *   - `configured: false` → the server is missing Discord env (bot token /
 *     client id); the UI greys the manual form out.
 *   - `inviteUrl` → the bot-install link (server-built so the client never
 *     needs the client id); null when unconfigured.
 *   - `connection` → the brand's current Discord connection, or null.
 */
export interface DiscordManualSetupInfo {
  readonly configured: boolean;
  readonly inviteUrl: string | null;
  readonly connection: DiscordConnectionSummary | null;
}

/** POST /api/brand/messaging/discord/manual success response. */
export interface DiscordManualSaveResponse {
  readonly ok: true;
  readonly guildId: string;
  readonly guildName: string | null;
  readonly channelId: string | null;
}

/** DELETE /api/brand/messaging/discord/manual success response. */
export interface DiscordManualDisconnectResponse {
  readonly ok: true;
  /** True when a connection existed and was removed; false when already gone. */
  readonly removed: boolean;
}

/**
 * POST /api/brand/messaging/discord/manual error body (4xx/5xx).
 * `inviteUrl` is present only on the bot-not-in-guild 422 so the UI can offer
 * the install link inline (with the guild preselected).
 */
export interface DiscordManualErrorResponse {
  readonly error: string;
  readonly inviteUrl?: string | null;
}

/** Display name for a creator row. */
export function messagingCreatorName(c: MessagingCreator): string {
  return c.name ?? c.email;
}
