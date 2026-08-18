import { PrismaClient } from "@prisma/client";
import { createHash } from "crypto";
import { readFileSync } from "fs";
const p=new PrismaClient();
const NAME="20260809120000_creator_reminders";
const SQLP=".claude/worktrees/creator-reminders/prisma/migrations/"+NAME+"/migration.sql";
/** Split on ';' at top level, keeping DO $$ ... $$ blocks whole. */
function statements(sql:string){
  const out:string[]=[]; let buf=""; let inDollar=false;
  for (const line of sql.split("\n")) {
    if (/\$\$/.test(line)) { const n=(line.match(/\$\$/g)||[]).length; if(n%2===1) inDollar=!inDollar; }
    buf += line + "\n";
    if (!inDollar && /;\s*$/.test(line)) { const s=buf.trim(); if(s && !/^--/.test(s)) out.push(s); buf=""; }
  }
  if (buf.trim()) out.push(buf.trim());
  return out.filter(s => s.replace(/--.*$/gm,"").trim().length>0);
}
async function main(){
  const pre:any[] = await p.$queryRawUnsafe(`SELECT to_regclass('"CreatorReminder"') IS NOT NULL ok;`);
  if(pre[0].ok){ console.log("  already applied"); return; }
  const sql = readFileSync(SQLP,"utf8");
  const sts = statements(sql);
  console.log(`  ${sts.length} statements to run`);
  for (const [i,s] of sts.entries()) { await p.$executeRawUnsafe(s); console.log(`   ${i+1}/${sts.length} ok`); }
  await p.$executeRawUnsafe(
    `INSERT INTO "_prisma_migrations" (id, checksum, finished_at, migration_name, logs, rolled_back_at, started_at, applied_steps_count)
     VALUES (gen_random_uuid()::text, $1, now(), $2, NULL, NULL, now(), 1) ON CONFLICT DO NOTHING;`,
    createHash("sha256").update(sql).digest("hex"), NAME);
  const v:any[] = await p.$queryRawUnsafe(`
    SELECT (SELECT count(*)::int FROM information_schema.columns WHERE table_name='CreatorReminder') cols,
           (SELECT relrowsecurity FROM pg_class WHERE relname='CreatorReminder') rls,
           (SELECT count(*)::int FROM information_schema.table_constraints WHERE table_name='CreatorReminder' AND constraint_type='FOREIGN KEY') fks;`);
  console.log("  VERIFY:", JSON.stringify(v[0]));
}
main().catch(e=>console.error("ERR",e.message.slice(0,300))).finally(()=>p.$disconnect());
