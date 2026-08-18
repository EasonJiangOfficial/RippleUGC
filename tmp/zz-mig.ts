import { PrismaClient } from "@prisma/client";
import { createHash } from "crypto";
import { readFileSync } from "fs";
const p=new PrismaClient();
const NAME = "20260808160000_user_hidden_member_blocks";
const SQL_PATH = ".claude/worktrees/backport-community/prisma/migrations/"+NAME+"/migration.sql";
async function main(){
  const sql = readFileSync(SQL_PATH,"utf8");
  // ONE statement only. Additive, DEFAULT-backed => no table rewrite on PG11+.
  await p.$executeRawUnsafe(`ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "hiddenMemberBlocks" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];`);
  console.log("  ALTER applied.");
  const checksum = createHash("sha256").update(sql).digest("hex");
  await p.$executeRawUnsafe(
    `INSERT INTO "_prisma_migrations" (id, checksum, finished_at, migration_name, logs, rolled_back_at, started_at, applied_steps_count)
     VALUES (gen_random_uuid()::text, $1, now(), $2, NULL, NULL, now(), 1)
     ON CONFLICT DO NOTHING;`, checksum, NAME);
  console.log("  recorded in _prisma_migrations.");
  const v:any[] = await p.$queryRawUnsafe(`SELECT data_type, is_nullable, column_default FROM information_schema.columns WHERE table_name='User' AND column_name='hiddenMemberBlocks';`);
  console.log("  VERIFY:", JSON.stringify(v[0]));
  const n:any[] = await p.$queryRawUnsafe(`SELECT count(*)::int n FROM "User" WHERE "hiddenMemberBlocks" = ARRAY[]::TEXT[];`);
  console.log(`  ${n[0].n} users defaulted to [] (nothing hidden) — behaviour unchanged.`);
}
main().catch(e=>console.error("ERR",e.message.slice(0,300))).finally(()=>p.$disconnect());
