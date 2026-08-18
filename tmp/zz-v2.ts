import { PrismaClient } from "@prisma/client";
import { createHash } from "crypto"; import { readFileSync } from "fs";
const p=new PrismaClient();
const B=".claude/worktrees/discord-commands/prisma/migrations/";
const NAMES=["20260809140000_discord_user_link","20260809160000_private_notes_and_channel_lookup"];
async function main(){
  const v:any[] = await p.$queryRawUnsafe(`
    SELECT (SELECT count(*)::int FROM information_schema.columns WHERE table_name='User' AND column_name IN ('discordUserId','discordLinkedAt')) discord_cols,
           (SELECT count(*)::int FROM information_schema.columns WHERE table_name='ProgressLogEntry' AND column_name='visibility') vis_col,
           (SELECT count(*)::int FROM pg_type WHERE typname='ProgressLogVisibility') enum_t,
           (SELECT count(*)::int FROM pg_indexes WHERE indexname='CreatorApprovalChannel_channelId_idx') chan_idx,
           (SELECT count(*)::int FROM "ProgressLogEntry" WHERE visibility::text='SHARED') shared_rows,
           (SELECT count(*)::int FROM "ProgressLogEntry" WHERE visibility::text='PRIVATE') private_rows;`);
  console.log("VERIFY:", JSON.stringify(v[0]));
  for (const n of NAMES) {
    const sql = readFileSync(B+n+"/migration.sql","utf8");
    await p.$executeRawUnsafe(
      `INSERT INTO "_prisma_migrations" (id, checksum, finished_at, migration_name, logs, rolled_back_at, started_at, applied_steps_count)
       VALUES (gen_random_uuid()::text, $1, now(), $2, NULL, NULL, now(), 1) ON CONFLICT DO NOTHING;`,
      createHash("sha256").update(sql).digest("hex"), n);
  }
  const r:any[] = await p.$queryRawUnsafe(`SELECT count(*)::int n FROM "_prisma_migrations" WHERE migration_name = ANY($1::text[]);`, NAMES);
  console.log("recorded:", r[0].n, "of 2");
}
main().catch(e=>console.error("ERR",e.message.slice(0,250))).finally(()=>p.$disconnect());
