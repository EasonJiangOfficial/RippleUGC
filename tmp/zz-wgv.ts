import { PrismaClient } from "@prisma/client";
import { createHash } from "crypto"; import { readFileSync } from "fs";
const p=new PrismaClient();
const N="20260810120000_user_todos_weekly_goals_enabled";
async function main(){
  const v:any[] = await p.$queryRawUnsafe(`SELECT count(*)::int c, (SELECT count(*)::int FROM "User" WHERE "todosAndWeeklyGoalsEnabled") on_count FROM information_schema.columns WHERE table_name='User' AND column_name='todosAndWeeklyGoalsEnabled';`);
  console.log("  column present:", v[0].c===1, "| orgs with it ON:", v[0].on_count);
  const sql = readFileSync(`.claude/worktrees/wg-feature/prisma/migrations/${N}/migration.sql`,"utf8");
  await p.$executeRawUnsafe(`INSERT INTO "_prisma_migrations" (id,checksum,finished_at,migration_name,logs,rolled_back_at,started_at,applied_steps_count) VALUES (gen_random_uuid()::text,$1,now(),$2,NULL,NULL,now(),1) ON CONFLICT DO NOTHING;`, createHash("sha256").update(sql).digest("hex"), N);
  console.log("  recorded in _prisma_migrations");
}
main().catch(e=>console.error("ERR",e.message.slice(0,160))).finally(()=>p.$disconnect());
