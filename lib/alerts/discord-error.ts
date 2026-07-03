/**
 * Turn a failed Discord send into a SPECIFIC, user-facing reason.
 *
 * The messaging transport throws `MessagingApiError` which already carries the
 * upstream HTTP `status` (and parsed `body`) — see `lib/messaging/http.ts`. The
 * common owner-hit case is a 403 when the bot lacks access to a PRIVATE channel;
 * the old generic "Discord rejected the message" hid that. This maps the status
 * (and, when present, Discord's own error code/message) to actionable copy.
 *
 * MONEY-FREE — it only ever reads transport status/error text, never pay data.
 */
import { MessagingApiError } from "@/lib/messaging/http";

export interface DiscordSendErrorInfo {
  /** HTTP status to return to the client (actionable 4xx vs. generic 502). */
  readonly status: number;
  /** User-facing message. */
  readonly error: string;
}

const PERMISSION_MESSAGE =
  "The bot can't post in that channel — it may be private. Give the RippleUGC " +
  "bot 'View Channel + Send Messages + Embed Links' there, or pick a public channel.";

/**
 * Map a caught send error to `{ status, error }`. Discord returns 403 for both
 * "Missing Access" (bot not in the private channel) and "Missing Permissions"
 * (in the channel but can't post/embed) — both resolve to the same fix, so the
 * one permission message covers them.
 */
export function describeDiscordSendError(err: unknown): DiscordSendErrorInfo {
  const status =
    err instanceof MessagingApiError && typeof err.status === "number"
      ? err.status
      : undefined;

  switch (status) {
    case 403:
      return { status: 400, error: PERMISSION_MESSAGE };
    case 404:
      return {
        status: 400,
        error: "That channel no longer exists — pick another one.",
      };
    case 429:
      return {
        status: 429,
        error: "Discord is rate limiting us right now — try again in a moment.",
      };
    default:
      return { status: 502, error: "Discord rejected the message" };
  }
}
