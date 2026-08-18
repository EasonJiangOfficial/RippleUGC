
import { PrismaClient } from "@prisma/client";
const prisma = new PrismaClient();
async function main(){
  const now:any[] = await prisma.$queryRawUnsafe(`SHOW work_mem;`);
  console.log("=== work_mem seen by a NEW app connection ===");
  console.log("  ", now[0].work_mem);

  const db:any[] = await prisma.$queryRawUnsafe(`
    SELECT setting FROM pg_settings WHERE name='work_mem';`);
  console.log("   pg_settings agrees:", db[0].setting, "kB");

  const persisted:any[] = await prisma.$queryRawUnsafe(`
    SELECT unnest(setconfig) AS cfg FROM pg_db_role_setting s
    JOIN pg_database d ON d.oid = s.setdatabase WHERE d.datname = current_database();`);
  console.log("\n=== persisted on the DATABASE (survives restarts) ===");
  console.log(persisted.length ? persisted.map((r:any)=>"   "+r.cfg).join("\n") : "   !! nothing persisted");

  const b:any[] = await prisma.$queryRawUnsafe(`
    SELECT temp_files, pg_size_pretty(temp_bytes) temp FROM pg_stat_database WHERE datname=current_database();`);
  console.log("\n=== BASELINE to compare against later ===");
  console.log("   temp_files:", b[0].temp_files.toString(), " temp_bytes:", b[0].temp);
}
main().catch(e=>{console.error("ERR",e.message);process.exit(1)}).finally(()=>prisma.$disconnect());
