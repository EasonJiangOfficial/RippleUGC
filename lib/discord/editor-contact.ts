import { getDiscordMembershipConfig } from "./community-config";
import { fetchGuildMember } from "./rest";

interface Contact {
  discordUsername: string | null;
  discordMention: string | null;
}
const unavailable: Contact = { discordUsername: null, discordMention: null };
let retryAfter = 0;
const cache = new Map<string, { until: number; result: Promise<Contact> }>();

/** Call only after resolving an assigned participant in the creator's own job.
 * Cache and in-flight dedupe avoid a Discord request per card. Errors disclose
 * no guessed handle and are retried shortly; no Discord writes occur here. */
export async function editorDiscordContact(
  discordUserId: string | null | undefined,
): Promise<Contact> {
  if (!discordUserId || !/^\d{17,20}$/.test(discordUserId)) return unavailable;
  const config = getDiscordMembershipConfig();
  if (!config.configured) return unavailable;
  const key = `${config.value.guildId}:${discordUserId}`;
  const hit = cache.get(key);
  if (hit && hit.until > Date.now()) return hit.result;
  if (retryAfter > Date.now()) return unavailable;
  if (cache.size >= 1000) cache.delete(cache.keys().next().value!);
  const result = fetchGuildMember(
    config.value.botToken,
    config.value.guildId,
    discordUserId,
    AbortSignal.timeout(3000),
  )
    .then((res): Contact => {
      if (!res.ok) {
        if (res.failure.kind === "rate_limited")
          retryAfter = Date.now() + res.failure.retryAfterMs;
        const entry = cache.get(key);
        if (entry)
          entry.until =
            Date.now() +
            (res.failure.kind === "rate_limited"
              ? Math.max(15_000, res.failure.retryAfterMs ?? 15_000)
              : 15_000);
        return unavailable;
      }
      if (res.value.user?.id && res.value.user.id !== discordUserId)
        return unavailable;
      const username = res.value.user?.username?.trim();
      return username
        ? { discordUsername: username, discordMention: `<@${discordUserId}>` }
        : unavailable;
    })
    .catch(() => unavailable);
  cache.set(key, { until: Date.now() + 5 * 60_000, result });
  return result;
}
