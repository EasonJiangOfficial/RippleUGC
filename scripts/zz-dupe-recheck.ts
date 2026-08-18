/** READ-ONLY: independently verify the two reproduced findings from PR #1104's verifier. */
import "dotenv/config";
import { PrismaClient } from "@prisma/client";
const prisma = new PrismaClient();

async function main() {
  const total = await prisma.publicCreator.count();
  console.log(`\nPublicCreator total: ${total}`);

  // ── FINDING 1a: same provider account id, different handle (Instagram) ──
  const sameIg = await prisma.$queryRawUnsafe<Array<{ iguserid: string; handles: string; pops: string; ids: string }>>(`
    SELECT "igUserId" AS iguserid,
           string_agg(username, ' | ' ORDER BY username) AS handles,
           string_agg("isPopular"::text, ' | ' ORDER BY username) AS pops,
           string_agg(id, ' | ' ORDER BY username) AS ids
    FROM "PublicCreator"
    WHERE "igUserId" IS NOT NULL
    GROUP BY "igUserId" HAVING COUNT(*) > 1
    ORDER BY 1`);
  console.log(`\n=== FINDING 1a — same igUserId, different username: ${sameIg.length} group(s) ===`);
  for (const r of sameIg) console.log(`  igUserId=${r.iguserid}\n     handles : ${r.handles}\n     isPopular: ${r.pops}`);

  // ── FINDING 1b: distinct creators sharing provider video ids ──
  const sharedVids = await prisma.$queryRawUnsafe<Array<{ a: string; b: string; platform: string; n: bigint; pa: boolean; pb: boolean }>>(`
    SELECT ca.username AS a, cb.username AS b, ca.platform AS platform,
           COUNT(*) AS n, ca."isPopular" AS pa, cb."isPopular" AS pb
    FROM "PublicCreatorVideo" va
    JOIN "PublicCreatorVideo" vb
      ON va."platformVideoId" = vb."platformVideoId" AND va."creatorId" < vb."creatorId"
    JOIN "PublicCreator" ca ON ca.id = va."creatorId"
    JOIN "PublicCreator" cb ON cb.id = vb."creatorId"
    WHERE ca.platform = cb.platform
    GROUP BY 1,2,3,5,6
    HAVING COUNT(*) >= 2
    ORDER BY 4 DESC`);
  console.log(`\n=== FINDING 1b — distinct creators sharing >=2 provider video ids: ${sharedVids.length} pair(s) ===`);
  for (const r of sharedVids)
    console.log(`  ${String(r.n).padStart(4)} shared  ${r.platform.padEnd(10)} ${r.a} (popular=${r.pa})  <->  ${r.b} (popular=${r.pb})`);

  // ── FINDING 2: RefreshTarget.dedupKey drifted from its creator's username ──
  const stale = await prisma.$queryRawUnsafe<Array<{ id: string; dedupkey: string; expected: string; username: string; links: bigint }>>(`
    SELECT rt.id, rt."dedupKey" AS dedupkey,
           'pc:'||pc.platform||':'||lower(pc.username) AS expected,
           pc.username,
           (SELECT COUNT(*) FROM "CampaignRefreshLink" crl WHERE crl."targetId" = rt.id) AS links
    FROM "RefreshTarget" rt
    JOIN "PublicCreator" pc ON pc.id = rt."publicCreatorId"
    WHERE rt."dedupKey" <> 'pc:'||pc.platform||':'||lower(pc.username)
    ORDER BY 5 DESC`);
  console.log(`\n=== FINDING 2 — RefreshTarget.dedupKey out of sync with its creator: ${stale.length} row(s) ===`);
  for (const r of stale)
    console.log(`  links=${r.links}  actual=[${r.dedupkey}]  expected=[${r.expected}]`);

  // Any creator already holding 2+ RefreshTargets?
  const dupTargets = await prisma.$queryRawUnsafe<Array<{ username: string; platform: string; n: bigint; keys: string }>>(`
    SELECT pc.username, pc.platform, COUNT(*) AS n, string_agg(rt."dedupKey", ' | ') AS keys
    FROM "RefreshTarget" rt JOIN "PublicCreator" pc ON pc.id = rt."publicCreatorId"
    GROUP BY 1,2 HAVING COUNT(*) > 1`);
  console.log(`\n=== Creators already holding 2+ RefreshTargets: ${dupTargets.length} ===`);
  for (const r of dupTargets) console.log(`  ${r.platform} ${r.username} -> ${r.n}: ${r.keys}`);

  // ── Owner-visible impact: how many POPULAR creators are in a dup pair? ──
  const popDupes = new Set<string>();
  for (const r of sharedVids) { if (r.pa) popDupes.add(r.a); if (r.pb) popDupes.add(r.b); }
  console.log(`\n=== Popular creators involved in a shared-video duplicate pair: ${popDupes.size} ===`);
  console.log(`  ${[...popDupes].join(", ") || "none"}`);
}
main().catch((e) => { console.error(e); process.exitCode = 1; }).finally(() => prisma.$disconnect());
