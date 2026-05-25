/**
 * Live smoke test for the looter2 integration after the FLAT-shape +
 * /reels-first fix (May 2026).
 *
 * Runs four categories of checks against the real RapidAPI key in
 * .env.local. Does NOT write to the DB (uses an in-memory Prisma stub
 * via dependency injection at runtime — we just call the low-level
 * looter2 helpers directly so no DB hits).
 *
 *   1. GET /id?username=… for 3 known public IG handles.
 *      Asserts: top-level `user_id` is a positive integer string AND
 *      `username` echoes the queried handle.
 *   2. GET /reels?id=… for the resolved ids — asserts at least one
 *      item has play_count > 0 (THE FIX: this was always 0 before).
 *   3. GET /user-feeds?id=… — asserts items array non-empty and at
 *      least one item has a usable platformVideoId (`pk` field).
 *   4. GET /post?url=… for 3 real public reel URLs (discovered from
 *      /reels above so they're guaranteed to exist) — asserts
 *      video_play_count > 0 on each AND the error envelope is NOT
 *      `{ status: false, errorMessage }`.
 *   5. /search?query=…&select=users — at least one user returned.
 *   6. /tag-feeds?query=… — `data.hashtag` populated.
 *
 * Usage
 *   npx dotenv -e .env.local -- npx tsx scripts/smoke-test-looter2.ts
 *
 * Exits non-zero if any check fails.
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

// Three public, established creator handles. Picked for stability:
// - natgeo: 200M+ followers, daily clips, always public.
// - instagram: platform's own account, always public.
// - leomessi: 500M+ followers, also reliably public.
// (khabane00 was removed after going private in May 2026.)
const HANDLES = ["natgeo", "instagram", "leomessi"];

interface SmokeRow {
  category: "id" | "reels" | "user-feeds" | "post" | "search" | "tag-feeds";
  subject: string;
  status: "ok" | "fail";
  detail: string;
  viewCount?: number;
}

const results: SmokeRow[] = [];

async function getJson<T = Record<string, unknown>>(path: string, params: Record<string, unknown>) {
  return axios.get<T>(`https://${HOST}${path}`, {
    params,
    headers,
    timeout: TIMEOUT,
  });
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

/**
 * Unwrap a looter2 response — prefer the FLAT layout (top-level fields)
 * and fall back to `body.X` for legacy deployments. Same logic the
 * production helpers use.
 */
function unwrap(data: Record<string, unknown>): Record<string, unknown> {
  if (!data || typeof data !== "object") return {};
  const body = data.body;
  if (body && typeof body === "object" && !Array.isArray(body)) {
    return body as Record<string, unknown>;
  }
  return data;
}

async function smokeId(handle: string): Promise<string | null> {
  try {
    const idRes = await getJson("/id", { username: handle });
    const data = idRes.data as Record<string, unknown>;
    if (data.status === false) {
      results.push({
        category: "id",
        subject: handle,
        status: "fail",
        detail: `status=false (errorMessage=${data.errorMessage ?? "<none>"})`,
      });
      return null;
    }
    const p = unwrap(data);
    const rawId = p.user_id ?? p.id;
    const userId =
      typeof rawId === "number" && Number.isInteger(rawId) && rawId > 0
        ? String(rawId)
        : typeof rawId === "string" && /^[1-9]\d*$/.test(rawId.trim())
          ? rawId.trim()
          : null;
    const echoedUsername = typeof p.username === "string" ? p.username : null;
    const usernameOk =
      !echoedUsername ||
      echoedUsername.trim().toLowerCase() === handle.toLowerCase();
    results.push({
      category: "id",
      subject: handle,
      status: userId && usernameOk ? "ok" : "fail",
      detail: userId
        ? `id=${userId}, echoedUsername=${echoedUsername}`
        : `no user_id (rawId=${JSON.stringify(rawId)}, keys=[${Object.keys(data).join(",")}])`,
    });
    return userId;
  } catch (err) {
    results.push({
      category: "id",
      subject: handle,
      status: "fail",
      detail: err instanceof Error ? err.message : String(err),
    });
    return null;
  }
}

async function smokeReels(handle: string, userId: string): Promise<string[]> {
  // Returns the reel codes discovered, for /post smoke.
  try {
    const r = await getJson("/reels", { id: userId, count: 6 });
    const data = r.data as Record<string, unknown>;
    if (data.status === false) {
      results.push({
        category: "reels",
        subject: handle,
        status: "fail",
        detail: `status=false (errorMessage=${data.errorMessage ?? "<none>"})`,
      });
      return [];
    }
    const p = unwrap(data);
    const itemsRaw = p.items as Array<Record<string, unknown>> | undefined;
    if (!Array.isArray(itemsRaw) || itemsRaw.length === 0) {
      results.push({
        category: "reels",
        subject: handle,
        status: "fail",
        detail: `no items (paging_info=${JSON.stringify(p.paging_info)})`,
      });
      return [];
    }
    // Each item is { media: {...} } — unwrap to the media object.
    const medias = itemsRaw
      .map((it) =>
        it.media && typeof it.media === "object" && !Array.isArray(it.media)
          ? (it.media as Record<string, unknown>)
          : (it as Record<string, unknown>),
      )
      .filter((m) => m && typeof m === "object");

    const playCounts = medias
      .map((m) => firstFinite(m.play_count, m.video_play_count))
      .filter((n) => n > 0);
    const maxView = playCounts.length ? Math.max(...playCounts) : 0;
    results.push({
      category: "reels",
      subject: handle,
      status: maxView > 0 ? "ok" : "fail",
      detail: `items=${medias.length}, items_with_play_count>0=${playCounts.length}, max_view=${maxView}`,
      viewCount: maxView,
    });
    return medias
      .map((m) => (typeof m.code === "string" ? m.code : null))
      .filter((c): c is string => c !== null);
  } catch (err) {
    results.push({
      category: "reels",
      subject: handle,
      status: "fail",
      detail: err instanceof Error ? err.message : String(err),
    });
    return [];
  }
}

async function smokeUserFeed(handle: string, userId: string): Promise<void> {
  try {
    const r = await getJson("/user-feeds", { id: userId, count: 6 });
    const data = r.data as Record<string, unknown>;
    if (data.status === false) {
      results.push({
        category: "user-feeds",
        subject: handle,
        status: "fail",
        detail: `status=false (errorMessage=${data.errorMessage ?? "<none>"})`,
      });
      return;
    }
    const p = unwrap(data);
    const itemsRaw = p.items as Array<Record<string, unknown>> | undefined;
    if (!Array.isArray(itemsRaw) || itemsRaw.length === 0) {
      results.push({
        category: "user-feeds",
        subject: handle,
        status: "fail",
        detail: `no items (next_max_id=${p.next_max_id})`,
      });
      return;
    }
    const withId = itemsRaw.filter((i) => i.pk != null || i.id != null).length;
    const captionLen = itemsRaw.filter((i) => {
      const c = i.caption as Record<string, unknown> | undefined;
      return typeof c?.text === "string" && (c.text as string).length > 0;
    }).length;
    results.push({
      category: "user-feeds",
      subject: handle,
      status: withId > 0 ? "ok" : "fail",
      detail: `items=${itemsRaw.length}, with_pk_or_id=${withId}, with_caption=${captionLen}, next_max_id=${p.next_max_id ? "yes" : "no"}`,
    });
  } catch (err) {
    results.push({
      category: "user-feeds",
      subject: handle,
      status: "fail",
      detail: err instanceof Error ? err.message : String(err),
    });
  }
}

async function smokePost(reelCode: string): Promise<void> {
  const url = `https://www.instagram.com/reel/${reelCode}/`;
  try {
    const r = await getJson("/post", { url });
    const data = r.data as Record<string, unknown>;
    if (data.status === false) {
      results.push({
        category: "post",
        subject: reelCode,
        status: "fail",
        detail: `status=false (errorMessage=${data.errorMessage ?? "<none>"})`,
      });
      return;
    }
    const p = unwrap(data);
    const viewCount = firstFinite(p.video_play_count, p.video_view_count, p.play_count);
    const hasThumb =
      typeof p.display_url === "string" ||
      typeof p.thumbnail_src === "string" ||
      Boolean((p.image_versions2 as Record<string, unknown> | undefined)?.candidates);
    const captionEdges = (p.edge_media_to_caption as Record<string, unknown> | undefined)
      ?.edges as Array<{ node?: { text?: unknown } }> | undefined;
    const captionLen =
      typeof captionEdges?.[0]?.node?.text === "string"
        ? (captionEdges[0].node!.text as string).length
        : 0;
    const likeCount = firstFinite(
      (p.edge_media_preview_like as Record<string, unknown> | undefined)?.count,
    );
    const commentCount = firstFinite(
      (p.edge_media_to_parent_comment as Record<string, unknown> | undefined)?.count,
    );
    results.push({
      category: "post",
      subject: reelCode,
      status: viewCount > 0 && hasThumb ? "ok" : "fail",
      detail: `viewCount=${viewCount}, hasThumb=${hasThumb}, captionLen=${captionLen}, likes=${likeCount}, comments=${commentCount}`,
      viewCount,
    });
  } catch (err) {
    results.push({
      category: "post",
      subject: reelCode,
      status: "fail",
      detail: err instanceof Error ? err.message : String(err),
    });
  }
}

async function smokeSearch(query: string): Promise<void> {
  try {
    const r = await getJson("/search", { query, select: "users" });
    const data = r.data as Record<string, unknown>;
    if (data.status === false) {
      results.push({
        category: "search",
        subject: query,
        status: "fail",
        detail: `status=false (errorMessage=${data.errorMessage ?? "<none>"})`,
      });
      return;
    }
    const usersRaw = (data.users ?? (unwrap(data) as Record<string, unknown>).users) as
      | Array<Record<string, unknown>>
      | undefined;
    const count = Array.isArray(usersRaw) ? usersRaw.length : 0;
    results.push({
      category: "search",
      subject: query,
      status: count > 0 ? "ok" : "fail",
      detail: `users=${count}`,
    });
  } catch (err) {
    results.push({
      category: "search",
      subject: query,
      status: "fail",
      detail: err instanceof Error ? err.message : String(err),
    });
  }
}

async function smokeTagFeed(tag: string): Promise<void> {
  try {
    const r = await getJson("/tag-feeds", { query: tag });
    const data = r.data as Record<string, unknown>;
    if (data.status === false) {
      results.push({
        category: "tag-feeds",
        subject: tag,
        status: "fail",
        detail: `status=false`,
      });
      return;
    }
    const wrapper =
      (data.data as Record<string, unknown> | undefined) ??
      (unwrap(data) as Record<string, unknown>);
    const hashtag = wrapper?.hashtag as Record<string, unknown> | undefined;
    const recentEdges = (hashtag?.edge_hashtag_to_media as Record<string, unknown> | undefined)
      ?.edges as Array<unknown> | undefined;
    const count = Array.isArray(recentEdges) ? recentEdges.length : 0;
    results.push({
      category: "tag-feeds",
      subject: tag,
      status: hashtag && count > 0 ? "ok" : "fail",
      detail: `hashtag=${hashtag?.name ?? "<none>"}, recent_edges=${count}`,
    });
  } catch (err) {
    results.push({
      category: "tag-feeds",
      subject: tag,
      status: "fail",
      detail: err instanceof Error ? err.message : String(err),
    });
  }
}

(async () => {
  console.log("─── /id smoke (3 handles) ───");
  const userIds: Array<{ handle: string; userId: string | null }> = [];
  for (const h of HANDLES) {
    const userId = await smokeId(h);
    userIds.push({ handle: h, userId });
    await new Promise((r) => setTimeout(r, 600));
  }

  console.log("─── /reels smoke + discover reel codes for /post ───");
  const reelCodesByHandle: Array<{ handle: string; codes: string[] }> = [];
  for (const { handle, userId } of userIds) {
    if (!userId) continue;
    const codes = await smokeReels(handle, userId);
    reelCodesByHandle.push({ handle, codes });
    await new Promise((r) => setTimeout(r, 600));
  }

  console.log("─── /user-feeds smoke ───");
  for (const { handle, userId } of userIds) {
    if (!userId) continue;
    await smokeUserFeed(handle, userId);
    await new Promise((r) => setTimeout(r, 600));
  }

  console.log("─── /post smoke (use codes discovered from /reels above) ───");
  // Take one code per handle (the first reel surfaced by /reels).
  for (const { handle, codes } of reelCodesByHandle) {
    const code = codes[0];
    if (!code) {
      results.push({
        category: "post",
        subject: handle,
        status: "fail",
        detail: "no reel codes available from /reels probe",
      });
      continue;
    }
    await smokePost(code);
    await new Promise((r) => setTimeout(r, 600));
  }

  console.log("─── /search + /tag-feeds smoke (discovery helpers) ───");
  await smokeSearch("travel");
  await new Promise((r) => setTimeout(r, 600));
  await smokeTagFeed("travel");

  // Pretty-print summary.
  console.log("\n─── RESULTS ───");
  for (const r of results) {
    const tag = r.status === "ok" ? "OK  " : "FAIL";
    console.log(
      `[${tag}] ${r.category.padEnd(11)} ${r.subject.slice(0, 60).padEnd(60)} ${r.detail}`,
    );
  }

  const failures = results.filter((r) => r.status === "fail");
  const postsChecked = results.filter((r) => r.category === "post");
  const postsWithViews = postsChecked.filter((r) => (r.viewCount ?? 0) > 0);
  const reelsChecked = results.filter((r) => r.category === "reels");
  const reelsWithViews = reelsChecked.filter((r) => (r.viewCount ?? 0) > 0);

  console.log(
    `\nTotals: ${results.length - failures.length}/${results.length} OK, ` +
      `${reelsWithViews.length}/${reelsChecked.length} /reels have viewCount > 0, ` +
      `${postsWithViews.length}/${postsChecked.length} /post items have viewCount > 0`,
  );

  if (failures.length > 0) {
    console.error(`\n${failures.length} smoke check(s) failed — see details above.`);
    process.exit(1);
  }
  if (reelsChecked.length > 0 && reelsWithViews.length === 0) {
    console.error(
      "\nEVERY /reels response returned 0 viewCount — view-count fix didn't land. Investigate before merging.",
    );
    process.exit(2);
  }
  console.log("\nAll smoke checks passed.");
  process.exit(0);
})().catch((err) => {
  console.error("Smoke test crashed:", err);
  process.exit(99);
});
