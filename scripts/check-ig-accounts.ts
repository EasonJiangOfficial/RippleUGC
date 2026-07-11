/**
 * Lists the user's IG accounts so we can see which provider is wired
 * (POST_FOR_ME = posting only; direct META = insights-capable).
 */
import { PrismaClient } from "@prisma/client";
import { boundedDatasourcesFromEnv } from "@/lib/prisma-pool-bound";
const prisma = new PrismaClient(boundedDatasourcesFromEnv());
async function main(): Promise<void> {
  const email = process.env.EMAIL ?? "easonjiangabc@gmail.com";
  const user = await prisma.user.findUnique({
    where: { email },
    select: { id: true },
  });
  if (!user) {
    // eslint-disable-next-line no-console
    console.error(`No user ${email}`);
    process.exit(1);
  }
  const accounts = await prisma.connectedAccount.findMany({
    where: { userId: user.id, platform: "INSTAGRAM" },
    select: {
      id: true,
      username: true,
      provider: true,
      disconnectedAt: true,
      accessToken: true,
      platformUserId: true,
      createdAt: true,
    },
    orderBy: { createdAt: "asc" },
  });
  for (const a of accounts) {
    // eslint-disable-next-line no-console
    console.log({
      username: a.username,
      provider: a.provider,
      disconnected: !!a.disconnectedAt,
      hasAccessToken: !!a.accessToken,
      platformUserId: a.platformUserId,
    });
  }
}
main()
  .catch((e) => {
    // eslint-disable-next-line no-console
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
