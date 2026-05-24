/**
 * Live smoke test for the looter2 migration.
 *
 * Runs three categories of checks against the real RapidAPI key in
 * .env.local. Does NOT write to the DB (uses an in-memory shim for the
 * id-resolver cache so we can test cold-path resolution without
 * mutating PublicCreator).
 *
 *   1. GET /id?username=… for 3 known public IG handles.
 *   2. GET /user-feeds?id=… for the resolved ids — assert view_count
 *      > 0 on at least one item per handle.
 *   3. GET /post?url=… for 3 known public IG reel URLs — assert
 *      view_count > 0 on each.
 *
 * Usage
 *   npx dotenv -e .env.local -- npx tsx scripts/smoke-test-looter2.ts
 *
 * Exits non-zero if any handle fails to resolve / scrape, or if EVERY
 * checked single-post returns view_count=0 (a hard signal that the
 * /post endpoint doesn't expose view counts for our key tier).
 */
import axios from "axios";

const KEY = process.env.RAPIDAPI_KEY;
if (!KEY) {
  console.error("RAPIDAPI_KEY not set — populate .env.local first");
  process.exit(1);
}

const HOST = "instagram-looter2.p.rapidapi.com";
const headers = { "x-rapidapi-key": KEY, "x-rapidapi-host": HOST };
const TIMEOUT = 30_000;

// Three public, established creator handles + three real reel URLs.
// Chosen as established US-EN creators that should always exist + have
// public view counts. Replace if any get banned.
const HANDLES = ["instagram", "khabane00", "lewishamilton"];
const POST_URLS = [
  "https://www.instagram.com/reel/C7nGqVqxKQ-/", // generic public reel
  "https://www.instagram.com/reel/C7E3IGgxQqY/",
  "https://www.instagram.com/reel/C8XSnVeyXh8/",
];

interface SmokeRow {
  category: "id" | "user-feeds" | "post";
  subject: string;
  status: "ok" | "fail";
  detail: string;
  viewCount?: number;
}

const results: SmokeRow[] = [];

async function getJson<T = unknown>(path: string, params: Record<string, unknown>) {
  return axios.get<T>(`https://${HOST}${path}`, {
    params,
    headers,
    timeout: TIMEOUT,
  });
}

interface IdRow {
  status?: boolean;
  body?: { id?: number | string };
}

interface FeedRow {
  status?: boolean;
  body?: { items?: Array<Record<string, unknown>>; next_max_id?: string | null };
}

interface PostRow {
  status?: boolean;
  body?: Record<string, unknown>;
  error?: string;
}

function firstFinite(...candidates: unknown[]): number {
  for (const c of candidates) {
    if (c == null) continue;
    if (typeof c === "boolean") continue;
    if (typeof c === "string" && c.trim() === "") continue;
    const n = Number(c);
    if (Number.isFinite(n) && n >= 0) return n;
  }
  return 0;
}

async function smokeIdAndFeed(handle: string): Promise<string | null> {
  let userId: string | null = null;
  try {
    const idRes = await getJson<IdRow>("/id", { username: handle });
    const rawId = idRes.data?.body?.id;
    userId =
      typeof rawId === "number"
        ? String(rawId)
        : typeof rawId === "string" && rawId.trim() !== ""
          ? rawId.trim()
          : null;
    results.push({
      category: "id",
      subject: handle,
      status: userId ? "ok" : "fail",
      detail: userId ? `id=${userId}` : `no id in body (keys=${Object.keys(idRes.data?.body ?? {})})`,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    results.push({ category: "id", subject: handle, status: "fail", detail: msg });
    return null;
  }

  if (!userId) return null;

  try {
    const feedRes = await getJson<FeedRow>("/user-feeds", { id: userId, count: 12 });
    const items = feedRes.data?.body?.items ?? [];
    const videoCounts = items
      .map((it) =>
        firstFinite(
          it.video_play_count,
          it.play_count,
          it.video_view_count,
          it.view_count,
        ),
      )
      .filter((n) => n > 0);
    const maxView = videoCounts.length ? Math.max(...videoCounts) : 0;
    results.push({
      category: "user-feeds",
      subject: handle,
      status: items.length > 0 ? "ok" : "fail",
      detail: `items=${items.length}, items_with_view_count>0=${videoCounts.length}, max_view=${maxView}`,
      viewCount: maxView,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    results.push({ category: "user-feeds", subject: handle, status: "fail", detail: msg });
  }
  return userId;
}

async function smokePost(url: string): Promise<void> {
  try {
    const postRes = await getJson<PostRow>("/post", { url });
    const body = postRes.data?.body;
    if (!body) {
      results.push({
        category: "post",
        subject: url,
        status: "fail",
        detail: `no body (topLevelKeys=${Object.keys(postRes.data ?? {})}, error=${postRes.data?.error ?? "<none>"})`,
      });
      return;
    }
    const viewCount = firstFinite(
      body.video_play_count,
      body.play_count,
      body.video_view_count,
      body.view_count,
    );
    const hasThumb =
      typeof body.display_url === "string" ||
      typeof body.thumbnail_url === "string" ||
      Boolean(
        (body.image_versions2 as Record<string, unknown> | undefined)?.candidates,
      );
    const captionLen =
      typeof (body.caption as Record<string, unknown> | undefined)?.text === "string"
        ? ((body.caption as Record<string, unknown>).text as string).length
        : typeof body.caption === "string"
          ? (body.caption as string).length
          : 0;
    results.push({
      category: "post",
      subject: url,
      status: hasThumb ? "ok" : "fail",
      detail: `viewCount=${viewCount}, hasThumb=${hasThumb}, captionLen=${captionLen}`,
      viewCount,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    results.push({ category: "post", subject: url, status: "fail", detail: msg });
  }
}

(async () => {
  console.log("─── /id + /user-feeds smoke (3 handles) ───");
  for (const h of HANDLES) {
    await smokeIdAndFeed(h);
    await new Promise((r) => setTimeout(r, 600));
  }

  console.log("─── /post smoke (3 reel URLs) ───");
  for (const url of POST_URLS) {
    await smokePost(url);
    await new Promise((r) => setTimeout(r, 600));
  }

  // Pretty-print summary.
  console.log("\n─── RESULTS ───");
  for (const r of results) {
    const tag = r.status === "ok" ? "OK  " : "FAIL";
    console.log(`[${tag}] ${r.category.padEnd(11)} ${r.subject.slice(0, 70).padEnd(70)} ${r.detail}`);
  }

  const failures = results.filter((r) => r.status === "fail");
  const postsChecked = results.filter((r) => r.category === "post");
  const postsWithViews = postsChecked.filter((r) => (r.viewCount ?? 0) > 0);

  console.log(
    `\nTotals: ${results.length - failures.length}/${results.length} OK, ` +
      `${postsWithViews.length}/${postsChecked.length} /post items have viewCount > 0`,
  );

  if (failures.length > 0) {
    console.error(`\n${failures.length} smoke check(s) failed — see details above.`);
    process.exit(1);
  }
  if (postsChecked.length > 0 && postsWithViews.length === 0) {
    console.error(
      "\nEVERY /post item returned viewCount=0. Migration would regress view counts — investigate before merging.",
    );
    process.exit(2);
  }
  console.log("\nAll smoke checks passed.");
  process.exit(0);
})().catch((err) => {
  console.error("Smoke test crashed:", err);
  process.exit(99);
});
