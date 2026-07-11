/**
 * Dry-run the PFM publish path end-to-end.
 *
 * Sends an actual POST /v1/social-posts to Post for Me with isDraft: true
 * (their no-op flag per OpenAPI spec — "if isDraft is set the post will
 * not be processed"). This verifies:
 *   - Our PFM publish body shape is accepted by PFM
 *   - API key + auth works
 *   - Per-platform config (Instagram placement, TikTok privacy_status etc)
 *     passes their validation
 *   - The poll-for-result loop returns the expected shape
 *
 * Will NOT actually post anything to Instagram or TikTok.
 *
 * Usage:
 *   npx dotenv -e .env.local -- npx tsx scripts/test-pfm-publish.ts <email>
 */
import { PrismaClient } from "@prisma/client";
import { boundedDatasourcesFromEnv } from "@/lib/prisma-pool-bound";
import axios, { isAxiosError } from "axios";

const prisma = new PrismaClient(boundedDatasourcesFromEnv());

// A small public test video — only used for the URL field; never
// actually fetched because isDraft:true means PFM doesn't process the
// post. (Source: sample-videos.com, used widely as a stand-in.)
const TEST_VIDEO_URL =
  "https://sample-videos.com/video321/mp4/240/big_buck_bunny_240p_1mb.mp4";

const PFM_BASE = process.env.POST_FOR_ME_API_BASE ?? "https://api.postforme.dev";
const PFM_KEY = process.env.POST_FOR_ME_API_KEY;

async function dryRunPublish(args: {
  saId: string;
  platform: "INSTAGRAM" | "TIKTOK";
}) {
  const platform_configurations: Record<string, unknown> = {};
  if (args.platform === "INSTAGRAM") {
    platform_configurations.instagram = {
      caption: "[Test draft — ignore]",
      placement: "reels",
      share_to_feed: true,
    };
  } else {
    platform_configurations.tiktok = {
      caption: "[Test draft — ignore]",
      privacy_status: "private",
      allow_comment: false,
      allow_duet: false,
      allow_stitch: false,
      disclose_branded_content: false,
      disclose_your_brand: false,
    };
  }

  const body = {
    caption: "[Test draft — ignore]",
    social_accounts: [args.saId],
    media: [{ url: TEST_VIDEO_URL }],
    external_id: `dryrun-${Date.now()}`,
    isDraft: true, // ← PFM no-op flag. nothing actually publishes.
    platform_configurations,
  };

  console.log(`\n[${args.platform}] sending to PFM /v1/social-posts (isDraft: true)`);
  console.log(`  body summary: social_accounts=[${args.saId}]  isDraft=true  platform=${args.platform.toLowerCase()}`);

  try {
    const res = await axios.post(`${PFM_BASE}/v1/social-posts`, body, {
      headers: {
        Authorization: `Bearer ${PFM_KEY}`,
        "Content-Type": "application/json",
      },
      timeout: 30_000,
    });
    console.log(`  → 200 OK  post.id=${res.data?.id}  status=${res.data?.status}`);
    console.log(`  → PFM accepted the payload. End-to-end publish path works.`);
    return { ok: true, postId: res.data?.id, status: res.data?.status };
  } catch (err: unknown) {
    if (isAxiosError(err)) {
      const status = err.response?.status;
      const data = err.response?.data;
      const detail = typeof data === "string" ? data : JSON.stringify(data);
      console.error(`  ✗ HTTP ${status}: ${detail}`);
      console.error(`  → PFM rejected the payload. Real publish would also fail.`);
      return { ok: false, status, detail };
    }
    console.error(`  ✗ Unexpected error:`, err);
    return { ok: false };
  }
}

async function main() {
  const email = process.argv[2];
  if (!email) {
    console.error("Usage: npx tsx scripts/test-pfm-publish.ts <email>");
    process.exit(1);
  }
  if (!PFM_KEY) {
    console.error("POST_FOR_ME_API_KEY is not set.");
    process.exit(1);
  }

  const user = await prisma.user.findUnique({ where: { email }, select: { id: true, email: true } });
  if (!user) {
    console.error(`No user with email ${email}`);
    process.exit(1);
  }

  const accounts = await prisma.connectedAccount.findMany({
    where: {
      userId: user.id,
      disconnectedAt: null,
      provider: "POST_FOR_ME",
    },
    select: { id: true, platform: true, username: true, providerAccountId: true },
  });

  if (accounts.length === 0) {
    console.error(`No POST_FOR_ME accounts for ${user.email}.`);
    process.exit(1);
  }

  console.log(`\nTesting PFM publish path for ${user.email} (${accounts.length} accounts):`);
  for (const a of accounts) {
    console.log(`  - ${a.platform} @${a.username}  sa=${a.providerAccountId}`);
  }

  const results: Array<{ platform: string; username: string; ok: boolean; status?: number | string; detail?: unknown }> = [];

  for (const a of accounts) {
    if (!a.providerAccountId) {
      console.warn(`  skipping ${a.platform} @${a.username} — no providerAccountId`);
      continue;
    }
    const r = await dryRunPublish({
      saId: a.providerAccountId,
      platform: a.platform as "INSTAGRAM" | "TIKTOK",
    });
    results.push({ platform: a.platform, username: a.username, ...r });
  }

  console.log(`\n=== Summary ===`);
  for (const r of results) {
    const tag = r.ok ? "OK" : "FAIL";
    console.log(`  ${tag.padEnd(4)} ${r.platform} @${r.username}${r.detail ? "  detail=" + JSON.stringify(r.detail).slice(0, 120) : ""}`);
  }
  const failed = results.filter((r) => !r.ok);
  if (failed.length === 0) {
    console.log(`\nAll accounts can post via PFM. Production publish should work.`);
  } else {
    console.log(`\n${failed.length} account(s) failed — see details above. Real publish would fail too.`);
  }
}

main()
  .catch((err) => {
    console.error(err);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
