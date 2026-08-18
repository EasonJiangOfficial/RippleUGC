import { PrismaClient } from "@prisma/client";
import { createHash } from "crypto";
import { readFileSync } from "fs";
const p=new PrismaClient();
const NAME="20260809120000_creator_reminders";
const SQLP=".claude/worktrees/creator-reminders/prisma/migrations/"+NAME+"/migration.sql";
async function main(){
  const pre:any[] = await p.$queryRawUnsafe(`SELECT to_regclass('"CreatorReminder"') IS NOT NULL ok;`);
  if(pre[0].ok){ console.log("  already applied — nothing to do"); return; }
  const sql = readFileSync(SQLP,"utf8");
  await p.$executeRawUnsafe(sql);            // one additive migration, executed verbatim
  console.log("  migration applied.");
  await p.$executeRawUnsafe(
    `INSERT INTO "_prisma_migrations" (id, checksum, finished_at, migration_name, logs, rolled_back_at, started_at, applied_steps_count)
     VALUES (gen_random_uuid()::text, $1, now(), $2, NULL, NULL, now(), 1) ON CONFLICT DO NOTHING;`,
    createHash("sha256").update(sql).digest("hex"), NAME);
  const v:any[] = await p.$queryRawUnsafe(`
    SELECT (SELECT count(*)::int FROM information_schema.columns WHERE table_name='CreatorReminder') cols,
           (SELECT relrowsecurity FROM pg_class WHERE relname='CreatorReminder') rls,
           (SELECT count(*)::int FROM information_schema.table_constraints WHERE table_name='CreatorReminder' AND constraint_type='FOREIGN KEY') fks;`);
  console.log("  VERIFY:", JSON.stringify(v[0]), "(8 cols, rls=true, 2 FKs expected)");
}
main().catch(e=>console.error("ERR",e.message.slice(0,300))).finally(()=>p.$disconnect());
