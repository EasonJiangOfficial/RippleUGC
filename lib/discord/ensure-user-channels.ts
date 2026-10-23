import { prisma } from "@/lib/prisma";
import { getDiscordProvisioningConfig } from "@/lib/discord/community-config";
import { fetchGuildMember, listGuildChannels } from "@/lib/discord/rest";
import { buildChannelCapacity } from "@/lib/discord/capacity";
import { provisionMemberChannels } from "@/lib/discord/provisioning";
import { EDITOR_STAFF_ROLES } from "@/lib/editor/session";

/** Repair an already linked member after an entitlement change. Discord never
 * runs inside the credit transaction, and failure cannot undo an accepted trial.
 * Provisioning rechecks current identity/entitlement under its shared lock.
 */
export async function ensureUserDiscordChannels(userId: string): Promise<void> {
  try {
    const config = getDiscordProvisioningConfig();
    if (!config.configured) return;
    const user = await prisma.user.findUnique({ where: { id: userId }, select: { discordUserId: true } });
    if (!user?.discordUserId) return;
    const member = await fetchGuildMember(config.value.botToken, config.value.guildId, user.discordUserId);
    if (!member.ok || !member.value) return;
    const editorSeat = await prisma.brandTeamMember.findFirst({
      where: { userId, role: { in: [...EDITOR_STAFF_ROLES] } }, select: { id: true },
    });
    const editors = editorSeat ? new Map([[user.discordUserId, userId]]) : new Map<string, string>();
    const listing = await listGuildChannels(config.value.botToken, config.value.guildId);
    const capacity = listing.ok ? buildChannelCapacity(listing.value) : null;
    await provisionMemberChannels(config.value, member.value, new Date(), editors, 2, capacity);
  } catch {
    console.error("[discord/trial] Channel repair failed; the member sweep will retry.");
  }
}
