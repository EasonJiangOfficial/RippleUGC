import { withDiscordRequestDeadline } from "./identity-lock";
import { prisma } from "@/lib/prisma";
import { CREDIT_EFFECTIVE_PLAN_SELECT } from "@/lib/credits/effective-plan";
import { EDITOR_STAFF_ROLES } from "@/lib/editor/session";
import { isCreatorEditingEntitled } from "./creator-editing-plan";
import { createGuildChannel, listGuildChannels, type CreateGuildChannelPayload, type DiscordResult } from "./rest";
import type { DiscordProvisioningConfig } from "./community-config";

/** Called under the Discord identity lock. Adopt a previous successful create
 * whose DB write failed; never guess from a name without private ownership. */
export async function createOwnedChannel(config: DiscordProvisioningConfig, discordUserId: string, rowId: string,
  field: "supportChannelId" | "editingChannelId", isEditor: boolean, payload: CreateGuildChannelPayload,
): Promise<DiscordResult<{ id: string; adopted?: boolean } | null>> {
  return prisma.$transaction(async tx => withDiscordRequestDeadline(15_000, async () => {
    await tx.$queryRaw`SELECT "id" FROM "User" WHERE "discordUserId" = ${discordUserId} FOR UPDATE`;
    const user = await tx.user.findUnique({ where: { discordUserId }, select: {
      id: true, role: true, isCreatorEnabled: true, isCoachingAccount: true, stripePriceId: true,
      planExpiresAt: true, ...CREDIT_EFFECTIVE_PLAN_SELECT,
      teamMemberships: { where: { role: { in: [...EDITOR_STAFF_ROLES] } }, select: { id: true } },
      editorProfile: { select: { active: true, status: true } },
    } });
    const editorNow = Boolean(user?.teamMemberships.length);
    const awaitingEditorSeat = !editorNow && user?.editorProfile?.active &&
      (user.editorProfile.status === "PENDING" || user.editorProfile.status === "APPROVED");
    if (isEditor !== editorNow || (field === "supportChannelId" && awaitingEditorSeat) ||
        (field === "editingChannelId" && !editorNow && !isCreatorEditingEntitled(user))) {
      return { ok: true, value: null };
    }
    const listing = await listGuildChannels(config.botToken, config.guildId);
    if (!listing.ok) return listing;
    const matches = listing.value.filter(c => c.type === 0 && c.name === payload.name && c.parent_id === payload.parent_id &&
      c.permission_overwrites?.some(o => o.type === 1 && o.id === discordUserId && (BigInt(o.allow) & BigInt(1024)) !== BigInt(0)) &&
      c.permission_overwrites?.some(o => o.id === config.guildId && (BigInt(o.deny) & BigInt(1024)) !== BigInt(0)));
    if (matches.length > 1) return { ok: false, failure: { kind: "unavailable", message: "Ambiguous owned Discord rooms; preserving both for review." } };
    const result = matches.length ? { ok: true as const, value: { id: matches[0].id, adopted: true } } : await createGuildChannel(config.botToken, config.guildId, payload);
    if (!result.ok) return result;
    await tx.discordMemberProvision.update({ where: { id: rowId }, data: { [field]: result.value.id } });
    return result;
  }), { timeout: 20_000, maxWait: 2000 });
}
