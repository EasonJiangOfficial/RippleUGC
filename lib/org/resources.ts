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
  deleteStorageObject,
  uploadBuffer,
} from "@/lib/storage";
import type { OrgResourceKind } from "@prisma/client";

export const MAX_IMAGE_PDF_BYTES = 100 * 1024 * 1024; // 100MB
export const MAX_VIDEO_BYTES = 500 * 1024 * 1024; // 500MB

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
  name: z.string().trim().min(1).max(120),
  parentId: z.string().cuid().nullable().optional(),
});

export const renameFolderSchema = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  sortOrder: z.number().int().optional(),
});

export const createLinkSchema = z.object({
  title: z.string().trim().min(1).max(200),
  url: z
    .string()
    .url()
    .refine((u) => /^https?:\/\//i.test(u), "URL must be http(s)"),
  folderId: z.string().cuid().nullable().optional(),
});

export const updateResourceSchema = z.object({
  title: z.string().trim().min(1).max(200).optional(),
  url: z
    .string()
    .url()
    .refine((u) => /^https?:\/\//i.test(u), "URL must be http(s)")
    .optional(),
  folderId: z.string().cuid().nullable().optional(),
  sortOrder: z.number().int().optional(),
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

export async function listFolderContents(orgId: string, folderId: string | null) {
  if (folderId) {
    const folder = await prisma.orgResourceFolder.findFirst({
      where: { id: folderId, brandId: orgId },
      select: { id: true, name: true, parentId: true },
    });
    if (!folder) return null;
  }

  const breadcrumbs: { id: string; name: string }[] = [];
  let cursor = folderId;
  while (cursor) {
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
      const downloadUrl =
        r.storagePath != null
          ? await createSignedDownloadUrl(r.storagePath).catch(() => null)
          : null;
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

export async function renameFolder(
  orgId: string,
  folderId: string,
  input: z.infer<typeof renameFolderSchema>,
) {
  const existing = await prisma.orgResourceFolder.findFirst({
    where: { id: folderId, brandId: orgId },
    select: { id: true },
  });
  if (!existing) return { error: "Folder not found" as const };
  const folder = await prisma.orgResourceFolder.update({
    where: { id: folderId },
    data: {
      ...(input.name !== undefined ? { name: input.name } : {}),
      ...(input.sortOrder !== undefined ? { sortOrder: input.sortOrder } : {}),
    },
    select: { id: true, name: true, parentId: true, sortOrder: true, createdAt: true },
  });
  return { folder };
}

export async function deleteFolder(orgId: string, folderId: string) {
  const existing = await prisma.orgResourceFolder.findFirst({
    where: { id: folderId, brandId: orgId },
    select: { id: true },
  });
  if (!existing) return { error: "Folder not found" as const };

  // Collect storage paths under this subtree before cascade delete.
  const allFolders = await prisma.orgResourceFolder.findMany({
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
  const files = await prisma.orgResource.findMany({
    where: {
      brandId: orgId,
      OR: [
        { folderId: { in: [...subtree] } },
        // resources directly in deleted folder already covered
      ],
      storagePath: { not: null },
    },
    select: { storagePath: true },
  });

  await prisma.orgResourceFolder.delete({ where: { id: folderId } });
  await Promise.all(
    files
      .map((f) => f.storagePath)
      .filter((p): p is string => Boolean(p))
      .map((p) => deleteStorageObject(p).catch(() => undefined)),
  );
  return { ok: true as const };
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

export async function createFileResource(args: {
  orgId: string;
  userId: string;
  folderId: string | null;
  title: string;
  filename: string;
  mimeType: string;
  buffer: Buffer;
}) {
  const kind = kindFromMime(args.mimeType);
  if (!kind) return { error: "Unsupported file type" as const };
  if (args.buffer.byteLength > maxBytesForKind(kind)) {
    return { error: "File too large" as const };
  }
  if (!(await assertFolderInOrg(args.orgId, args.folderId))) {
    return { error: "Folder not found" as const };
  }

  const id = createId();
  const safeName = args.filename.replace(/[^\w.\-()+ ]+/g, "_").slice(0, 180);
  const storagePath = `org-resources/${args.orgId}/${id}/${safeName}`;
  await uploadBuffer(storagePath, args.buffer, args.mimeType);

  try {
    const resource = await prisma.orgResource.create({
      data: {
        id,
        brandId: args.orgId,
        folderId: args.folderId,
        kind,
        title: args.title || safeName,
        storagePath,
        mimeType: args.mimeType,
        sizeBytes: BigInt(args.buffer.byteLength),
        filename: safeName,
        createdById: args.userId,
      },
    });
    return { resource: serializeResource(resource) };
  } catch (err) {
    await deleteStorageObject(storagePath).catch(() => undefined);
    throw err;
  }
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

export async function deleteResource(orgId: string, resourceId: string) {
  const existing = await prisma.orgResource.findFirst({
    where: { id: resourceId, brandId: orgId },
    select: { id: true, storagePath: true },
  });
  if (!existing) return { error: "Resource not found" as const };
  await prisma.orgResource.delete({ where: { id: resourceId } });
  if (existing.storagePath) {
    await deleteStorageObject(existing.storagePath).catch(() => undefined);
  }
  return { ok: true as const };
}
