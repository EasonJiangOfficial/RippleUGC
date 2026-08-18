
import { PrismaClient } from "@prisma/client";
const prisma = new PrismaClient();
async function main() {
  try {
    const q: any[] = await prisma.$queryRawUnsafe(`
      SELECT calls, rows,
             pg_size_pretty(temp_blks_written::bigint*8192) temp_written,
             round(total_exec_time::numeric/1000,1) total_s,
             round(mean_exec_time::numeric,1) mean_ms,
             left(regexp_replace(query, '\\s+', ' ', 'g'), 230) q
      FROM pg_stat_statements
      WHERE temp_blks_written > 0
      ORDER BY temp_blks_written DESC LIMIT 8;`);
    console.log("=== TOP QUERIES BY TEMP FILE WRITES (the disk-IO burners) ===");
    for (const r of q) console.log(`\ntemp=${r.temp_written}  calls=${r.calls}  mean=${r.mean_ms}ms  total=${r.total_s}s\n  ${r.q}`);
  } catch (e:any) { console.log("pg_stat_statements temp query failed:", e.message.slice(0,200)); }
  try {
    const t: any[] = await prisma.$queryRawUnsafe(`
      SELECT calls, round(total_exec_time::numeric/1000,1) total_s, round(mean_exec_time::numeric,1) mean_ms,
             left(regexp_replace(query, '\\s+', ' ', 'g'), 200) q
      FROM pg_stat_statements ORDER BY total_exec_time DESC LIMIT 6;`);
    console.log("\n\n=== TOP QUERIES BY TOTAL TIME ===");
    for (const r of t) console.log(`\ncalls=${r.calls} total=${r.total_s}s mean=${r.mean_ms}ms\n  ${r.q}`);
  } catch (e:any) { console.log("pg_stat_statements time query failed:", e.message.slice(0,200)); }
  const wm: any[] = await prisma.$queryRawUnsafe(`SELECT name, setting, unit FROM pg_settings WHERE name IN ('work_mem','shared_buffers','maintenance_work_mem');`);
  console.log("\n=== MEMORY SETTINGS ==="); for (const r of wm) console.log(`  ${r.name} = ${r.setting} ${r.unit ?? ""}`);
}
main().catch(e=>{console.error("ERR",e.message);process.exit(1)}).finally(()=>prisma.$disconnect());
