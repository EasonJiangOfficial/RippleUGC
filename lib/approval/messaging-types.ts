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

/** GET /api/brand/messaging/[platform]/available-channels response. */
export interface AvailableChannelsResponse {
  readonly connected: boolean;
  readonly channels: readonly AvailableChannel[];
  /** True when the provider's channel listing isn't wired yet (foundation stub). */
  readonly pending: boolean;
}

/** Display name for a creator row. */
export function messagingCreatorName(c: MessagingCreator): string {
  return c.name ?? c.email;
}
