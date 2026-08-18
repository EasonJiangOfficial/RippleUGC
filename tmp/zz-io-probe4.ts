
import { PrismaClient } from "@prisma/client";
const prisma = new PrismaClient();
async function main() {
  const idx: any[] = await prisma.$queryRawUnsafe(`
    SELECT indexname, tablename, indexdef FROM pg_indexes
    WHERE indexdef ILIKE '%ivfflat%' OR indexdef ILIKE '%hnsw%';`);
  console.log("=== ANN (vector) INDEXES ACTUALLY PRESENT IN PROD ===");
  if (!idx.length) console.log("  *** NONE — every similarity search is a brute-force scan ***");
  for (const r of idx) console.log(`  ${r.tablename}.${r.indexname}\n     ${r.indexdef}`);

  const rows: any[] = await prisma.$queryRawUnsafe(`
    SELECT 'TrendVideo' t, count(*) total, count(embedding) with_emb FROM "TrendVideo"
    UNION ALL
    SELECT 'PublicCreatorVideo', count(*), count(embedding) FROM "PublicCreatorVideo";`);
  console.log("\n=== EMBEDDING ROW COUNTS ===");
  for (const r of rows) console.log(`  ${String(r.t).padEnd(20)} total=${r.total} withEmbedding=${r.with_emb}`);

  const sz: any[] = await prisma.$queryRawUnsafe(`
    SELECT pg_size_pretty(sum(pg_column_size(embedding::text))) AS as_text,
           pg_size_pretty(sum(pg_column_size(embedding))) AS as_vector
    FROM "TrendVideo" WHERE embedding IS NOT NULL;`);
  console.log("\n=== COST OF ::text ON TrendVideo (what the query ships to JS) ===");
  console.log(`  as vector: ${sz[0].as_vector}   ->   as TEXT: ${sz[0].as_text}`);
}
main().catch(e=>{console.error("ERR",e.message);process.exit(1)}).finally(()=>prisma.$disconnect());
