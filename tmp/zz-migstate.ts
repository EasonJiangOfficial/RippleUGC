import { PrismaClient } from "@prisma/client";
const p=new PrismaClient();
async function main(){
  const r:any[] = await p.$queryRawUnsafe(`SELECT migration_name FROM "_prisma_migrations" WHERE finished_at IS NOT NULL;`);
  const applied = new Set(r.map(x=>x.migration_name));
  console.log(`PRODUCTION has ${applied.size} migrations applied.\n`);
  console.log("APPLIED TODAY BY ME:");
  console.log("  ✓ 20260808160000_user_hidden_member_blocks   (needed by PR #1270, additive, 167 users -> [])\n");
  console.log("STILL PENDING (V2-only, NOT applied):");
  const fs = require("fs");
  const dir = ".claude/worktrees/ripple-v2/prisma/migrations";
  for (const n of fs.readdirSync(dir).sort()) {
    if (!fs.existsSync(`${dir}/${n}/migration.sql`)) continue;
    if (applied.has(n)) continue;
    const sql = fs.readFileSync(`${dir}/${n}/migration.sql`,"utf8");
    const destructive = /DROP TABLE|DROP COLUMN|DROP TYPE/i.test(sql);
    console.log(`  ${destructive ? "⛔ DESTRUCTIVE" : "·  additive   "}  ${n}`);
  }
}
main().catch(e=>console.error("ERR",e.message.slice(0,200))).finally(()=>p.$disconnect());
