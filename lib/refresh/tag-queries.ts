import { prisma } from "@/lib/prisma";

export interface RefreshTagDto {
  id: string;
  name: string;
  color: string | null;
  sortOrder: number;
}

export async function listUserRefreshTags(userId: string): Promise<RefreshTagDto[]> {
  return prisma.refreshTag.findMany({
    where: { userId },
    orderBy: [{ sortOrder: "asc" }, { name: "asc" }],
    select: { id: true, name: true, color: true, sortOrder: true },
  });
}

export async function resolveTargetIdForPublicCreator(
  publicCreatorId: string,
): Promise<string | null> {
  const target = await prisma.refreshTarget.findFirst({
    where: { publicCreatorId, kind: "PUBLIC_CREATOR" },
    select: { id: true },
  });
  return target?.id ?? null;
}

export async function listCampaignTagAssignments(
  userId: string,
  campaignId: string,
): Promise<Record<string, RefreshTagDto[]>> {
  const links = await prisma.campaignRefreshLink.findMany({
    where: {
      campaignId,
      target: { kind: "PUBLIC_CREATOR", publicCreatorId: { not: null } },
    },
    select: {
      target: {
        select: {
          publicCreatorId: true,
          tags: {
            where: { tag: { userId } },
            select: {
              tag: { select: { id: true, name: true, color: true, sortOrder: true } },
            },
          },
        },
      },
    },
  });

  const assignments: Record<string, RefreshTagDto[]> = {};
  for (const link of links) {
    const publicCreatorId = link.target.publicCreatorId;
    if (!publicCreatorId) continue;
    assignments[publicCreatorId] = link.target.tags.map((row) => row.tag);
  }
  return assignments;
}
