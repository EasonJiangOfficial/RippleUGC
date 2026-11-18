/**
 * Before/after measurements for docs/perf/DATA-ARCHITECTURE-AUDIT-2026-11-16.md.
 *
 * LANE DATABASE ONLY. It refuses any database whose name does not start with
 * `ripplev2_qa_` on a loopback host.
 *
 *   scripts/qa/infra/createdb-lane.sh dbperf
 *   QA_LANE=dbperf scripts/qa/infra/qa.sh tsx scripts/perf/data-architecture-bench.ts seed
 *   QA_LANE=dbperf scripts/qa/infra/qa.sh tsx scripts/perf/data-architecture-bench.ts run
 *
 * `seed` fills the lane with synthetic rows at the row counts and status mixes
 * read from production on 2026-11-16 (read-only). `run` prints, per case, the
 * old statement with the new index dropped inside a rolled-back transaction
 * ("before") and the new statement with the index present ("after"). Each
 * statement is the SQL Prisma emits for the call named in the audit.
 */
import { PrismaClient } from "@prisma/client";

const prisma = new PrismaClient({ log: [] });

async function assertLane(): Promise<void> {
  const host = new URL(process.env.DATABASE_URL ?? "postgresql://none/none").hostname;
  const [{ db }] = await prisma.$queryRawUnsafe<Array<{ db: string }>>(`select current_database() db`);
  if (!/^ripplev2_qa_[a-z0-9_]+$/.test(db) || !["localhost", "127.0.0.1"].includes(host)) {
    throw new Error(`refusing to run: "${db}" on a non-lane host is not a lane database`);
  }
}

// ─── seed ────────────────────────────────────────────────────────────────────
// Row counts and mixes are production's, 2026-11-16. Ids carry `syn_` so the
// rows are easy to tell from a lane's own fixtures.
const SEED: string[] = [
  `INSERT INTO "User"(id,email,"updatedAt") SELECT 'syn_u_'||g,'syn'||g||'@example.test',now() FROM generate_series(1,370) g`,
  `INSERT INTO "Niche"(id,name,slug,"updatedAt") SELECT 'syn_n_'||g,'syn niche '||g,'syn-niche-'||g,now() FROM generate_series(1,4) g`,
  // 811 accounts; user 1 holds 49 (production's largest creator).
  `INSERT INTO "ConnectedAccount"(id,"userId",platform,"platformUserId",username,"accessToken","updatedAt")
     SELECT 'syn_a_'||g,'syn_u_'||CASE WHEN g<=49 THEN 1 ELSE 2+(g%368) END,'TIKTOK','pu'||g,'user'||g,'x',now() FROM generate_series(1,811) g`,
  `INSERT INTO "PlatformPost"(id,"connectedAccountId","platformPostId",platform,"postedAt","updatedAt","mediaType",caption,"mediaUrl","viewCount")
     SELECT 'syn_p_'||g,'syn_a_'||(1+(g%811)),'pp'||g,'TIKTOK',now()-(g%200)*interval '1 day'-(g%1440)*interval '1 minute',now(),
            CASE WHEN g%2=0 THEN 'VIDEO' ELSE 'REEL' END,repeat('caption ',10),'https://media.example.test/'||md5(g::text)||'/'||md5((g+1)::text)||'.jpg',(g*37)%100000
       FROM generate_series(1,53604) g`,
  `INSERT INTO "Video"(id,"userId",filename,"storagePath","sizeBytes","mimeType","createdAt")
     SELECT 'syn_v_'||g,'syn_u_'||(1+(g%99)),'f'||g||'.mp4','syn/'||g||'.mp4',50000000,'video/mp4',now()-(g%160)*interval '1 day' FROM generate_series(1,5737) g`,
  // 11,210 posts: PUBLISHED 4159 | SCHEDULED 3462 (15 with a video, 48 in the
  // future) | CANCELLED 2930 | PARTIALLY_PUBLISHED 615 | FAILED 32 | PENDING_APPROVAL 12.
  `INSERT INTO "ScheduledPost"(id,"userId",description,"scheduledAt","updatedAt",status,"videoId")
     SELECT 'syn_s_'||g,'syn_u_'||(1+(g%99)),'synthetic',
            CASE WHEN g BETWEEN 4175 AND 4222 THEN now()+(g%20+1)*interval '1 day' ELSE now()-(g%150+1)*interval '1 day' END,now(),
            (CASE WHEN g<=4159 THEN 'PUBLISHED' WHEN g<=7621 THEN 'SCHEDULED' WHEN g<=10551 THEN 'CANCELLED'
                  WHEN g<=11166 THEN 'PARTIALLY_PUBLISHED' WHEN g<=11198 THEN 'FAILED' ELSE 'PENDING_APPROVAL' END)::"PostStatus",
            CASE WHEN g<=4159 OR g BETWEEN 4160 AND 4174 OR g BETWEEN 7622 AND 7641 OR g BETWEEN 10552 AND 11198 OR g>=11205
                 THEN 'syn_v_'||(1+(g%4846)) END
       FROM generate_series(1,11210) g`,
  // 12,142 targets: PUBLISHED 11499 | FAILED 505 | CANCELLED 94 | SCHEDULED 35 | PENDING_APPROVAL 9.
  `INSERT INTO "PostTarget"(id,"scheduledPostId","connectedAccountId","updatedAt",status,"providerPostId")
     SELECT 'syn_t_'||g,
            CASE WHEN g BETWEEN 12099 AND 12133 THEN 'syn_s_'||(4160+(g%15)) ELSE 'syn_s_'||(1+(g%4159)) END,
            'syn_a_'||(1+(g%811)),now()-(g%120+1)*interval '1 day',
            (CASE WHEN g<=11499 THEN 'PUBLISHED' WHEN g<=12004 THEN 'FAILED' WHEN g<=12098 THEN 'CANCELLED'
                  WHEN g<=12133 THEN 'SCHEDULED' ELSE 'PENDING_APPROVAL' END)::"PostStatus",
            CASE WHEN g<=11499 THEN 'prov'||g END
       FROM generate_series(1,12142) g`,
  // 20,370 emails, about 3.4 KB of HTML each: SENT 20051 | FAILED 315 | UNKNOWN 4.
  `INSERT INTO "EmailOutbox"(id,"messageKey","to",subject,"htmlBody",attempts,status,"createdAt")
     SELECT 'syn_e_'||g,'syn:'||g,'to'||(g%300)||'@example.test','subject',
            (SELECT string_agg(md5((g*1000+i)::text),'') FROM generate_series(1,105) i),'[]'::jsonb,
            CASE WHEN g<=20051 THEN 'SENT' WHEN g<=20366 THEN 'FAILED' ELSE 'UNKNOWN' END,now()-(g%170)*interval '1 day'-(g%1440)*interval '1 minute'
       FROM generate_series(1,20370) g`,
  `INSERT INTO "TrendVideo"(id,"nicheId",platform,"platformVideoId","creatorHandle","postUrl","postedAt","updatedAt","thumbnailUrl",caption,"createdAt")
     SELECT 'syn_tv_'||g,'syn_n_'||(1+(g%4)),(CASE WHEN g%5=0 THEN 'TIKTOK' WHEN g%29=0 THEN 'YOUTUBE' ELSE 'INSTAGRAM' END)::"Platform",'tv'||g,'h'||(g%700),
            'https://example.test/v/'||g,now()-(g%150)*interval '1 day',now(),'https://media.example.test/t/'||g||'.jpg',repeat('caption ',30),
            now()-(g%150)*interval '1 day'-(g%1440)*interval '1 minute'
       FROM generate_series(1,16082) g`,
  // YOUTUBE's newest sample is 23 days old, as in production.
  `INSERT INTO "TrendVideoMetric"(id,"trendVideoId","capturedAt")
     SELECT 'syn_tm_'||g,'syn_tv_'||(1+(g%13934)),
            CASE WHEN (1+(g%13934))%5<>0 AND (1+(g%13934))%29=0 THEN now()-interval '23 days'-(g%100)*interval '1 day'
                 ELSE now()-(g%150)*interval '1 day'-(g%1440)*interval '1 minute' END
       FROM generate_series(1,47694) g`,
  `INSERT INTO "Notification"(id,"userId",type,title,body,"createdAt")
     SELECT 'syn_no_'||g,'syn_u_'||(1+(g%370)),
            CASE WHEN g<=4529 THEN 'WARMUP_REMINDER' WHEN g<=8554 THEN 'POST_PUBLISHED' WHEN g<=9616 THEN 'POST_FAILED'
                 WHEN g<=10530 THEN 'ROADMAP_STEP_OVERDUE' ELSE 'DAILY_TARGET_BEHIND' END,'title',repeat('body ',20),now()-(g%120)*interval '1 day'
       FROM generate_series(1,10540) g`,
  `INSERT INTO "UnifiedVideo"(id,"userId","updatedAt","videoId")
     SELECT 'syn_uv_'||g,'syn_u_'||(1+(g%99)),now(),CASE WHEN g<=3394 THEN 'syn_v_'||g END FROM generate_series(1,14686) g`,
  `INSERT INTO "PublicCreator"(id,platform,username,"updatedAt","isPopular","popularNicheId")
     SELECT 'syn_pc_'||g,'TIKTOK','syncreator'||g,now(),g<=241,CASE WHEN g<=730 THEN 'syn_n_'||(1+(g%4)) END FROM generate_series(1,964) g`,
  // 61,031 videos over 757 creators, about 1.4 KB a row (production: 90 MB heap).
  `INSERT INTO "PublicCreatorVideo"(id,"creatorId","platformVideoId","postUrl","postedAt","updatedAt","thumbnailUrl",caption,transcript,"mediaUrl","viewCount","createdAt")
     SELECT 'syn_pv_'||g,'syn_pc_'||(1+(g%757)),'pv'||g,'https://example.test/p/'||g,now()-(g%400)*interval '1 day',now(),
            'https://media.example.test/p/'||g||'.jpg',
            (SELECT string_agg(md5((g*10+i)::text),'') FROM generate_series(1,9) i),
            CASE WHEN g%3<>0 THEN (SELECT string_agg(md5((g*100+i)::text),'') FROM generate_series(1,20) i) END,
            (SELECT string_agg(md5((g*1000+i)::text),'') FROM generate_series(1,14) i),(g*53)%2000000,
            now()-(g%170)*interval '1 day'-(g%1440)*interval '1 minute'
       FROM generate_series(1,61031) g`,
  `ANALYZE "User","ConnectedAccount","PlatformPost","Video","ScheduledPost","PostTarget","EmailOutbox","TrendVideo","TrendVideoMetric","Notification","UnifiedVideo","PublicCreator","PublicCreatorVideo"`,
];

async function seed(): Promise<void> {
  const [{ n }] = await prisma.$queryRawUnsafe<Array<{ n: number }>>(`select count(*)::int n from "User" where id='syn_u_1'`);
  if (n > 0) return console.log("already seeded");
  for (const sql of SEED) {
    const t = Date.now();
    await prisma.$executeRawUnsafe(sql);
    console.log(`${String(Date.now() - t).padStart(6)} ms  ${sql.replace(/\s+/g, " ").slice(0, 70)}`);
  }
}

// ─── cases ───────────────────────────────────────────────────────────────────
const list = (prefix: string, n: number) =>
  Array.from({ length: n }, (_, i) => `'${prefix}${i + 1}'`).join(",");
const EO = `"id","messageKey","to","subject","htmlBody","status","provider","providerMessageId","attempts","createdAt","sentAt","failedAt","lastError","costOwnerUserId"`;
const OVERDUE_TAIL = `AND sp."publishHandoff" IS NULL AND sp."publishTransport" IS NULL`;
const TARGET_EXISTS = `EXISTS(SELECT t0."scheduledPostId" FROM "PostTarget" t0 WHERE (1=1 AND sp."id" = t0."scheduledPostId" AND t0."scheduledPostId" IS NOT NULL))`;

interface Case {
  name: string;
  /** Index the fix adds; dropped (and rolled back) for the "before" run. */
  index?: string;
  before: string[];
  /** Defaults to `before` (an index-only fix leaves the statement alone). */
  after?: string[];
}

const CASES: Case[] = [
  {
    name: "publish-recovery: stuck PUBLISHING targets (60s)",
    index: "PostTarget_status_idx",
    before: [`SELECT pt."id", pt."providerPostId", pt."scheduledPostId", pt."updatedAt", pt."connectedAccountId" FROM "PostTarget" pt LEFT JOIN "ScheduledPost" j0 ON j0."id" = pt."scheduledPostId" WHERE (pt."status" = CAST('PUBLISHING'::text AS "PostStatus") AND (j0."publishTransport" IS NULL AND j0."id" IS NOT NULL) AND pt."providerPostId" IS NOT NULL AND pt."updatedAt" < now() - interval '5 minutes') ORDER BY pt."updatedAt" ASC, pt."id" ASC LIMIT 25 OFFSET 0`],
  },
  {
    name: "publish-recovery: SCHEDULED targets under a settled post (60s)",
    index: "PostTarget_status_idx",
    before: [`SELECT pt."id", pt."scheduledPostId", pt."connectedAccountId" FROM "PostTarget" pt LEFT JOIN "ScheduledPost" j0 ON j0."id" = pt."scheduledPostId" WHERE (pt."status" = CAST('SCHEDULED'::text AS "PostStatus") AND pt."updatedAt" < now() - interval '30 minutes' AND (j0."publishTransport" IS NULL AND j0."status" IN (CAST('PUBLISHED'::text AS "PostStatus"),CAST('PARTIALLY_PUBLISHED'::text AS "PostStatus"),CAST('FAILED'::text AS "PostStatus"),CAST('CANCELLED'::text AS "PostStatus"),CAST('REJECTED'::text AS "PostStatus")) AND j0."id" IS NOT NULL)) ORDER BY pt."id" ASC LIMIT 50 OFFSET 0`],
  },
  {
    name: "overdue sweep: SCHEDULED with a video and targets (count)",
    index: "ScheduledPost_status_videoId_idx",
    before: [`SELECT COUNT(*) FROM (SELECT sp."id" FROM "ScheduledPost" sp LEFT JOIN "EditRequest" j2 ON j2."id" = sp."batchEditRequestId" WHERE (sp."status" = CAST('SCHEDULED'::text AS "PostStatus") AND sp."scheduledAt" < now() - interval '2 minutes' AND sp."videoId" IS NOT NULL AND ${TARGET_EXISTS} ${OVERDUE_TAIL} AND NOT EXISTS(SELECT t1."scheduledPostId" FROM "EditRequest" t1 WHERE (t1."autoEdit" = true AND t1."status" <> 'DELIVERED' AND sp."id" = t1."scheduledPostId" AND t1."scheduledPostId" IS NOT NULL)) AND ((NOT (j2."autoEdit" = true AND j2."status" <> 'DELIVERED')) OR (j2."id" IS NULL))) OFFSET 0) AS sub`],
  },
  {
    name: "overdue sweep: SCHEDULED with a video and no targets (count)",
    index: "ScheduledPost_status_videoId_idx",
    before: [`SELECT COUNT(*) FROM (SELECT sp."id" FROM "ScheduledPost" sp WHERE (sp."status" = CAST('SCHEDULED'::text AS "PostStatus") AND sp."scheduledAt" <= now() AND sp."videoId" IS NOT NULL AND NOT ${TARGET_EXISTS} ${OVERDUE_TAIL}) OFFSET 0) AS sub`],
  },
  {
    name: "trend-ingest freshness: newest sample (hourly)",
    index: "TrendVideoMetric_capturedAt_idx",
    before: [`SELECT MAX("capturedAt") FROM (SELECT "capturedAt" FROM "TrendVideoMetric" WHERE 1=1 OFFSET 0) AS sub`],
    after: [`SELECT "capturedAt" FROM "TrendVideoMetric" WHERE 1=1 ORDER BY "capturedAt" DESC LIMIT 1 OFFSET 0`],
  },
  // YOUTUBE's newest sample is 23 days old: the bounded read finds nothing and
  // the old aggregate runs as the fallback, which is what the worker does.
  ...(["INSTAGRAM", "TIKTOK", "YOUTUBE"] as const).map((p) => {
    const joined = `FROM "TrendVideoMetric" m LEFT JOIN "TrendVideo" j0 ON j0."id" = m."trendVideoId" WHERE (`;
    const onPlatform = `j0."platform" = CAST('${p}'::text AS "Platform") AND j0."id" IS NOT NULL)`;
    const old = `SELECT MAX("capturedAt") FROM (SELECT m."capturedAt" ${joined}${onPlatform} OFFSET 0) AS sub`;
    const bounded = `SELECT m."capturedAt" ${joined}m."capturedAt" >= now() - interval '48 hours' AND (${onPlatform}) ORDER BY m."capturedAt" DESC LIMIT 1 OFFSET 0`;
    return {
      name: `trend-ingest freshness: newest ${p} sample (hourly)`,
      index: "TrendVideoMetric_capturedAt_idx",
      before: [old],
      after: p === "YOUTUBE" ? [bounded, old] : [bounded],
    };
  }),
  {
    name: "daily-target reminders: bell rows of one type",
    index: "Notification_type_idx",
    before: [`SELECT "id","userId","dedupeKey","title","body" FROM "Notification" WHERE "type" = 'DAILY_TARGET_BEHIND' OFFSET 0`],
  },
  {
    // The statement is lib/alerts/storage-probe.ts:33's sample read (an EXISTS
    // on unifiedVideos), not the clip-retention sweep's, which never reads
    // UnifiedVideo.
    name: "storage probe: videos still referenced",
    index: "UnifiedVideo_videoId_idx",
    before: [`SELECT v."id", v."storagePath", v."sizeBytes" FROM "Video" v WHERE (v."clipsDeletedAt" IS NULL AND v."sizeBytes" > 0 AND v."createdAt" < now() - interval '1 day' AND (EXISTS(SELECT t0."videoId" FROM "ScheduledPost" t0 WHERE (1=1 AND v."id" = t0."videoId" AND t0."videoId" IS NOT NULL)) OR EXISTS(SELECT t1."editedVideoId" FROM "ScheduledPost" t1 WHERE (1=1 AND v."id" = t1."editedVideoId" AND t1."editedVideoId" IS NOT NULL)) OR EXISTS(SELECT t2."videoId" FROM "UnifiedVideo" t2 WHERE (1=1 AND v."id" = t2."videoId" AND t2."videoId" IS NOT NULL)))) ORDER BY v."createdAt" DESC LIMIT 200 OFFSET 0`],
  },
  {
    name: "Video delete: the UnifiedVideo foreign-key check",
    index: "UnifiedVideo_videoId_idx",
    before: [`SELECT 1 FROM ONLY "UnifiedVideo" x WHERE "videoId" = 'syn_v_5000'`],
  },
  {
    name: "Inspiration Videos tab: newest creator videos",
    index: "PublicCreatorVideo_createdAt_id_idx",
    before: [`SELECT "id","caption","thumbnailUrl","mediaUrl","postUrl","viewCount","createdAt","creatorId" FROM "PublicCreatorVideo" WHERE ("thumbnailDeadAt" IS NULL AND "thumbnailUrl" IS NOT NULL) ORDER BY "createdAt" DESC, "id" DESC LIMIT 193 OFFSET 0`],
  },
  {
    name: "Inspiration Videos tab: newest trend videos",
    index: "TrendVideo_createdAt_id_idx",
    before: [`SELECT "id","caption","thumbnailUrl","mediaUrl","postUrl","viewCount","createdAt" FROM "TrendVideo" WHERE ("thumbnailDeadAt" IS NULL AND "thumbnailUrl" IS NOT NULL) ORDER BY "createdAt" DESC, "id" DESC LIMIT 193 OFFSET 0`],
  },
  {
    name: "email outbox drain (60s)",
    before: [`SELECT ${EO} FROM "EmailOutbox" WHERE ("status" = 'PENDING' OR ("status"::text LIKE 'SENDING%' AND "createdAt" < now() - interval '10 minutes')) ORDER BY "createdAt" ASC LIMIT 50 OFFSET 0`],
    after: [`SELECT ${EO} FROM "EmailOutbox" WHERE ("status" = 'PENDING' OR (("status" >= 'SENDING' AND "status" < 'SENDINH' AND "status"::text LIKE 'SENDING%') AND "createdAt" < now() - interval '10 minutes')) ORDER BY "createdAt" ASC LIMIT 50 OFFSET 0`],
  },
  {
    name: "GET /api/accounts: synced-post count, 49 accounts",
    before: [`SELECT ca."id", COALESCE(agg.c, 0) FROM "ConnectedAccount" ca LEFT JOIN (SELECT "connectedAccountId", COUNT(*) AS c FROM "PlatformPost" WHERE 1=1 GROUP BY "connectedAccountId") agg ON (ca."id" = agg."connectedAccountId") WHERE (ca."userId" = 'syn_u_1' AND ca."disconnectedAt" IS NULL) ORDER BY ca."createdAt" DESC OFFSET 0`],
    after: [
      `SELECT ca."id" FROM "ConnectedAccount" ca WHERE (ca."userId" = 'syn_u_1' AND ca."disconnectedAt" IS NULL) ORDER BY ca."createdAt" DESC OFFSET 0`,
      `SELECT COUNT(*), "connectedAccountId" FROM "PlatformPost" WHERE "connectedAccountId" IN (${list("syn_a_", 49)}) GROUP BY "connectedAccountId" OFFSET 0`,
    ],
  },
  {
    name: "brand inspiration view signals: video count, 4 creators",
    before: [`SELECT pc."id", pc."maxVideoViews", pc."scrapeError", COALESCE(agg.c,0) FROM "PublicCreator" pc LEFT JOIN (SELECT "creatorId", COUNT(*) AS c FROM "PublicCreatorVideo" WHERE 1=1 GROUP BY "creatorId") agg ON (pc."id" = agg."creatorId") WHERE pc."id" IN (${list("syn_pc_", 4)}) OFFSET 0`],
    after: [
      `SELECT pc."id", pc."maxVideoViews", pc."scrapeError" FROM "PublicCreator" pc WHERE pc."id" IN (${list("syn_pc_", 4)}) OFFSET 0`,
      `SELECT COUNT(*), "creatorId" FROM "PublicCreatorVideo" WHERE "creatorId" IN (${list("syn_pc_", 4)}) GROUP BY "creatorId" OFFSET 0`,
    ],
  },
];

// ─── run ─────────────────────────────────────────────────────────────────────
interface Plan { "Node Type": string; "Relation Name"?: string; "Index Name"?: string; Plans?: Plan[]; "Shared Hit Blocks": number; "Shared Read Blocks": number }
interface Measured { ms: number; buffers: number; scans: string }

function scansOf(p: Plan, out: string[] = []): string[] {
  if (/Scan/.test(p["Node Type"]) && (p["Relation Name"] || p["Index Name"])) {
    out.push(p["Node Type"] === "Seq Scan" || p["Node Type"] === "Parallel Seq Scan" ? `Seq Scan ${p["Relation Name"]}` : `${p["Index Name"] ?? p["Relation Name"]}`);
  }
  for (const c of p.Plans ?? []) scansOf(c, out);
  return out;
}

type Db = { $queryRawUnsafe: PrismaClient["$queryRawUnsafe"] };
async function measure(db: Db, statements: string[]): Promise<Measured> {
  let best: Measured | null = null;
  for (let i = 0; i < 3; i++) {
    let ms = 0, buffers = 0;
    const scans: string[] = [];
    for (const sql of statements) {
      const rows = (await db.$queryRawUnsafe(`EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${sql}`)) as Array<{ "QUERY PLAN": Array<{ Plan: Plan; "Execution Time": number }> }>;
      const top = rows[0]["QUERY PLAN"][0];
      ms += top["Execution Time"];
      buffers += top.Plan["Shared Hit Blocks"] + top.Plan["Shared Read Blocks"];
      scans.push(...scansOf(top.Plan));
    }
    if (!best || ms < best.ms) best = { ms, buffers, scans: [...new Set(scans)].join(" + ") };
  }
  return best!;
}

class Rollback extends Error {}

async function run(): Promise<void> {
  // The freshness cases look at "the last 48 hours". Move the synthetic samples
  // so the newest one is now, or a lane seeded days ago measures an empty
  // window. VACUUM FULL, so the rewrite leaves no dead rows to inflate a scan.
  const [{ stale }] = await prisma.$queryRawUnsafe<Array<{ stale: boolean }>>(
    `SELECT coalesce(now() - max("capturedAt") > interval '1 hour', false) AS stale FROM "TrendVideoMetric" WHERE id LIKE 'syn_tm_%'`,
  );
  if (stale) {
    await prisma.$executeRawUnsafe(
      `UPDATE "TrendVideoMetric" SET "capturedAt" = "capturedAt" + (now() - (SELECT max("capturedAt") FROM "TrendVideoMetric" WHERE id LIKE 'syn_tm_%')) WHERE id LIKE 'syn_tm_%'`,
    );
  }
  await prisma.$executeRawUnsafe(`VACUUM (FULL, ANALYZE) "TrendVideoMetric"`);
  console.log(`| Case | Before ms | Before buffers | Before scans | After ms | After buffers | After scans |`);
  console.log(`|---|---:|---:|---|---:|---:|---|`);
  for (const c of CASES) {
    let before!: Measured;
    if (c.index) {
      await prisma
        .$transaction(async (tx) => {
          await tx.$executeRawUnsafe(`DROP INDEX IF EXISTS "${c.index}"`);
          before = await measure(tx, c.before);
          throw new Rollback();
        }, { timeout: 120_000 })
        .catch((e) => { if (!(e instanceof Rollback)) throw e; });
    } else {
      before = await measure(prisma, c.before);
    }
    const after = await measure(prisma, c.after ?? c.before);
    console.log(`| ${c.name} | ${before.ms.toFixed(2)} | ${before.buffers} | ${before.scans} | ${after.ms.toFixed(2)} | ${after.buffers} | ${after.scans} |`);
  }
}

(async () => {
  await assertLane();
  const cmd = process.argv[2];
  if (cmd === "seed") await seed();
  else if (cmd === "run") await run();
  else throw new Error("usage: data-architecture-bench.ts seed|run");
})()
  .catch((e) => { console.error(e instanceof Error ? e.message : e); process.exitCode = 1; })
  .finally(() => prisma.$disconnect());
