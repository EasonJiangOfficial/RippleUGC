/**
 * GET /api/editor/posts/[id]/edit-assets — EVERY file the creator handed over
 * for this post, each with a working download link.
 *
 * This is the other half of the multi-file hand-off. Without it the creator can
 * attach eight clips and the editor still only ever sees one video, which is
 * the gap this whole change exists to close.
 *
 * ── SCOPING, and the PR #777 lesson ───────────────────────────────────────
 * TWO ways in, and an editor needs EXACTLY ONE of them:
 *
 *   ASSIGNED     `requireEditor().creatorUserIds` — the per-seat double-scoped
 *                set of creators actually assigned to THIS editor in an org they
 *                hold a seat in AND are still a member of. It is NEVER a seat
 *                flag on its own: "is an editor" is not "is THIS creator's
 *                editor", and treating the two as the same thing is how an
 *                editor reaches another org's footage.
 *
 *   CLAIM HOLDER this editor holds a LIVE claim on an `EditRequest` raised from
 *                this post (`scheduledPostId = post.id`, `editorUserId = me`,
 *                status CLAIMED or DELIVERED).
 *
 * ⚠️ THE SECOND TERM IS NOT A WIDENING — IT IS THE MARKETPLACE. A pool job is
 * claimed by whichever in-scope editor gets there first, and that editor is
 * routinely NOT assigned to the creator. Fencing on the assignment set alone
 * 403'd every marketplace claimant off the footage they had just taken the job
 * to edit, which is the whole bug: they could see the job and not the material.
 *
 * ⚠️ THE STATUS TERM IS THE EXPIRY GUARD, and it is the same one
 * `lib/editor/asset-access.ts` applies (its `CLAIM_ACTIVE_STATUSES` is imported
 * here rather than restated, so the two surfaces cannot drift). A CANCELLED row
 * KEEPS its `editorUserId` — the Q14 delivery-timeout sweep records who
 * abandoned it — so `editorUserId = me` ALONE would keep handing a creator's raw
 * footage to an editor whose claim lapsed days ago.
 *
 * An editor with NEITHER an assignment nor a live claim is refused, unchanged.
 * A post whose creator is outside that set is a 403, and a post that does not
 * exist is a 404 — checked in that order so the two stay distinguishable to us
 * and opaque to a prober (both are refusals with no body detail).
 *
 * ── DOWNLOAD LINKS ────────────────────────────────────────────────────────
 * Short-lived presigned GET URLs (`createSignedDownloadUrl`), minted per
 * request, never stored and never public. An editor who loses their assignment
 * stops getting new links on their next load; the outstanding one expires on
 * its own.
 *
 * ═══ `?download=<assetId>` — SIGNED AT THE MOMENT OF THE PRESS ═════════════
 * The JSON listing renders as soon as the tray opens, so its presigned URLs are
 * the WRONG thing to hang a Download button on: they live
 * `DOWNLOAD_URL_TTL_SEC` (600), and an editor is expected to sit on this panel
 * far longer than ten minutes — reading the brief and watching the reference
 * video IS the job. Auto-listing plus an expiring href is how you hand someone
 * a row of buttons that are already dead.
 *
 * So the row's Download points HERE, and this mints a fresh signature per
 * press. The link in the editor's DOM is a same-origin route that never
 * expires; the capability it redirects to lives ten minutes and is spent in
 * milliseconds. The TTL did not move and nobody had to widen it.
 *
 * It re-runs the SAME scoping and the SAME query above, so there is no second
 * authorization path to keep in sync, and `assetId` is matched against the rows
 * the caller is ALREADY entitled to rather than being trusted as an id.
 *
 * This is the identical shape `app/api/editor/requests/[id]/assets/route.ts`
 * uses for the marketplace tray. Both exist because the two trays read
 * DIFFERENT tables through different key namespaces (`PostEditAsset` here,
 * `EditRequestAsset` there); the fix is shared, the data path is not.
 *
 * Only CONFIRMED assets (`uploadedAt` non-null) are listed. A half-finished
 * drag on the creator's side must never reach an editor as a download that
 * 404s.
 *
 * MONEY-FREE and METRIC-FREE: filenames, types, sizes and links. Nothing about
 * pay, earnings, or any view/like/comment counter is read or written here.
 */
import { NextResponse } from "next/server";
import { requireEditor } from "@/lib/editor/auth";
import { CLAIM_ACTIVE_STATUSES } from "@/lib/editor/asset-access";
import { prisma } from "@/lib/prisma";
import { createSignedDownloadUrl } from "@/lib/storage";
import { routeHandler } from "@/lib/api/json-boundary";

type Params = { params: Promise<{ id: string }> };

/** Ten minutes: long enough to start every download on the page, short enough
 *  that a copied link is not a lasting capability. */
const DOWNLOAD_URL_TTL_SEC = 600;

export interface EditorEditAssetView {
  id: string;
  kind: string;
  filename: string;
  contentType: string;
  sizeBytes: number;
  /** Presigned GET, expires in DOWNLOAD_URL_TTL_SEC. */
  downloadUrl: string | null;
}

async function getHandler(req: Request, { params }: Params) {
  const { userId, creatorUserIds, error } = await requireEditor();
  if (error) return error;

  const { id } = await params;

  const post = await prisma.scheduledPost.findUnique({
    where: { id },
    select: { id: true, userId: true },
  });
  if (!post) return NextResponse.json({ error: "Not found" }, { status: 404 });

  // ⚠️ The assignment set, not a role flag. See the docblock.
  if (!creatorUserIds.includes(post.userId)) {
    // Not assigned — but a marketplace claimant holds this post's job. Checked
    // ONLY on the miss, so the assigned path costs no extra query.
    // ⚠️ An absent id must REFUSE, never reach Prisma: `editorUserId: undefined`
    // DROPS the filter and would admit anyone holding any claim on this post.
    if (!userId) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }
    const liveClaim = await prisma.editRequest.count({
      where: {
        scheduledPostId: post.id,
        editorUserId: userId,
        status: { in: [...CLAIM_ACTIVE_STATUSES] },
      },
    });
    if (liveClaim === 0) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }
  }

  const rows = await prisma.postEditAsset.findMany({
    where: { scheduledPostId: id, uploadedAt: { not: null } },
    select: {
      id: true,
      kind: true,
      filename: true,
      contentType: true,
      sizeBytes: true,
      storagePath: true,
    },
    orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
  });

  // ── `?download=<assetId>` ⇒ 302 to a signature minted just now. ──────────
  // Matched against `rows` rather than trusted: an id this caller is not
  // entitled to simply is not in the list they were just scoped to, and falls
  // into the same refusal as a nonexistent one. `no-store` because the redirect
  // TARGET expires — a cached 302 would replay a dead capability.
  const wanted = new URL(req.url).searchParams.get("download");
  if (wanted) {
    const row = rows.find((r) => r.id === wanted);
    if (!row) {
      return NextResponse.json({ error: "Not found" }, { status: 404 });
    }
    const fresh = await createSignedDownloadUrl(
      row.storagePath,
      DOWNLOAD_URL_TTL_SEC,
      row.filename,
    ).catch(() => null);
    if (!fresh) {
      return NextResponse.json(
        { error: "That file isn't available to download right now." },
        { status: 404 },
      );
    }
    return NextResponse.redirect(fresh, {
      status: 302,
      headers: { "Cache-Control": "no-store" },
    });
  }

  const assets: EditorEditAssetView[] = await Promise.all(
    rows.map(async ({ storagePath, ...rest }) => ({
      ...rest,
      // ⚠️ THIS IS NOW A HEALTH SIGNAL, NOT THE DOWNLOAD TARGET. The client
      // links at `?download=<id>` above so the href cannot go stale; it reads
      // this field only to know WHICH rows are unreachable, so a broken key
      // renders "Link unavailable" instead of a button that 404s on press.
      // Signing here is free (static creds, so `getSignedUrl` is a local
      // SigV4 HMAC with no network call), and it is the only way to learn
      // that a key is bad without pressing it.
      // Still signed with the filename: the helper sanitises it into a
      // `Content-Disposition: attachment`, which is the ONLY thing that makes
      // a cross-origin S3 href save rather than open in a tab — `<a download>`
      // is ignored cross-origin. Same fix as lib/editor/asset-bundle.ts.
      downloadUrl: await createSignedDownloadUrl(
        storagePath,
        DOWNLOAD_URL_TTL_SEC,
        rest.filename,
      ).catch(() => null),
    })),
  );

  return NextResponse.json({ assets });
}

export const GET = routeHandler(
  "editor/posts/[id]/edit-assets GET",
  getHandler,
);
