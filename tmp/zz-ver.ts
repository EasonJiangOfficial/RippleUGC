import { PrismaClient } from "@prisma/client";
import { createHash } from "crypto"; import { readFileSync } from "fs";
const p=new PrismaClient();
const NAME="20260809120000_creator_reminders";
async function main(){
  const v:any[] = await p.$queryRawUnsafe(`
    SELECT (SELECT count(*)::int FROM information_schema.columns WHERE table_name='CreatorReminder') cols,
           (SELECT relrowsecurity FROM pg_class WHERE relname='CreatorReminder') rls,
           (SELECT count(*)::int FROM information_schema.table_constraints WHERE table_name='CreatorReminder' AND constraint_type='FOREIGN KEY') fks,
           (SELECT count(*)::int FROM pg_indexes WHERE tablename='CreatorReminder') idx;`);
  console.log("  VERIFY:", JSON.stringify(v[0]), " (expect cols=8, rls=true, fks=2, idx=3)");
  const sql = readFileSync(".claude/worktrees/creator-reminders/prisma/migrations/"+NAME+"/migration.sql","utf8");
  await p.$executeRawUnsafe(
    `INSERT INTO "_prisma_migrations" (id, checksum, finished_at, migration_name, logs, rolled_back_at, started_at, applied_steps_count)
     VALUES (gen_random_uuid()::text, $1, now(), $2, NULL, NULL, now(), 1) ON CONFLICT DO NOTHING;`,
    createHash("sha256").update(sql).digest("hex"), NAME);
  const r:any[] = await p.$queryRawUnsafe(`SELECT count(*)::int n FROM "_prisma_migrations" WHERE migration_name=$1;`, NAME);
  console.log("  recorded in _prisma_migrations:", r[0].n);
}
main().catch(e=>console.error("ERR",e.message.slice(0,200))).finally(()=>p.$disconnect());
