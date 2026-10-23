/**
 * GET /api/editor/requests/[id]/assets — the claim holder downloads the
 * creator's ingredients (owner, 2026-08-03: *"on the editor side when they take
 * the job they should be able to download all the assets."*).
 *
 * Returns EVERY ingredient on the request with a SHORT-LIVED presigned GET each
 * — filename, kind and size alongside, so the editor knows what they are about
 * to pull before they pull it. That single response is both "download this one"
 * and "download all": the client already has every link.
 *
 * ═══ WHY THE AUTH LIVES IN A PURE MODULE, NOT HERE ═════════════════════════
 * A presigned URL is a BEARER TOKEN — it works for anyone holding the string,
 * with no cookie, until it expires. So minting one is the only enforcement
 * point that exists, and it must be decidable without a database or a session
 * in order to be exhaustively testable. `decideEditRequestAssetAccess`
 * (lib/editor/asset-access.ts) is that decision; this handler reads the row,
 * resolves the session, and obeys. The four denials that matter —
 * an editor who never claimed it, an editor in another org, a HOLDER WHOSE
 * CLAIM WAS RELEASED, and a holder whose request was CANCELLED by the Q14
 * timeout — are pinned in lib/editor/__tests__/asset-access.test.ts.
 *
 * ═══ NOT `requireEditor()` ═════════════════════════════════════════════════
 * Three principals may read these files: the CLAIM HOLDER, the OWNING CREATOR
 * (it is their own footage), and STAFF. `requireEditor()` would refuse the
 * creator outright, and would ALSO admit every other editor in the acting org —
 * exactly the population that must not get another editor's job files. So the
 * gate here is only "is there a session", and the PREDICATE is the gate.
 *
 * ⚠️ `isStaff` is read from the DATABASE, not from the JWT. lib/editor/auth.ts
 * makes the same call and says why: the token is a snapshot and a revoked admin
 * would keep their claim in it until it refreshes.
 *
 * ═══ `?download=<assetId>` — ONE FILE, SIGNED AT THE MOMENT OF THE PRESS ═══
 * The JSON listing is the DEFAULT STATE of the editor's panel: it renders the
 * moment the job opens, because the editor could not previously tell what the
 * creator had sent without first pressing a button (owner: *"it should allow me
 * to see all the files"*, *"this should just be the default state"*).
 *
 * That makes the listing's own presigned URLs unusable as the download target.
 * They live for `EDIT_REQUEST_ASSET_URL_TTL_SECONDS` (300), and an editor is
 * EXPECTED to sit on this panel far longer than that — reading the brief and
 * watching the reference video is the job. Auto-listing plus a 5-minute link is
 * how you hand someone a list of buttons that are already dead.
 *
 * So the row's Download points HERE instead, and this mints a fresh signature
 * per press. The link in the editor's DOM is a same-origin route that never
 * expires; the capability it redirects to lives 5 minutes and is used within
 * milliseconds. The TTL is unchanged and no one had to widen it.
 *
 * It re-enters `getEditRequestAssetBundle`, so the access predicate AND the
 * per-row key-namespace guard are byte-identical to the listing's — there is no
 * second authorization path to keep in sync, and `assetId` is matched against
 * the bundle the caller is ALREADY entitled to rather than being trusted.
 *
 * ═══ EVERY DENIAL IS A 404 WITH ONE MESSAGE ════════════════════════════════
 * "No such request", "not yours" and "your claim lapsed" are indistinguishable
 * from outside. A 403 would confirm the id exists and turn this into an
 * enumeration oracle for other orgs' request ids — the same reason
 * `claimEditRequest` 404s an out-of-scope request.
 */
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireSession } from "@/lib/session";
import { routeHandler } from "@/lib/api/json-boundary";
import { checkRateLimit } from "@/lib/rate-limit";
import { getEditRequestAssetBundle } from "@/lib/editor/asset-bundle";

type Params = { params: Promise<{ id: string }> };

async function getHandler(_req: Request, { params }: Params) {
  const { userId, error } = await requireSession();
  if (error) return error;

  // Minting signed URLs is cheap for us and expensive for the bucket, and each
  // response hands out up to `MAX_INGREDIENTS_PER_REQUEST` capabilities. Same
  // reasoning as the ingredient presign route, which also rate-limits where the
  // older org-resources presign does not.
  const rl = await checkRateLimit(`edit-request-assets:${userId}`, {
    maxRequests: 60,
    windowSec: 60,
  });
  if (!rl.allowed) {
    return NextResponse.json(
      { error: "Too many download requests. Please slow down." },
      { status: 429 },
    );
  }

  const { id } = await params;

  const viewer = await prisma.user.findUnique({
    where: { id: userId! },
    select: { adminRole: true },
  });

  const bundle = await getEditRequestAssetBundle({
    editRequestId: id,
    viewerUserId: userId!,
    isStaff: viewer?.adminRole === "ADMIN",
  });

  if (!bundle.ok) {
    return NextResponse.json({ error: bundle.message }, { status: bundle.status });
  }

  // ── `?download=<assetId>` ⇒ 302 to a signature minted just now. ──────────
  // Matched against the bundle rather than trusted: an id the caller is not
  // entitled to simply is not in this list, and falls into the same one-message
  // 404 as everything else. `no-store` because the redirect TARGET expires —
  // a cached 302 would replay a dead capability.
  const wanted = new URL(_req.url).searchParams.get("download");
  if (wanted) {
    const asset = bundle.assets.find((a) => a.id === wanted);
    if (!asset?.url) {
      return NextResponse.json(
        {
          error: asset
            ? "That file isn't available to download right now."
            : "That request isn't available to you.",
        },
        { status: 404 },
      );
    }
    return NextResponse.redirect(asset.url, {
      status: 302,
      headers: { "Cache-Control": "no-store" },
    });
  }

  return NextResponse.json({
    editRequestId: bundle.editRequestId,
    assets: bundle.assets,
    expiresInSeconds: bundle.expiresInSeconds,
  });
}

export const GET = routeHandler(
  "editor/requests/[id]/assets GET",
  getHandler,
);
