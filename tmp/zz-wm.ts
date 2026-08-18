
import { PrismaClient } from "@prisma/client";
const prisma = new PrismaClient();
async function main(){
  const db:any[] = await prisma.$queryRawUnsafe(`
    SELECT temp_files, pg_size_pretty(temp_bytes) temp,
           pg_size_pretty(pg_database_size(current_database())) dbsize,
           round(100.0*blks_hit/NULLIF(blks_hit+blks_read,0),2) cache_hit_pct
    FROM pg_stat_database WHERE datname=current_database();`);
  console.log("=== DB-WIDE NOW ===");
  console.log(JSON.stringify(db[0],(_,v)=>typeof v==="bigint"?v.toString():v));

  const wm:any[] = await prisma.$queryRawUnsafe(`SELECT name,setting,unit FROM pg_settings WHERE name IN ('work_mem','shared_buffers','maintenance_work_mem','max_connections');`);
  console.log("\n=== SETTINGS ==="); for(const r of wm) console.log(`  ${r.name} = ${r.setting} ${r.unit??''}`);

  const t:any[] = await prisma.$queryRawUnsafe(`
    SELECT calls, pg_size_pretty(temp_blks_written::bigint*8192) w,
           pg_size_pretty(temp_blks_read::bigint*8192) r,
           round(mean_exec_time::numeric,0) mean_ms,
           left(regexp_replace(query,'\\s+',' ','g'),120) q
    FROM pg_stat_statements WHERE temp_blks_written>0
    ORDER BY temp_blks_written DESC LIMIT 6;`);
  console.log("\n=== TOP TEMP WRITERS REMAINING ===");
  for(const x of t) console.log(`\n  written=${x.w} read=${x.r} calls=${x.calls} mean=${x.mean_ms}ms\n    ${x.q}`);
}
main().catch(e=>{console.error("ERR",e.message);process.exit(1)}).finally(()=>prisma.$disconnect());
