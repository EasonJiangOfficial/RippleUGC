/**
 * Org Resources — folder tree + IMAGE/PDF/VIDEO/LINK items for brand and
 * community leaders. Rows are keyed by brandId = org User.id (same as Course).
 * Storage for files: S3 via lib/storage (`org-resources/{orgId}/{id}/…`).
 */
import { z } from "zod";
import { createId } from "@paralleldrive/cuid2";
import { prisma } from "@/lib/prisma";
import {
  createSignedDownloadUrl,
  createSignedUploadUrl,
  deleteStorageObjects,
  headObject,
} from "@/lib/storage";
import { Prisma } from "@prisma/client";
import type { OrgResourceKind } from "@prisma/client";

export const MAX_IMAGE_PDF_BYTES = 100 * 1024 * 1024; // 100MB
export const MAX_VIDEO_BYTES = 500 * 1024 * 1024; // 500MB

/**
 * Both caps are REAL now. They used to be a lie: the bytes were proxied through
 * a Next route handler (`req.formData()` → `Buffer.from(await
 * file.arrayBuffer())`), and Vercel caps a serverless request body at ~4.5 MB
 * with no `bodySizeLimit` escape hatch for route handlers. So a 12 MB PDF —
 * well inside the advertised 100 MB — was rejected by the platform before the
 * handler ran, and the browser got an opaque non-JSON 413. The 500 MB video
 * constant was pure dead code.
 *
 * Uploads are now presigned direct-to-S3 PUTs (see
 * `createOrgResourceUploadTarget` / `createFileResourceFromUpload`), which is
 * the pattern the sibling lesson upload already used. Nothing large transits
 * the route handler, and the cap is enforced twice: against the size the client
 * declares BEFORE a key is minted, and against the object's real
 * `ContentLength` before any row is written.
 */

/** Postgres `int4` bounds — `sortOrder` columns are plain `Int`. */
export const INT4_MIN = -2147483648;
export const INT4_MAX = 2147483647;

export const MAX_RESOURCE_TITLE_LENGTH = 200;
export const MAX_RESOURCE_URL_LENGTH = 2048;
export const MAX_FOLDER_NAME_LENGTH = 120;

/**
 * Hard ceiling on any ancestor/breadcrumb walk. The folder tree is a tree by
 * construction (see the cycle check in `renameFolder`), but a read path must
 * never be able to hang if the table ever contains a cycle — an unguarded
 * `while (cursor)` breadcrumb walk spun >5000 iterations against a
 * deliberately-cyclic fixture.
 */
export const MAX_FOLDER_DEPTH = 64;

/** Storage prefix every org-resources object lives under. */
export const ORG_RESOURCE_STORAGE_PREFIX = "org-resources";

/**
 * Ids in this module are NOT one format. `OrgResourceFolder.id` is Prisma
 * `@default(cuid())` (cuid v1) while `OrgResource` rows are minted here with
 * `createId()` (cuid2) — so the old `z.string().cuid()` validation rejected
 * real, live cuid2 ids with a 400. Validate shape permissively and let
 * OWNERSHIP be the real gate: every lookup below is scoped by
 * `brandId: orgId`, so an unguessable-but-wrong id is a 404, not a leak.
 */
const idSchema = z.string().trim().min(1).max(64);

const sortOrderSchema = z.number().int().min(INT4_MIN).max(INT4_MAX);

const titleSchema = z.string().trim().min(1).max(MAX_RESOURCE_TITLE_LENGTH);

const httpUrlSchema = z
  .string()
  .trim()
  .max(MAX_RESOURCE_URL_LENGTH)
  .url()
  .refine((u) => /^https?:\/\//i.test(u), "URL must be http(s)");

/** Shared message for a patch that would write nothing. */
const NO_FIELDS = "Provide at least one field to update";

const IMAGE_MIMES = new Set([
  "image/jpeg",
  "image/png",
  "image/gif",
  "image/webp",
]);
const PDF_MIMES = new Set(["application/pdf"]);
const VIDEO_MIMES = new Set([
  "video/mp4",
  "video/quicktime",
  "video/webm",
]);

export type OrgResourceDto = {
  id: string;
  brandId: string;
  folderId: string | null;
  kind: OrgResourceKind;
  title: string;
  url: string | null;
  storagePath: string | null;
  mimeType: string | null;
  sizeBytes: number | null;
  filename: string | null;
  sortOrder: number;
  createdById: string;
  createdAt: Date;
  updatedAt: Date;
};

export function serializeResource(r: {
  id: string;
  brandId: string;
  folderId: string | null;
  kind: OrgResourceKind;
  title: string;
  url: string | null;
  storagePath: string | null;
  mimeType: string | null;
  sizeBytes: bigint | null;
  filename: string | null;
  sortOrder: number;
  createdById: string;
  createdAt: Date;
  updatedAt: Date;
}): OrgResourceDto {
  return {
    ...r,
    sizeBytes: r.sizeBytes != null ? Number(r.sizeBytes) : null,
  };
}

export function kindFromMime(mime: string): OrgResourceKind | null {
  if (IMAGE_MIMES.has(mime)) return "IMAGE";
  if (PDF_MIMES.has(mime)) return "PDF";
  if (VIDEO_MIMES.has(mime)) return "VIDEO";
  return null;
}

export function maxBytesForKind(kind: OrgResourceKind): number {
  return kind === "VIDEO" ? MAX_VIDEO_BYTES : MAX_IMAGE_PDF_BYTES;
}

export const createFolderSchema = z.object({
  name: z.string().trim().min(1).max(MAX_FOLDER_NAME_LENGTH),
  parentId: idSchema.nullable().optional(),
});

/**
 * Folder PATCH — rename, reorder AND move.
 *
 * `parentId` used to be absent here, so zod STRIPPED it and the handler
 * reported 200 for a reorganise that never happened: `PATCH .../folders/f1`
 * with `{parentId:"f2"}` returned OK while `f1.parentId` stayed null.
 */
export const updateFolderSchema = z
  .object({
    name: z.string().trim().min(1).max(MAX_FOLDER_NAME_LENGTH).optional(),
    sortOrder: sortOrderSchema.optional(),
    parentId: idSchema.nullable().optional(),
  })
  .refine((d) => Object.keys(d).length > 0, { message: NO_FIELDS });

/** @deprecated name kept for callers written before move support landed. */
export const renameFolderSchema = updateFolderSchema;

export const createLinkSchema = z.object({
  title: titleSchema,
  url: httpUrlSchema,
  folderId: idSchema.nullable().optional(),
});

export const updateResourceSchema = z
  .object({
    title: titleSchema.optional(),
    url: httpUrlSchema.optional(),
    folderId: idSchema.nullable().optional(),
    sortOrder: sortOrderSchema.optional(),
  })
  .refine((d) => Object.keys(d).length > 0, { message: NO_FIELDS });

/** Presign request — what the browser asks for BEFORE it uploads anything. */
export const uploadUrlSchema = z.object({
  filename: z.string().trim().min(1).max(255),
  contentType: z.string().trim().min(1).max(127),
  sizeBytes: z.number().int().positive().max(MAX_VIDEO_BYTES),
  folderId: idSchema.nullable().optional(),
});

/**
 * Confirm request — what the browser sends AFTER its direct-to-S3 PUT
 * succeeded. `title` carries the same `.trim().min(1).max(200)` bound the JSON
 * link path always had; the old multipart path enforced NEITHER, so a POST with
 * `filename=""` and no title part stored `title: ""` — an invisible, unclickable
 * row in the library and in every member attachment list — and a 500 KB title
 * was accepted and then re-serialized into every course/roadmap read.
 */
export const confirmUploadSchema = z.object({
  storagePath: z.string().trim().min(1).max(1024),
  title: titleSchema,
  folderId: idSchema.nullable().optional(),
});

async function assertFolderInOrg(
  orgId: string,
  folderId: string | null | undefined,
): Promise<boolean> {
  if (!folderId) return true;
  const row = await prisma.orgResourceFolder.findFirst({
    where: { id: folderId, brandId: orgId },
    select: { id: true },
  });
  return Boolean(row);
}

/**
 * Ids of `startId` and every ancestor above it, walking `parentId` upward.
 * Bounded by a visited set AND `MAX_FOLDER_DEPTH` so a cyclic table cannot
 * hang the request. Org-scoped at every hop.
 */
async function collectFolderAncestorIds(
  orgId: string,
  startId: string,
): Promise<Set<string>> {
  const seen = new Set<string>();
  let cursor: string | null = startId;
  let hops = 0;
  while (cursor && !seen.has(cursor) && hops < MAX_FOLDER_DEPTH) {
    seen.add(cursor);
    hops += 1;
    const row: { parentId: string | null } | null =
      await prisma.orgResourceFolder.findFirst({
        where: { id: cursor, brandId: orgId },
        select: { parentId: true },
      });
    if (!row) break;
    cursor = row.parentId;
  }
  return seen;
}

/**
 * Anything that can stand in for the Prisma client — the client itself, or the
 * transaction handle `$transaction(async (tx) => …)` hands out. Used so the
 * destructive paths below can run their reads on the SAME connection (and
 * therefore under the same locks) as their writes.
 */
type PrismaLike = Pick<
  typeof prisma,
  "orgResource" | "orgResourceFolder" | "lessonOrgResource" | "roadmapStepOrgResource"
>;

/** `folderId` plus every folder nested beneath it, org-scoped and cycle-safe. */
async function collectFolderSubtreeIds(
  orgId: string,
  folderId: string,
  db: PrismaLike = prisma,
): Promise<string[]> {
  const allFolders = await db.orgResourceFolder.findMany({
    where: { brandId: orgId },
    select: { id: true, parentId: true },
  });
  const subtree = new Set<string>([folderId]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const f of allFolders) {
      if (f.parentId && subtree.has(f.parentId) && !subtree.has(f.id)) {
        subtree.add(f.id);
        grew = true;
      }
    }
  }
  return [...subtree];
}

/** Counts of live lesson / roadmap-step attachments across `resourceIds`. */
export type OrgResourceAttachmentCounts = {
  lessons: number;
  steps: number;
  total: number;
};

/**
 * How many live lesson / roadmap-step attachments point at these resources.
 *
 * Both join tables cascade on `resourceId`, so deleting a resource SILENTLY
 * strips it from every course lesson and roadmap step that referenced it — and
 * the S3 bytes go too, so it is unrecoverable. Callers count FIRST and refuse
 * without explicit confirmation.
 */
export async function countOrgResourceAttachments(
  resourceIds: string[],
  db: PrismaLike = prisma,
): Promise<OrgResourceAttachmentCounts> {
  if (resourceIds.length === 0) return { lessons: 0, steps: 0, total: 0 };
  // Sequential, not Promise.all: `db` may be an interactive-transaction handle,
  // and firing concurrent queries down one transaction connection is the
  // documented way to get "Transaction already closed" under load.
  const lessons = await db.lessonOrgResource.count({
    where: { resourceId: { in: resourceIds } },
  });
  const steps = await db.roadmapStepOrgResource.count({
    where: { resourceId: { in: resourceIds } },
  });
  return { lessons, steps, total: lessons + steps };
}

/**
 * Batch-delete storage keys, logging (never swallowing) whatever S3 refused.
 * Called AFTER the DB rows are gone, so a failure here is unrecoverable orphan
 * storage — it must at least be discoverable in the logs.
 */
async function removeStorageObjects(
  paths: string[],
  context: string,
): Promise<void> {
  if (paths.length === 0) return;
  try {
    const { errors } = await deleteStorageObjects(paths);
    if (errors.length > 0) {
      console.error(
        `[org/resources] ${context}: ${errors.length}/${paths.length} storage ` +
          `object(s) failed to delete and are now ORPHANED:`,
        errors.slice(0, 20),
      );
    }
  } catch (err) {
    console.error(
      `[org/resources] ${context}: batch storage delete threw; up to ` +
        `${paths.length} object(s) may be ORPHANED:`,
      err,
    );
  }
}

export async function listFolderContents(orgId: string, folderId: string | null) {
  if (folderId) {
    const folder = await prisma.orgResourceFolder.findFirst({
      where: { id: folderId, brandId: orgId },
      select: { id: true, name: true, parentId: true },
    });
    if (!folder) return null;
  }

  // Bounded by a visited set AND a depth cap: the unguarded `while (cursor)`
  // this replaces spun >5000 iterations against a cyclic fixture, hanging a
  // plain GET.
  const breadcrumbs: { id: string; name: string }[] = [];
  const visited = new Set<string>();
  let cursor = folderId;
  while (cursor && !visited.has(cursor) && visited.size < MAX_FOLDER_DEPTH) {
    visited.add(cursor);
    const f = await prisma.orgResourceFolder.findFirst({
      where: { id: cursor, brandId: orgId },
      select: { id: true, name: true, parentId: true },
    });
    if (!f) break;
    breadcrumbs.unshift({ id: f.id, name: f.name });
    cursor = f.parentId;
  }

  const [folders, resources] = await Promise.all([
    prisma.orgResourceFolder.findMany({
      where: { brandId: orgId, parentId: folderId },
      orderBy: [{ sortOrder: "asc" }, { name: "asc" }],
      select: {
        id: true,
        name: true,
        parentId: true,
        sortOrder: true,
        createdAt: true,
        _count: { select: { children: true, resources: true } },
      },
    }),
    prisma.orgResource.findMany({
      where: { brandId: orgId, folderId },
      orderBy: [{ sortOrder: "asc" }, { createdAt: "desc" }],
      select: {
        id: true,
        kind: true,
        title: true,
        url: true,
        storagePath: true,
        mimeType: true,
        sizeBytes: true,
        filename: true,
        folderId: true,
        sortOrder: true,
        createdAt: true,
      },
    }),
  ]);

  const resourcesOut = await Promise.all(
    resources.map(async (r) => {
      // TWO signatures over the same key, deliberately — a presign is a local
      // HMAC, not a request, so this costs nothing and needs no round trip.
      //
      //  · `downloadUrl` stays INLINE. It is the row's TITLE link: a leader
      //    clicking a PDF or an .mp4 expects to look at it in a tab.
      //  · `attachmentUrl` is signed with `Content-Disposition: attachment`,
      //    for the explicit Download button. It has to be the URL that says
      //    so, because `<a download>` is ignored cross-origin and every one
      //    of these is a cross-origin S3 URL — which is why that button used
      //    to open a tab instead of saving anything.
      const [downloadUrl, attachmentUrl] =
        r.storagePath != null
          ? await Promise.all([
              createSignedDownloadUrl(r.storagePath).catch(() => null),
              createSignedDownloadUrl(
                r.storagePath,
                undefined,
                r.filename ?? r.title,
              ).catch(() => null),
            ])
          : [null, null];
      return {
        id: r.id,
        kind: r.kind,
        title: r.title,
        url: r.url,
        mimeType: r.mimeType,
        sizeBytes: r.sizeBytes != null ? Number(r.sizeBytes) : null,
        filename: r.filename,
        folderId: r.folderId,
        sortOrder: r.sortOrder,
        createdAt: r.createdAt,
        downloadUrl,
        attachmentUrl,
      };
    }),
  );

  return {
    folderId,
    breadcrumbs,
    folders: folders.map((f) => ({
      id: f.id,
      name: f.name,
      parentId: f.parentId,
      sortOrder: f.sortOrder,
      createdAt: f.createdAt,
      childFolderCount: f._count.children,
      resourceCount: f._count.resources,
    })),
    resources: resourcesOut,
  };
}

export async function createFolder(
  orgId: string,
  input: z.infer<typeof createFolderSchema>,
) {
  if (!(await assertFolderInOrg(orgId, input.parentId ?? null))) {
    return { error: "Folder not found" as const };
  }
  const folder = await prisma.orgResourceFolder.create({
    data: {
      brandId: orgId,
      name: input.name,
      parentId: input.parentId ?? null,
    },
    select: { id: true, name: true, parentId: true, sortOrder: true, createdAt: true },
  });
  return { folder };
}

/**
 * Rename / reorder / MOVE a folder.
 *
 * The move leg authorizes the new parent with the same org scope as everything
 * else (so a folder can never be nested under another org's folder) and rejects
 * cycles — into itself, or into any folder that already sits beneath it. Without
 * the cycle check a move could detach a whole subtree from the root and strand
 * it, and would put a real cycle in the table for every reader to trip over.
 */
export async function renameFolder(
  orgId: string,
  folderId: string,
  input: z.infer<typeof updateFolderSchema>,
) {
  const existing = await prisma.orgResourceFolder.findFirst({
    where: { id: folderId, brandId: orgId },
    select: { id: true },
  });
  if (!existing) return { error: "Folder not found" as const };

  if (input.parentId !== undefined && input.parentId !== null) {
    if (input.parentId === folderId) {
      return { error: "A folder can't be moved into itself" as const };
    }
    if (!(await assertFolderInOrg(orgId, input.parentId))) {
      return { error: "Folder not found" as const };
    }
    const ancestors = await collectFolderAncestorIds(orgId, input.parentId);
    if (ancestors.has(folderId)) {
      return {
        error: "A folder can't be moved into one of its own subfolders" as const,
      };
    }
  }

  const folder = await prisma.orgResourceFolder.update({
    where: { id: folderId },
    data: {
      ...(input.name !== undefined ? { name: input.name } : {}),
      ...(input.sortOrder !== undefined ? { sortOrder: input.sortOrder } : {}),
      ...(input.parentId !== undefined ? { parentId: input.parentId } : {}),
    },
    select: { id: true, name: true, parentId: true, sortOrder: true, createdAt: true },
  });
  return { folder };
}

/**
 * Delete a folder, everything nested beneath it, and those resources' bytes.
 *
 * Cascade reality (from the migration SQL, reproduced against a real DB):
 * deleting a top-level folder removes every nested folder, every resource
 * beneath it, and every `LessonOrgResource` / `RoadmapStepOrgResource` row
 * pointing at those resources. So this can silently strip attachments off live
 * course lessons and roadmap steps — hence the `confirmDetach` gate.
 *
 * Two ordering bugs are fixed here:
 *
 *  1. It used to snapshot the subtree's storage paths BEFORE the cascade and
 *     delete those objects AFTER. A resource moved OUT of the subtree in between
 *     (via `updateResource`'s `folderId`) then kept its row but lost its bytes —
 *     a live `OrgResource` whose object is gone. Signing is offline so it still
 *     produced a URL, and the member's click 404'd at S3. That is strictly worse
 *     than the orphan-object risk that was knowingly accepted, so now the read
 *     and both deletes share ONE transaction and the keys removed are derived
 *     from the rows this call ACTUALLY deleted (`deleteMany` by those exact
 *     ids). A surviving row can no longer lose its bytes; the residual is the
 *     benign direction (an object with no row), which is logged.
 *
 *  2. The S3 fan-out was `Promise.all` over N individual deletes, each building
 *     its own `S3Client`, with every failure swallowed — 800 files meant 800
 *     concurrent requests and any failure became permanent, unreported orphan
 *     storage. Now it is one batched `DeleteObjects` per 1000 keys, and
 *     failures are logged.
 *
 *  3. (2026-07-30, cross-model review B2) The blast-radius GATE was still
 *     evaluated against a different state than the delete acted on. The subtree
 *     ids and the attachment count were snapshotted before the transaction,
 *     but `DELETE` on the root folder cascades through the folder's CURRENT
 *     subtree. Folder F is empty; sibling D holds attached resource R; the
 *     snapshot sees zero attachments; D is concurrently moved under F; the
 *     cascade then takes D, R and R's lesson join with no 409, reports
 *     `deletedResourceCount: 0`, and orphans R's S3 object — its path was never
 *     in the snapshot, so not even the orphan log knows about it.
 *
 *     Everything the gate reads now happens INSIDE the transaction, behind a
 *     `SELECT … FOR UPDATE` on this org's folder rows (same idiom as
 *     `app/api/posts/_group-lock.ts`). A concurrent `renameFolder` move is an
 *     `UPDATE` on one of those rows, so it either commits before the lock — and
 *     the re-read sees D under F — or blocks until this transaction commits, by
 *     which point F is gone and the move fails its own FK. The doomed resources
 *     are locked too, which additionally makes a concurrent attach block rather
 *     than slip past the count (the same mechanism described in
 *     `deleteResource`). There is no interleaving left in which the count and
 *     the cascade disagree.
 */
export async function deleteFolder(
  orgId: string,
  folderId: string,
  opts: { confirmDetach?: boolean } = {},
) {
  const existing = await prisma.orgResourceFolder.findFirst({
    where: { id: folderId, brandId: orgId },
    select: { id: true },
  });
  if (!existing) return { error: "Folder not found" as const };

  /** Thrown to roll the transaction back when the gate refuses; never escapes. */
  class BlockedByAttachments extends Error {
    constructor(readonly counts: OrgResourceAttachmentCounts) {
      super("blocked");
    }
  }

  let outcome: {
    rows: { id: string; storagePath: string | null }[];
    attachments: OrgResourceAttachmentCounts;
  };
  try {
    outcome = await prisma.$transaction(async (tx) => {
      // Serialize against every concurrent folder move in this org. Taken
      // FIRST, so the subtree walk below reads a tree that cannot shift under
      // the cascade.
      await tx.$queryRaw`
        SELECT "id" FROM "OrgResourceFolder" WHERE "brandId" = ${orgId} FOR UPDATE
      `;
      const subtreeIds = await collectFolderSubtreeIds(orgId, folderId, tx);

      const rows = await tx.orgResource.findMany({
        where: { brandId: orgId, folderId: { in: subtreeIds } },
        select: { id: true, storagePath: true },
      });
      const ids = rows.map((r) => r.id);
      if (ids.length > 0) {
        // Blocks a concurrent attach: inserting a LessonOrgResource /
        // RoadmapStepOrgResource row takes FOR KEY SHARE on the OrgResource it
        // references, which conflicts with FOR UPDATE.
        await tx.$queryRaw`
          SELECT "id" FROM "OrgResource" WHERE "id" IN (${Prisma.join(ids)}) FOR UPDATE
        `;
      }

      const attachments = await countOrgResourceAttachments(ids, tx);
      if (attachments.total > 0 && !opts.confirmDetach) {
        throw new BlockedByAttachments(attachments);
      }

      if (ids.length > 0) {
        await tx.orgResource.deleteMany({ where: { id: { in: ids } } });
      }
      await tx.orgResourceFolder.delete({ where: { id: folderId } });
      return { rows, attachments };
    });
  } catch (err) {
    if (err instanceof BlockedByAttachments) return { blocked: err.counts };
    throw err;
  }

  const paths = outcome.rows
    .map((r) => r.storagePath)
    .filter((p): p is string => Boolean(p));
  await removeStorageObjects(paths, `deleteFolder ${folderId}`);

  return {
    ok: true as const,
    deletedResourceCount: outcome.rows.length,
    attachments: outcome.attachments,
  };
}

export async function createLinkResource(
  orgId: string,
  userId: string,
  input: z.infer<typeof createLinkSchema>,
) {
  if (!(await assertFolderInOrg(orgId, input.folderId ?? null))) {
    return { error: "Folder not found" as const };
  }
  const resource = await prisma.orgResource.create({
    data: {
      brandId: orgId,
      folderId: input.folderId ?? null,
      kind: "LINK",
      title: input.title,
      url: input.url,
      createdById: userId,
    },
  });
  return { resource: serializeResource(resource) };
}

/** Collapse anything that could escape a path segment. */
export function sanitizeResourceFilename(filename: string): string {
  const base = filename.split(/[/\\]/).pop() ?? "";
  const safe = base.replace(/[^\w.\-()+ ]+/g, "_").slice(0, 180);
  return safe.length > 0 ? safe : "file";
}

/**
 * True only for keys this server would itself mint for THIS org.
 *
 * The browser has to tell us which key it wrote, so that one value is
 * client-supplied — this is what stops it being useful. Anything outside
 * `org-resources/{orgId}/` (another org's prefix, an unrelated bucket prefix, a
 * `..` traversal) is refused before we so much as HEAD it.
 */
export function isOrgResourceStoragePath(orgId: string, path: string): boolean {
  const prefix = `${ORG_RESOURCE_STORAGE_PREFIX}/${orgId}/`;
  if (!path.startsWith(prefix)) return false;
  if (path.includes("..")) return false;
  if (path.startsWith("/")) return false;
  const rest = path.slice(prefix.length);
  // exactly `{cuid}/{filename}` — no deeper nesting, no empty segments
  const segments = rest.split("/");
  if (segments.length !== 2) return false;
  return segments.every((s) => s.length > 0);
}

/**
 * Step 1 of an upload: validate, then mint a presigned PUT for a
 * SERVER-DERIVED key. No DB row is created here, so an abandoned upload leaves
 * nothing dangling — at worst an unreferenced S3 object, the same benign
 * orphan class the sibling lesson upload accepts.
 */
export async function createOrgResourceUploadTarget(args: {
  orgId: string;
  folderId: string | null;
  filename: string;
  contentType: string;
  sizeBytes: number;
}) {
  const kind = kindFromMime(args.contentType);
  if (!kind) return { error: "Unsupported file type" as const };
  if (args.sizeBytes > maxBytesForKind(kind)) {
    return { error: "File too large" as const };
  }
  if (!(await assertFolderInOrg(args.orgId, args.folderId))) {
    return { error: "Folder not found" as const };
  }

  // The key is ours, never the client's: org from the session, a fresh cuid per
  // upload so re-uploads can't collide or overwrite, filename sanitized.
  const safeName = sanitizeResourceFilename(args.filename);
  const storagePath = `${ORG_RESOURCE_STORAGE_PREFIX}/${args.orgId}/${createId()}/${safeName}`;
  // The declared size is BOUND INTO THE SIGNATURE, not merely validated above
  // (review B5). Otherwise the cap constrained only honest clients: declare
  // `sizeBytes: 1`, PUT 2 GB, never confirm, and the bucket quietly holds an
  // unreferenced object nobody is tracking and everybody is paying for.
  const uploadUrl = await createSignedUploadUrl(
    storagePath,
    args.contentType,
    args.sizeBytes,
  );
  return { uploadUrl, storagePath, kind };
}

/**
 * Step 2 of an upload: record the row for a key the browser has finished
 * PUTting.
 *
 * Everything authoritative is re-derived server-side. The key must be one we
 * would have minted for this org; the bytes must actually EXIST (a failed or
 * abandoned upload therefore cannot create a row pointing at absent bytes);
 * and the MIME allowlist and size cap are re-checked against the object's real
 * `ContentType` / `ContentLength`, not against anything the client claims. A
 * stored object that fails those checks is deleted rather than left behind.
 */
export async function createFileResourceFromUpload(args: {
  orgId: string;
  userId: string;
  folderId: string | null;
  title: string;
  storagePath: string;
}) {
  if (!isOrgResourceStoragePath(args.orgId, args.storagePath)) {
    return { error: "Invalid upload path" as const };
  }
  if (!(await assertFolderInOrg(args.orgId, args.folderId))) {
    return { error: "Folder not found" as const };
  }

  const head = await headObject(args.storagePath);
  if (!head || (head.contentLength ?? 0) <= 0) {
    return { error: "Upload not found" as const };
  }

  const mimeType = head.contentType ?? "application/octet-stream";
  const kind = kindFromMime(mimeType);
  if (!kind) {
    await removeStorageObjects(
      [args.storagePath],
      "rejected upload (mime not allowlisted)",
    );
    return { error: "Unsupported file type" as const };
  }
  const sizeBytes = head.contentLength ?? 0;
  if (sizeBytes > maxBytesForKind(kind)) {
    await removeStorageObjects([args.storagePath], "rejected upload (too large)");
    return { error: "File too large" as const };
  }

  const filename = sanitizeResourceFilename(
    args.storagePath.split("/").pop() ?? "file",
  );

  try {
    const resource = await prisma.orgResource.create({
      data: {
        brandId: args.orgId,
        folderId: args.folderId,
        kind,
        title: args.title,
        storagePath: args.storagePath,
        mimeType,
        sizeBytes: BigInt(sizeBytes),
        filename,
        createdById: args.userId,
      },
    });
    return { resource: serializeResource(resource) };
  } catch (err) {
    // REPLAY, not failure (2026-07-30, cross-model review B4). Confirmation
    // consumes no server-side claim, so a retry — a lost response, a
    // double-clicked Save, an offline-then-online client — arrives with the
    // exact same storagePath. `OrgResource.storagePath` was not unique, so the
    // retry minted a SECOND row over the SAME S3 object; deleting either row
    // (both look "unattached") destroyed the bytes and left every download from
    // the other one 404ing. `storagePath` is now unique
    // (20260730120000_org_resource_storage_path_unique), which makes the second
    // insert fail instead of succeeding — and this branch turns that failure
    // into the idempotent answer the caller expected all along: the row that
    // already exists for these bytes.
    //
    // Critically it must NOT fall through to the delete below. The object is
    // still referenced by the surviving row; removing it here would destroy
    // live bytes on a retry — the exact damage the unique index exists to stop.
    if (isStoragePathUniqueViolation(err)) {
      const winner = await prisma.orgResource.findFirst({
        where: { brandId: args.orgId, storagePath: args.storagePath },
      });
      if (winner) return { resource: serializeResource(winner) };
      // A unique violation with no visible winner is a state we cannot explain
      // (a row in another tenant's name over our own prefix?). Surface it —
      // never guess, and never destroy bytes on a guess.
      throw err;
    }
    // No row, so the bytes are unreachable — don't leave them paid for.
    await removeStorageObjects([args.storagePath], "row insert failed");
    throw err;
  }
}

/** Prisma's P2002 for the `OrgResource.storagePath` unique index. */
function isStoragePathUniqueViolation(err: unknown): boolean {
  if (typeof err !== "object" || err === null) return false;
  const e = err as { code?: unknown; meta?: { target?: unknown } };
  if (e.code !== "P2002") return false;
  const target = e.meta?.target;
  // `target` is string[] on Postgres, but has been a bare string on other
  // connectors — accept either, and accept an absent target rather than
  // mis-classifying a genuine replay as an unexplained failure.
  if (Array.isArray(target)) return target.includes("storagePath");
  if (typeof target === "string") return target.includes("storagePath");
  return true;
}

export async function updateResource(
  orgId: string,
  resourceId: string,
  input: z.infer<typeof updateResourceSchema>,
) {
  const existing = await prisma.orgResource.findFirst({
    where: { id: resourceId, brandId: orgId },
    select: { id: true, kind: true },
  });
  if (!existing) return { error: "Resource not found" as const };
  if (input.folderId !== undefined) {
    if (!(await assertFolderInOrg(orgId, input.folderId))) {
      return { error: "Folder not found" as const };
    }
  }
  if (input.url !== undefined && existing.kind !== "LINK") {
    return { error: "Only link resources have a URL" as const };
  }
  const resource = await prisma.orgResource.update({
    where: { id: resourceId },
    data: {
      ...(input.title !== undefined ? { title: input.title } : {}),
      ...(input.url !== undefined ? { url: input.url } : {}),
      ...(input.folderId !== undefined ? { folderId: input.folderId } : {}),
      ...(input.sortOrder !== undefined ? { sortOrder: input.sortOrder } : {}),
    },
  });
  return { resource: serializeResource(resource) };
}

/**
 * Delete one resource and its bytes.
 *
 * `LessonOrgResource` / `RoadmapStepOrgResource` both cascade on `resourceId`,
 * so this used to silently strip the item from every lesson and roadmap step
 * that referenced it while returning a bare `{ ok: true }`. Now the attachments
 * are counted first and the delete is REFUSED unless the caller explicitly
 * confirms, so the leader is told the real blast radius before anything is
 * destroyed.
 *
 * COUNTING FIRST IS NOT ENOUGH ON ITS OWN (2026-07-30, cross-model review B3).
 * The count and the delete were two independent statements: R is unattached, so
 * the count returns zero; another request attaches R to a lesson; the delete
 * then cascades the brand-new join and destroys the bytes with `confirm=1`
 * never asked for. Both now run inside ONE transaction with a
 * `SELECT … FOR UPDATE` on the resource row taken first. Inserting a
 * `LessonOrgResource` / `RoadmapStepOrgResource` row takes `FOR KEY SHARE` on
 * the `OrgResource` it references, and `FOR KEY SHARE` conflicts with
 * `FOR UPDATE` — so the racing attach either commits before the lock (and the
 * count under the lock SEES it, and refuses) or blocks until this transaction
 * commits (and then fails its own foreign key against a row that is gone). The
 * gate can no longer be stepped over.
 *
 * The S3 delete stays OUTSIDE and AFTER the transaction: it is irreversible, so
 * it must never run for a transaction that might still roll back.
 */
export async function deleteResource(
  orgId: string,
  resourceId: string,
  opts: { confirmDetach?: boolean } = {},
) {
  const existing = await prisma.orgResource.findFirst({
    where: { id: resourceId, brandId: orgId },
    select: { id: true, storagePath: true },
  });
  if (!existing) return { error: "Resource not found" as const };

  /** Thrown to roll the transaction back when the gate refuses; never escapes. */
  class BlockedByAttachments extends Error {
    constructor(readonly counts: OrgResourceAttachmentCounts) {
      super("blocked");
    }
  }

  let attachments: OrgResourceAttachmentCounts;
  try {
    attachments = await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`
        SELECT "id" FROM "OrgResource"
        WHERE "id" = ${resourceId} AND "brandId" = ${orgId} FOR UPDATE
      `;
      const counts = await countOrgResourceAttachments([resourceId], tx);
      if (counts.total > 0 && !opts.confirmDetach) {
        throw new BlockedByAttachments(counts);
      }
      await tx.orgResource.delete({ where: { id: resourceId } });
      return counts;
    });
  } catch (err) {
    if (err instanceof BlockedByAttachments) return { blocked: err.counts };
    throw err;
  }

  if (existing.storagePath) {
    await removeStorageObjects(
      [existing.storagePath],
      `deleteResource ${resourceId}`,
    );
  }
  return { ok: true as const, attachments };
}


/** Cap on how many library items one lesson/step may attach. */
export const MAX_ATTACHED_ORG_RESOURCES = 50;

export const orgResourceIdsSchema = z
  .array(z.string().min(1))
  .max(MAX_ATTACHED_ORG_RESOURCES);

export type AttachedOrgResource = {
  id: string;
  kind: OrgResourceKind;
  title: string;
  url: string | null;
  downloadUrl: string | null;
  mimeType: string | null;
  filename: string | null;
  sortOrder: number;
};

const ATTACHED_RESOURCE_SELECT = {
  id: true,
  kind: true,
  title: true,
  url: true,
  storagePath: true,
  mimeType: true,
  filename: true,
} as const;

/** Prisma include fragment for lesson/step → orgResources joins. */
export const orgResourceLinksInclude = {
  orderBy: { sortOrder: "asc" as const },
  select: {
    sortOrder: true,
    resource: { select: ATTACHED_RESOURCE_SELECT },
  },
};

/**
 * Subset of `resourceIds` owned by this org, de-duplicated, preserving caller
 * order. Callers compare length to the requested set and 404 on mismatch
 * (cross-tenant id ≡ missing id — no existence oracle).
 */
export async function findOwnedOrgResourceIds(
  orgId: string,
  resourceIds: string[],
): Promise<string[]> {
  const requested = [...new Set(resourceIds)];
  if (requested.length === 0) return [];
  const rows = await prisma.orgResource.findMany({
    where: { brandId: orgId, id: { in: requested } },
    select: { id: true },
  });
  const owned = new Set(rows.map((r) => r.id));
  return requested.filter((id) => owned.has(id));
}

/** Flat catalog for leader pickers (Course / Roadmap builders). */
export async function listAllOrgResources(orgId: string) {
  return prisma.orgResource.findMany({
    where: { brandId: orgId },
    orderBy: [{ title: "asc" }, { createdAt: "asc" }],
    select: {
      id: true,
      kind: true,
      title: true,
      url: true,
      mimeType: true,
      filename: true,
      folderId: true,
    },
  });
}

type ResourceLinkRow = {
  sortOrder: number;
  resource: {
    id: string;
    kind: OrgResourceKind;
    title: string;
    url: string | null;
    storagePath: string | null;
    mimeType: string | null;
    filename: string | null;
  };
};

/** Project join rows for API/UI. When `sign` is true, file kinds get a
 *  short-lived download URL (member views); leaders usually skip signing. */
export async function projectAttachedOrgResources(
  links: ResourceLinkRow[] | null | undefined,
  opts: { sign?: boolean } = {},
): Promise<AttachedOrgResource[]> {
  const sign = opts.sign ?? false;
  return Promise.all(
    (links ?? []).map(async (link) => {
      const r = link.resource;
      let downloadUrl: string | null = null;
      if (sign && r.storagePath) {
        downloadUrl = await createSignedDownloadUrl(r.storagePath).catch(() => null);
      }
      return {
        id: r.id,
        kind: r.kind,
        title: r.title,
        url: r.url,
        downloadUrl,
        mimeType: r.mimeType,
        filename: r.filename,
        sortOrder: link.sortOrder,
      };
    }),
  );
}

/**
 * Full-replace lesson ↔ org-resource joins (caller already IDOR-checked ids).
 *
 * "Everything that is not in the requested set" is a predicate the DATABASE
 * evaluates inside the transaction, not a diff against a snapshot read outside
 * it (2026-07-30, cross-model review B7 — the same defect was fixed inline in
 * `app/api/community/courses/lessons/[id]/route.ts`). A join inserted between a
 * pre-read and the commit belongs to neither the "existing" nor the "requested"
 * set, so the old shape left it in place and a "full replace" silently kept an
 * attachment the leader never selected. `notIn` also saves a round trip.
 */
export async function replaceLessonOrgResources(
  lessonId: string,
  resourceIds: string[],
) {
  await prisma.$transaction([
    prisma.lessonOrgResource.deleteMany({
      where: {
        lessonId,
        // Empty request ⇒ detach everything. Spelled out rather than relying on
        // how `notIn: []` happens to compile.
        ...(resourceIds.length > 0 ? { resourceId: { notIn: resourceIds } } : {}),
      },
    }),
    ...resourceIds.map((resourceId, i) =>
      prisma.lessonOrgResource.upsert({
        where: { lessonId_resourceId: { lessonId, resourceId } },
        update: { sortOrder: i },
        create: { lessonId, resourceId, sortOrder: i },
      }),
    ),
  ]);
}

/** Full-replace roadmap-step ↔ org-resource joins. See the note above on why
 *  the removal is a `notIn` predicate rather than a snapshot diff. */
export async function replaceStepOrgResources(
  stepId: string,
  resourceIds: string[],
) {
  await prisma.$transaction([
    prisma.roadmapStepOrgResource.deleteMany({
      where: {
        stepId,
        ...(resourceIds.length > 0 ? { resourceId: { notIn: resourceIds } } : {}),
      },
    }),
    ...resourceIds.map((resourceId, i) =>
      prisma.roadmapStepOrgResource.upsert({
        where: { stepId_resourceId: { stepId, resourceId } },
        update: { sortOrder: i },
        create: { stepId, resourceId, sortOrder: i },
      }),
    ),
  ]);
}
