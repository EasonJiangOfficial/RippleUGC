/**
 * Client-safe shapes for the brand messaging-integration UI (Auto Feedback).
 *
 * Mirrors the JSON returned by the per-creator channel-mapping routes. Pure
 * types — NO server imports — shared by the settings component and its tests.
 */

export type MessagingPlatform = "DISCORD" | "SLACK";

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
