
import { PrismaClient } from "@prisma/client";
const prisma = new PrismaClient();
const J=(o:any)=>JSON.stringify(o,(_,v)=>typeof v==="bigint"?v.toString():v);
async function main() {
  const w: any[] = await prisma.$queryRawUnsafe(`
    SELECT relname AS t, n_tup_ins ins, n_tup_upd upd, n_tup_del del,
           n_tup_hot_upd hot, n_dead_tup dead, n_live_tup live,
           autovacuum_count av, autoanalyze_count aa
    FROM pg_stat_user_tables
    ORDER BY (n_tup_ins + n_tup_upd + n_tup_del) DESC LIMIT 12;`);
  console.log("=== HIGHEST WRITE CHURN (drives WAL + autovacuum = disk IO) ===");
  for (const r of w) console.log(
    `${String(r.t).padEnd(24)} ins=${String(r.ins).padStart(9)} upd=${String(r.upd).padStart(10)} del=${String(r.del).padStart(8)}`+
    ` hotUpd=${String(r.hot).padStart(9)} dead=${String(r.dead).padStart(7)} live=${String(r.live).padStart(8)} autovac=${r.av}`);

  const tmp: any[] = await prisma.$queryRawUnsafe(`
    SELECT temp_files, pg_size_pretty(temp_bytes) temp, blks_read, blks_hit,
           xact_commit, tup_returned, tup_fetched,
           pg_size_pretty(pg_database_size(current_database())) db
    FROM pg_stat_database WHERE datname = current_database();`);
  console.log("\n=== DB-WIDE (temp_files = sorts spilling to DISK) ===");
  console.log(J(tmp[0]));

  const bloat: any[] = await prisma.$queryRawUnsafe(`
    SELECT relname t, n_dead_tup dead, n_live_tup live,
           round(100.0*n_dead_tup/NULLIF(n_live_tup+n_dead_tup,0),1) pct
    FROM pg_stat_user_tables WHERE n_dead_tup > 1000
    ORDER BY n_dead_tup DESC LIMIT 8;`);
  console.log("\n=== DEAD TUPLE BLOAT (forces vacuum + extra IO) ===");
  for (const r of bloat) console.log(`${String(r.t).padEnd(24)} dead=${String(r.dead).padStart(8)} live=${String(r.live).padStart(8)} ${r.pct}% dead`);
}
main().catch(e=>{console.error("ERR",e.message);process.exit(1)}).finally(()=>prisma.$disconnect());
