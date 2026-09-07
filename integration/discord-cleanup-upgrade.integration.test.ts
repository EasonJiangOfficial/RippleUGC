import { beforeAll, afterAll, expect, it, vi } from "vitest";
import { makeTestPrisma } from "./db";
const db = makeTestPrisma();
vi.mock("@/lib/prisma", () => ({ prisma: db }));
const calls = vi.hoisted(() => ({ remove: vi.fn() }));
vi.mock("@/lib/discord/rest", () => ({ deleteChannel: calls.remove }));
const config = { guildId: "111111111111111111", botToken: "test", creatorSupportCategoryId: "222222222222222222", creatorEditorChatCategoryId: "333333333333333333", botUserId: null, staffRoleIds: [] };
beforeAll(async () => { await db.$connect(); });
afterAll(async () => { await db.user.deleteMany({where:{id:"discord-cleanup-race"}}); await db.$disconnect(); });
it("waits for a concurrent paid upgrade and preserves the channel using fresh locked entitlement", async () => {
  const { removeConfirmedLiteEditingChannel } = await import("@/lib/discord/editing-entitlement");
  await db.user.create({data:{id:"discord-cleanup-race",email:"discord-race@example.invalid",role:"CREATOR",plan:"LITE",discordUserId:"555555555555555555"}});
  let locked!: () => void;
  let release!: () => void;
  const didLock = new Promise<void>(resolve => { locked=resolve; });
  const mayCommit = new Promise<void>(resolve => { release=resolve; });
  const upgrade = db.$transaction(async tx => {
    await tx.$queryRaw`SELECT "id" FROM "User" WHERE "id" = 'discord-cleanup-race' FOR UPDATE`;
    locked();
    await mayCommit;
    await tx.user.update({where:{id:"discord-cleanup-race"},data:{plan:"PRO",stripeSubscriptionId:"sub_new_paid",stripePriceId:"price_1U4ZLzFDeEerKtlLd6oFkqIb"}});
  });
  await didLock;
  const cleanup = removeConfirmedLiteEditingChannel(config,"555555555555555555","row","room");
  let observedBlocked = false;
  try {
    for (let attempt = 0; attempt < 100; attempt++) {
      const rows = await db.$queryRaw<Array<{ blocked: boolean }>>`SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock' AND query LIKE '%discordUserId%FOR UPDATE%') AS blocked`;
      if (rows[0]?.blocked) { observedBlocked = true; break; }
      await new Promise(resolve => setTimeout(resolve, 20));
    }
  } finally { release(); }
  await upgrade;
  expect(observedBlocked).toBe(true);
  expect(await cleanup).toEqual({ok:true,value:false});
  expect(calls.remove).not.toHaveBeenCalled();
  expect((await db.user.findUniqueOrThrow({where:{id:"discord-cleanup-race"}})).plan).toBe("PRO");
});
