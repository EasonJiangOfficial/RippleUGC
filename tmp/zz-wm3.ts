
import { PrismaClient } from "@prisma/client";
const prisma = new PrismaClient();
async function main(){
  const all:any[] = await prisma.$queryRawUnsafe(`
    SELECT COALESCE(d.datname,'<all databases>') AS db,
           COALESCE(r.rolname,'<all roles>')     AS role,
           unnest(s.setconfig) AS cfg
    FROM pg_db_role_setting s
    LEFT JOIN pg_database d ON d.oid = s.setdatabase
    LEFT JOIN pg_roles    r ON r.oid = s.setrole;`);
  console.log("=== EVERY persisted setting (role-level BEATS database-level) ===");
  for(const r of all) if(String(r.cfg).includes("work_mem")||String(r.cfg).includes("statement"))
    console.log(`   db=${r.db.padEnd(12)} role=${String(r.role).padEnd(22)} ${r.cfg}`);

  const src:any[] = await prisma.$queryRawUnsafe(`
    SELECT name, setting, source, sourcefile, COALESCE(sourceline,0) AS line, reset_val
    FROM pg_settings WHERE name='work_mem';`);
  console.log("\n=== WHERE the live value comes from ===");
  console.log("  ", JSON.stringify(src[0]));

  const me:any[] = await prisma.$queryRawUnsafe(`SELECT current_user AS u, inet_server_port() AS port;`);
  console.log("\n=== this connection ===");
  console.log("  ", JSON.stringify(me[0],(_,v)=>typeof v==="bigint"?v.toString():v));
}
main().catch(e=>{console.error("ERR",e.message);process.exit(1)}).finally(()=>prisma.$disconnect());
