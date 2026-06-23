/**
 * Shared resolver for "who manages this community's roadmap" — the recipient set
 * for every manager-facing roadmap alert. Used by BOTH the instant completion
 * path (lib/community/roadmap-completion.ts) and the daily sweep
 * (worker/roadmap-reminder-emails.ts) so the recipients, dedup, and cap are
 * IDENTICAL however an alert is triggered.
 *
 * Recipients = the community OWNER (the brand User; always notified) + every
 * BrandTeamMember with `roadmapAlertsEnabled` (opt-in). Deduped by normalized
 * email (owner first → owner's name/casing wins), capped defensively.
 */
import type { PrismaClient, Prisma } from "@prisma/client";
import { normaliseEmail } from "@/lib/email/outbox";

/** Either the global client or a transaction client — both expose the reads we need. */
type Db = PrismaClient | Prisma.TransactionClient;

/** Bound the manager fan-out (defensive — communities have few staff). */
export const MAX_MANAGER_RECIPIENTS = 25;

export interface RoadmapManager {
  /** Original-case address for the outbox `to` field. */
  email: string;
  /** Lowercased — for dedup + the recipient-suffixed messageKey. */
  norm: string;
  name: string | null;
}

export interface RoadmapManagerResolution {
  /** Display name for the community (brandName → name → fallback). */
  communityName: string;
  /** The owner/leader's name, for templates that reference the leader. */
  leaderName: string | null;
  managers: RoadmapManager[];
}

export async function resolveRoadmapManagers(
  db: Db,
  brandId: string,
): Promise<RoadmapManagerResolution> {
  const [owner, teamMembers] = await Promise.all([
    db.user.findUnique({
      where: { id: brandId },
      select: { email: true, name: true, brandName: true },
    }),
    db.brandTeamMember.findMany({
      where: { brandId, roadmapAlertsEnabled: true },
      select: { user: { select: { email: true, name: true } } },
      take: MAX_MANAGER_RECIPIENTS,
    }),
  ]);

  const seen = new Set<string>();
  const managers: RoadmapManager[] = [];
  for (const r of [
    { email: owner?.email ?? null, name: owner?.name ?? null },
    ...teamMembers.map((t) => ({ email: t.user.email, name: t.user.name })),
  ]) {
    if (!r.email) continue;
    const norm = normaliseEmail(r.email);
    if (seen.has(norm)) continue;
    seen.add(norm);
    managers.push({ email: r.email, norm, name: r.name });
    if (managers.length >= MAX_MANAGER_RECIPIENTS) break;
  }

  return {
    communityName: owner?.brandName ?? owner?.name ?? "your community",
    leaderName: owner?.name ?? null,
    managers,
  };
}
