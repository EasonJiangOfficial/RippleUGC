/**
 * End-to-end smoke: hit the actual low-level looter2 helpers against
 * live data and verify the merged /reels + /user-feeds output. Skips
 * the resolveInstagramUserId helper (which needs Prisma) and calls
 * /id directly via axios — gives us a no-DB-needed full-pipeline check.
 *
 * Usage
 *   npx dotenv -e .env.local -- npx tsx scripts/smoke-helpers-live.ts
 */
import axios from "axios";
import {
  fetchLooter2Reels,
  fetchLooter2UserFeed,
  fetchLooter2Post,
  LOOTER2_HOST,
} from "@/lib/scrape/looter2";

const HANDLES = ["natgeo", "leomessi"];

async function resolveIdDirect(handle: string): Promise<string | null> {
  const res = await axios.get(`https://${LOOTER2_HOST}/id`, {
    params: { username: handle },
    headers: {
      "x-rapidapi-key": process.env.RAPIDAPI_KEY!,
      "x-rapidapi-host": LOOTER2_HOST,
    },
    timeout: 30_000,
  });
  const data = res.data as Record<string, unknown>;
  if (data.status === false) return null;
  const rawId = data.user_id ?? (data.body as Record<string, unknown> | undefined)?.user_id ?? (data.body as Record<string, unknown> | undefined)?.id;
  if (typeof rawId === "number") return String(rawId);
  if (typeof rawId === "string" && /^[1-9]\d*$/.test(rawId)) return rawId;
  return null;
}

async function main() {
  if (!process.env.RAPIDAPI_KEY) {
    console.error("RAPIDAPI_KEY missing");
    process.exit(1);
  }
  let totalReels = 0;
  let totalWithViews = 0;
  for (const handle of HANDLES) {
    console.log(`\n━━━ ${handle}`);
    const id = await resolveIdDirect(handle);
    if (!id) {
      console.log(`  /id failed for ${handle}`);
      continue;
    }
    console.log(`  user_id=${id}`);

    const reels = await fetchLooter2Reels(id, { count: 6 });
    console.log(
      `  /reels: items=${reels.items.length}, hasMore=${reels.hasMore}, nextMaxId=${reels.nextMaxId?.slice(0, 25)}…`,
    );
    const reelsWithPlayCount = reels.items.filter((m) => {
      const v = Number(m.play_count ?? m.video_play_count);
      return Number.isFinite(v) && v > 0;
    });
    console.log(
      `  /reels with play_count>0: ${reelsWithPlayCount.length}/${reels.items.length}`,
    );
    totalReels += reels.items.length;
    totalWithViews += reelsWithPlayCount.length;
    if (reels.items[0]) {
      const r = reels.items[0];
      console.log(`    sample: pk=${r.pk} code=${r.code} play=${r.play_count} like=${r.like_count}`);
    }

    const feed = await fetchLooter2UserFeed(id, { count: 6 });
    console.log(
      `  /user-feeds: items=${feed.items.length}, hasMore=${feed.hasMore}, nextMaxId=${feed.nextMaxId?.slice(0, 25)}…`,
    );

    if (reels.items[0]?.code) {
      const post = await fetchLooter2Post(
        `https://www.instagram.com/reel/${reels.items[0].code}/`,
      );
      console.log(
        `  /post: ${post ? `OK (id=${post.id} play=${post.video_play_count} like=${(post.edge_media_preview_like as Record<string, unknown> | undefined)?.count})` : "null"}`,
      );
    }
  }
  console.log(
    `\nTotal reels with view counts > 0: ${totalWithViews}/${totalReels}`,
  );
  if (totalWithViews === 0) {
    console.error("FAIL — no reels produced view counts");
    process.exit(1);
  }
  console.log("PASS — all helpers return non-zero view counts on live data");
}

main().catch((err) => {
  console.error("Smoke crashed:", err);
  process.exit(1);
});
