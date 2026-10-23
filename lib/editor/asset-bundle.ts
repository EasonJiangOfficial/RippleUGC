/**
 * lib/editor/asset-bundle.ts — MINT DOWNLOAD LINKS FOR ONE REQUEST'S
 * INGREDIENTS (S3 side).
 *
 * Owner, 2026-08-03: *"on the editor side when they take the job they should be
 * able to download all the assets."*
 *
 * Server-only: it imports `lib/storage` (the AWS SDK), so it must never be
 * pulled into a client bundle. The AUTHORIZATION RULE is not here — it is in
 * `./asset-access.ts`, which is pure and therefore exhaustively testable. This
 * module reads, obeys that decision, and signs.
 *
 * ═══ A LIST OF PRESIGNED LINKS, NOT A ZIP. ═════════════════════════════════
 * "Download all" is served by ONE request that returns N links, and the client
 * triggers N transfers. A server-side zip was considered and rejected:
 *
 *   1. THE CEILING IS 1 GB. `MAX_INGREDIENT_TOTAL_BYTES` allows a full gigabyte
 *      per request. Zipping means streaming all of it THROUGH the function —
 *      every byte in and out of a serverless runtime with a fixed memory and a
 *      wall-clock timeout, for a payload whose whole point is that it is large
 *      video. It is the one shape that turns a 30-second download into a
 *      request that dies at the limit with nothing to show.
 *   2. IT WOULD BE A NEW DEPENDENCY. Nothing in this repo zips anything.
 *   3. LINKS DEGRADE BETTER. One unreadable object leaves the other nine
 *      downloadable; one bad object inside a zip stream fails the whole
 *      archive halfway through, after the user has waited for it.
 *
 * The cost is honest and stated: the editor's browser starts several downloads
 * rather than saving one file. If the owner wants a real archive later, the
 * right shape is an async job that writes the zip to storage and hands back a
 * single link — not a synchronous route.
 *
 * ═══ ONE BAD OBJECT MUST NOT 500 THE LIST ══════════════════════════════════
 * The repo has already been burned by exactly this: `/api/posts` called
 * `getPublicUrl` raw inside a `.map`, and ONE unresolvable thumbnail threw out
 * of the map and 500'd the entire planner (see lib/media/safe-url.ts). Signing
 * is per-asset and per-asset failures degrade to `url: null` with a `reason`,
 * so nine downloadable files stay downloadable when the tenth is missing from
 * the bucket.
 */
import { prisma } from "@/lib/prisma";
import { createSignedDownloadUrl } from "@/lib/storage";
import {
  EDIT_REQUEST_ASSET_URL_TTL_SECONDS,
  decideEditRequestAssetAccess,
  type EditRequestAssetViewerRole,
} from "@/lib/editor/asset-access";
import {
  isOwnedEditRequestAssetPath,
  isOwnedPostEditAssetPath,
} from "@/lib/editor/requests";
/**
 * The two `EditorProfile.status` values that mean "this account is not an
 * editor any more" (`REJECTED` never was one). `active: false` carries the same
 * fact on the older `(approvedAt, active)` pair, and BOTH are checked below —
 * an admin revoke writes one, a soft off-switch writes the other, and only one
 * of them being read is how a revoked editor kept their downloads.
 *
 * ⚠️ SPELLED OUT RATHER THAN IMPORTED FROM `lib/editor/provisioning.ts`, WHICH
 * OWNS `EDITOR_PROFILE_STATUS`. That module pulls in bcryptjs, the platform-org
 * resolver and the e-mail outbox; this one is on the path of every ingredient
 * download and must stay a thin read. Pinned against the real constant by
 * `lib/editor/__tests__/asset-bundle-revoked-holder.test.ts`, so the copy
 * cannot drift silently.
 */
const REVOKED_PROFILE_STATUSES: ReadonlySet<string> = new Set([
  "REVOKED",
  "REJECTED",
]);

/**
 * One downloadable ingredient.
 *
 * ⚠️ `storagePath` IS NOT ON THIS SHAPE, and its absence is deliberate. The
 * editor needs the BYTES, never the key: a key is a durable name inside our
 * bucket, a signed URL is a five-minute capability for one object. Handing out
 * keys is how a client ends up able to name objects, which is the class of
 * defect `isOwnedEditRequestAssetPath` exists to close on the upload side.
 * `request-queue.ts` reduces `deliveredAssetPath` to a boolean for the same
 * reason.
 */
export interface DownloadableAsset {
  id: string;
  /** IMAGE | VIDEO | AUDIO — already a column, already CHECK-constrained. */
  kind: string;
  /** Sanitized original name. Display, and the browser's save-as name. */
  filename: string;
  contentType: string;
  sizeBytes: number;
  /** 0-based finished-output slot for grouped paid batches; null when shared. */
  outputIndex: number | null;
  /** A short-lived presigned GET, or `null` when this one object could not be
   *  signed. NEVER a reason to fail the other assets. */
  url: string | null;
  /** Why `url` is null. `null` when the URL is fine. */
  unavailableReason: "SIGN_FAILED" | "BAD_PATH" | null;
}

export type EditRequestAssetBundle =
  | {
      ok: true;
      editRequestId: string;
      /** Which principal this was served to — logged, never rendered. */
      as: EditRequestAssetViewerRole;
      assets: DownloadableAsset[];
      /** Seconds. Surfaced so the UI can say "links expire in 5 minutes"
       *  instead of silently handing over links that quietly stop working. */
      expiresInSeconds: number;
    }
  | { ok: false; status: 404; reason: string; message: string };

/**
 * Every ingredient on `editRequestId`, with a short-lived download link each.
 *
 * `isStaff` is resolved by the CALLER from the session — this module must not
 * decide who is an admin, and the pure predicate must not either.
 */
export async function getEditRequestAssetBundle(args: {
  editRequestId: string;
  viewerUserId: string;
  isStaff: boolean;
  /** Override for tests. Production always uses the module constant. */
  expiresInSeconds?: number;
}): Promise<EditRequestAssetBundle> {
  const request = await prisma.editRequest.findUnique({
    where: { id: args.editRequestId },
    select: {
      id: true,
      creatorUserId: true,
      editorUserId: true,
      status: true,
      scheduledPostId: true,
      plannedPostIds: true,
      ingredientGroups: true,
      assets: {
        select: {
          id: true,
          kind: true,
          filename: true,
          contentType: true,
          sizeBytes: true,
          storagePath: true,
        },
        orderBy: { createdAt: "asc" },
      },
    },
  });

  // THE decision. Note that the row is read FIRST and the decision is made on
  // what it actually says — never on what the caller claims about it.
  const verdict = decideEditRequestAssetAccess({
    viewerUserId: args.viewerUserId,
    request: request
      ? {
          creatorUserId: request.creatorUserId,
          editorUserId: request.editorUserId,
          status: request.status,
        }
      : null,
    isStaff: args.isStaff,
  });

  // ═══ REVOCATION CUTS THE BUNDLE — editing-intake-08 ═══════════════════════
  //
  // `decideEditRequestAssetAccess` is PURE and knows only creator / staff /
  // claim-holder + request status. It cannot know that the platform has since
  // REVOKED the holder, and it should not: that is a database fact, and this is
  // the module that holds the database.
  //
  // Reproduced on the lane: the holder of a CLAIMED request was set
  // `status: REVOKED, active: false`; `/api/editor/requests` correctly answered
  // `scope.active: false` with empty queues, and this bundle kept answering 200
  // with freshly signed 300-second URLs on every call — a revoked editor
  // re-minting bearer tokens for a creator's raw footage until an admin got
  // round to re-pooling the claim.
  //
  // ⚠️ HERE, NOT IN THE ROUTE, AND NOT AS `requireEditor()`. Three principals
  // read this bundle and two of them are not editors, so the route's session
  // gate is right (its own docblock argues it); and the `?download=<assetId>`
  // arm re-enters THIS function, so a check placed in the route would guard
  // the listing and leave the download open. One place, both doors.
  //
  // ⚠️ ONLY THE CLAIM-HOLDER ARM. The creator owns the footage and staff
  // already reach everything; neither has an EditorProfile to consult.
  //
  // FAILS CLOSED: no profile row at all is a refusal. `editorUserId` can only
  // ever name someone who held an EditorProfile at claim time
  // (`claimEditRequest` reads it), so a missing row means the profile was
  // deleted — which is revocation by another name.
  if (verdict.allowed && verdict.as === "CLAIM_HOLDER") {
    const profile = await prisma.editorProfile.findUnique({
      where: { userId: args.viewerUserId },
      select: { active: true, status: true },
    });
    if (!profile || profile.active !== true || REVOKED_PROFILE_STATUSES.has(profile.status)) {
      return {
        ok: false,
        status: 404,
        reason: "EDITOR_NOT_ACTIVE",
        message: "That request isn't available to you.",
      };
    }
  }

  if (!verdict.allowed) {
    return {
      ok: false,
      status: verdict.status,
      reason: verdict.reason,
      // ONE message for every denial — "not found", "not yours" and "your
      // claim lapsed" must be indistinguishable from outside, or the endpoint
      // becomes an id oracle. The specific `reason` stays server-side.
      message: "That request isn't available to you.",
    };
  }

  const expiresIn = args.expiresInSeconds ?? EDIT_REQUEST_ASSET_URL_TTL_SECONDS;

  // ═══ TWO TABLES HOLD "THE CREATOR'S MATERIAL", AND ONLY ONE WAS READ ══════
  // `EditRequestAsset` is written by the standalone /editing ingredient flow and
  // by lib/editor/batch-edit-assign.ts. `PostEditAsset` is written by the
  // COMPOSER (`POST /api/posts/[id]/edit-assets`) and keyed by the post, and the
  // composer's pool hand-off (app/api/posts/[id]/route.ts) calls
  // `createEditRequest` with `scheduledPostId` set and NO `assets` — so a job
  // raised that way had every clip the creator uploaded sitting safely in
  // `PostEditAsset` while this bundle read an empty `EditRequestAsset` and the
  // editor was told "No material attached".
  //
  // ⚠️ A READ-SIDE UNION, DELIBERATELY, NOT A COPY AT WRITE TIME. Copying rows
  // would give one file two owners: delete a clip from the composer tray and the
  // request keeps a row pointing at a key that no longer exists, and the two
  // counts drift with nothing to reconcile them. The post IS the source of truth
  // for the post's material; this reads it.
  //
  // ⚠️ CONFIRMED UPLOADS ONLY (`uploadedAt` non-null), matching what the
  // creator's own tray and `GET /api/editor/posts/[id]/edit-assets` list. An
  // abandoned presign must never reach an editor as a download that 404s.
  const postAssets = request!.scheduledPostId && !request!.plannedPostIds
    ? await prisma.postEditAsset.findMany({
        where: {
          scheduledPostId: request!.scheduledPostId,
          uploadedAt: { not: null },
        },
        select: {
          id: true,
          kind: true,
          filename: true,
          contentType: true,
          sizeBytes: true,
          storagePath: true,
        },
        orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
      })
    : [];

  // The two namespaces differ (`edit-requests/{creator}/` vs
  // `{creator}/edit-assets/`), so the ownership predicate travels WITH the row
  // rather than being picked once for the whole list.
  const signable = [
    ...(request!.assets ?? []).map((a) => ({
      row: a,
      owned: isOwnedEditRequestAssetPath(a.storagePath, request!.creatorUserId),
    })),
    ...postAssets.map((a) => ({
      row: a,
      owned: isOwnedPostEditAssetPath(a.storagePath, request!.creatorUserId),
    })),
  ];
  const groups = Array.isArray(request!.ingredientGroups) ? request!.ingredientGroups : null;
  const indexByPath = new Map<string, number>();
  groups?.forEach((group, index) => {
    if (Array.isArray(group)) group.forEach((path) => {
      if (typeof path === "string") indexByPath.set(path, index);
    });
  });

  const assets = await Promise.all(
    signable.map(async ({ row: a, owned }): Promise<DownloadableAsset> => {
      const base = {
        id: a.id,
        kind: a.kind,
        filename: a.filename,
        contentType: a.contentType,
        sizeBytes: a.sizeBytes,
        outputIndex: indexByPath.get(a.storagePath) ?? null,
      };

      // ── RE-ASSERT THE KEY NAMESPACE BEFORE SIGNING. ────────────────────
      // `storagePath` was server-derived at upload and the row is reached only
      // through the request's own `assets` relation, so this should always
      // hold. It is checked anyway because the consequence of it NOT holding is
      // that we presign an arbitrary bucket key and hand it to an editor — the
      // single worst outcome available in this file. A guard that can only ever
      // be redundant is the right price for that.
      if (!owned) {
        return { ...base, url: null, unavailableReason: "BAD_PATH" };
      }

      try {
        return {
          ...base,
          // ── SAVE THE FILE, DON'T OPEN IT IN A TAB. ───────────────────────
          // `createSignedDownloadUrl` is INLINE by default because almost
          // every other caller needs the browser to RENDER what it gets. This
          // one is the opposite: an editor pressing Download wants the bytes
          // on disk, and a 200 MB mp4 opening in a tab is the failure mode.
          // The `Content-Disposition` header is the ONLY thing that can force
          // it, because `<a download>` is ignored on a cross-origin href and
          // every one of these URLs is cross-origin S3.
          url: await createSignedDownloadUrl(a.storagePath, expiresIn, a.filename),
          unavailableReason: null,
        };
      } catch {
        // Missing object, unset bucket env, a transient S3 failure — one
        // asset's problem, never the whole bundle's.
        return { ...base, url: null, unavailableReason: "SIGN_FAILED" };
      }
    }),
  );

  return {
    ok: true,
    editRequestId: request!.id,
    as: verdict.as,
    assets,
    expiresInSeconds: expiresIn,
  };
}
