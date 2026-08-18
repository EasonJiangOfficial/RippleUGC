
import { PrismaClient } from "@prisma/client";
const prisma = new PrismaClient();
async function main() {
  const sizes: any[] = await prisma.$queryRawUnsafe(`
    SELECT relname AS table,
           n_live_tup AS rows,
           pg_size_pretty(pg_total_relation_size(relid)) AS total,
           seq_scan, idx_scan,
           COALESCE(seq_tup_read,0) AS seq_tup_read
    FROM pg_stat_user_tables
    ORDER BY pg_total_relation_size(relid) DESC
    LIMIT 15;`);
  console.log("=== LARGEST TABLES ===");
  for (const r of sizes) {
    console.log(
      `${String(r.table).padEnd(28)} rows=${String(r.rows).padStart(10)} size=${String(r.total).padStart(9)}` +
      ` seq_scan=${String(r.seq_scan).padStart(9)} idx_scan=${String(r.idx_scan).padStart(10)}` +
      ` seq_tup_read=${r.seq_tup_read}`
    );
  }
  const cache: any[] = await prisma.$queryRawUnsafe(`
    SELECT sum(heap_blks_read) AS disk_reads, sum(heap_blks_hit) AS cache_hits,
           round(100.0*sum(heap_blks_hit)/NULLIF(sum(heap_blks_hit)+sum(heap_blks_read),0),2) AS hit_pct
    FROM pg_statio_user_tables;`);
  console.log("\n=== BUFFER CACHE HIT RATIO (low = disk IO pain) ===");
  console.log(JSON.stringify(cache[0], (_,v)=>typeof v==="bigint"?v.toString():v));
  const dbsize: any[] = await prisma.$queryRawUnsafe(`SELECT pg_size_pretty(pg_database_size(current_database())) AS db;`);
  console.log("DB size:", dbsize[0].db);
}
main().catch(e=>{console.error("ERR",e.message);process.exit(1)}).finally(()=>prisma.$disconnect());
