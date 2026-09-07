/** Scoped creator-client Discord cleanup. Dry-run default; never sends messages.
 * Deploy the matching worker eligibility policy before --apply, so old plans
 * cannot immediately recreate a deleted room. No Stripe/billing mutations.
 */
import { basename } from "node:path";
import { prisma } from "@/lib/prisma";
import { getDiscordProvisioningConfig, discordEditorRoleId } from "@/lib/discord/community-config";
import { loadEditingEligibleDiscordIds, removeConfirmedLiteEditingChannel, ensureEligibleEditingRole } from "@/lib/discord/editing-entitlement";
import { fetchGuildRoles } from "@/lib/discord/rest";

export function assertCreatorDiscordCleanupTarget(databaseUrl: string | undefined, guildId: string): void {
  const url = new URL(databaseUrl || "invalid:");
  const ref = "tsvfsdtcvxfwqqogjtab";
  if (guildId !== "1521288715736055808" || !["postgres:", "postgresql:"].includes(url.protocol) ||
      !(url.hostname === `db.${ref}.supabase.co` || (url.hostname.endsWith(".pooler.supabase.com") && decodeURIComponent(url.username) === `postgres.${ref}`))) {
    throw new Error("Refusing: cleanup target is not the verified Ripple production project and guild");
  }
}
async function main() {
  const args = process.argv.slice(2);
  if (args.length > 1 || args.some(arg => arg !== "--apply")) throw new Error("Only --apply is supported; default is dry-run");
  const apply = args.includes("--apply");
  const config = getDiscordProvisioningConfig();
  if (!config.configured) throw new Error("Discord provisioning configuration is incomplete");
  assertCreatorDiscordCleanupTarget(process.env.DATABASE_URL, config.value.guildId);
  const roles = await fetchGuildRoles(config.value.botToken, config.value.guildId);
  if (!roles.ok || !roles.value.some(role => role.id === discordEditorRoleId() && role.name.toLowerCase() === "editor")) throw new Error("Editor role identity could not be verified");
  const rows = await prisma.discordMemberProvision.findMany({ where: { guildId: config.value.guildId, editingChannelId: { not: null } }, select: { id: true, discordUserId: true, editingChannelId: true } });
  const eligible = await loadEditingEligibleDiscordIds(rows.map(row => row.discordUserId));
  const summary = { apply, inspected: rows.length, eligible: eligible.size, cleanupCandidates: 0, removedOrMissingCleared: 0, editorRoleAdded: 0, kept: 0, failed: 0, failureKinds: {} as Record<string, number> };
  for (const row of rows) {
    if (eligible.has(row.discordUserId)) {
      if (apply) {
        const result = await ensureEligibleEditingRole(config.value, row.discordUserId, row.editingChannelId!);
        if (!result.ok) { summary.failed++; summary.failureKinds[result.failure.kind] = (summary.failureKinds[result.failure.kind] ?? 0) + 1; if (result.failure.kind === "rate_limited") break; }
        else if (result.value) summary.editorRoleAdded++;
      }
      continue;
    }
    const result = await removeConfirmedLiteEditingChannel(config.value, row.discordUserId, row.id, row.editingChannelId!, { dryRun: !apply });
    if (!result.ok) { summary.failed++; summary.failureKinds[result.failure.kind] = (summary.failureKinds[result.failure.kind] ?? 0) + 1; if (result.failure.kind === "rate_limited") break; }
    else if (result.value) { summary.cleanupCandidates++; if (apply) summary.removedOrMissingCleared++; }
    else summary.kept++;
  }
  console.log(JSON.stringify({ ...summary, checkedAt: new Date().toISOString() }));
  if (summary.failed) process.exitCode = 1;
}
if (basename(process.argv[1] ?? "") === "reconcile-creator-editing-channels.ts") {
  main().catch(() => { console.error("Creator editing cleanup failed; no sensitive details emitted. Rerun dry-run after repair."); process.exitCode = 1; }).finally(() => prisma.$disconnect());
}
