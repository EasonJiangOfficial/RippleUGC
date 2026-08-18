/**
 * TEMP one-shot: scrape IG reels + TikTok posts for lj.tradez / ljtradesinvo
 * via existing RapidAPI helpers → CSV.
 *
 * Usage:
 *   DOTENV_CONFIG_PATH=.env.local npx tsx -r dotenv/config scripts/tmp-lj-tradez-ig-tt-views.ts
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { scrapeInstagramViaRapidApi } from "@/lib/scrape/instagram-inspiration";
import type { InspirationVideoData } from "@/lib/scrape/instagram-inspiration";
import { scrapeTikTokInspiration } from "@/lib/scrape/tiktok-inspiration";

const IG_HANDLE = "lj.tradez";
const TT_HANDLE = "ljtradesinvo";
/** IG paginates (up to 5 pages × 50); TikTok list endpoint caps ~35/request. */
const IG_LIMIT = 100;
const TT_LIMIT = 35;
const OUT =
  process.argv[2] ??
  resolve(process.cwd(), "tmp/lj-tradez-ig-tt-views.csv");

type Row = {
  platform: "instagram" | "tiktok";
  handle: string;
  video_id: string;
  url: string;
  posted_at: string;
  views: number;
  likes: number;
  comments: number;
  caption: string;
};

function csvEscape(v: string | number): string {
  const s = String(v);
  if (/[",\n\r]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

function toRow(
  platform: "instagram" | "tiktok",
  handle: string,
  v: InspirationVideoData,
): Row {
  return {
    platform,
    handle,
    video_id: v.platformVideoId,
    url: v.postUrl,
    posted_at: v.postedAt.toISOString(),
    views: v.viewCount,
    likes: v.likeCount,
    comments: v.commentCount,
    caption: (v.caption ?? "").replace(/\s+/g, " ").trim().slice(0, 120),
  };
}

function rowsToCsv(rows: Row[]): string {
  const headers = [
    "platform",
    "handle",
    "video_id",
    "url",
    "posted_at",
    "views",
    "likes",
    "comments",
    "caption",
  ] as const;
  const lines = [headers.join(",")];
  for (const r of rows) {
    lines.push(headers.map((h) => csvEscape(r[h])).join(","));
  }
  return lines.join("\n") + "\n";
}

async function main(): Promise<void> {
  if (!process.env.RAPIDAPI_KEY) {
    throw new Error(
      "RAPIDAPI_KEY missing (load via DOTENV_CONFIG_PATH=.env.local)",
    );
  }
  console.log(
    `[tmp] RAPIDAPI_KEY present (len=${process.env.RAPIDAPI_KEY.length})`,
  );

  const rows: Row[] = [];
  const errors: string[] = [];

  // ── Instagram (Looter2: /reels + /user-feeds, paginated) ──
  try {
    console.log(`[tmp] IG @${IG_HANDLE} limit=${IG_LIMIT}…`);
    const ig = await scrapeInstagramViaRapidApi(
      IG_HANDLE,
      IG_LIMIT,
      undefined,
      "interactive",
    );
    for (const v of ig) rows.push(toRow("instagram", IG_HANDLE, v));
    console.log(`[tmp] IG OK — ${ig.length} videos`);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    errors.push(`instagram: ${msg}`);
    console.error(`[tmp] IG FAIL: ${msg}`);
  }

  // ── TikTok (tiktok-api23: /api/user/info + /api/user/posts, first page ≤35) ──
  try {
    console.log(`[tmp] TT @${TT_HANDLE} limit=${TT_LIMIT}…`);
    const tt = await scrapeTikTokInspiration(TT_HANDLE, TT_LIMIT, "interactive");
    for (const v of tt) rows.push(toRow("tiktok", TT_HANDLE, v));
    console.log(`[tmp] TT OK — ${tt.length} videos`);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    errors.push(`tiktok: ${msg}`);
    console.error(`[tmp] TT FAIL: ${msg}`);
  }

  mkdirSync(dirname(OUT), { recursive: true });
  writeFileSync(OUT, rowsToCsv(rows), "utf8");

  const igCount = rows.filter((r) => r.platform === "instagram").length;
  const ttCount = rows.filter((r) => r.platform === "tiktok").length;

  console.log(
    JSON.stringify(
      {
        out: OUT,
        totals: { all: rows.length, instagram: igCount, tiktok: ttCount },
        limits: {
          instagram: "paginated up to limit (max ~5 pages × 50 via Looter2)",
          tiktok: "single page, API count capped at 35",
        },
        errors,
        sample: rows.slice(0, 5),
      },
      null,
      2,
    ),
  );

  if (rows.length === 0) process.exit(1);
}

void main();
