import { HeadObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { prisma } from "@/lib/prisma";
import { buildS3ClientConfig } from "@/lib/storage";

export type StorageProbeResult = {
  status: "ok" | "unknown" | "error";
  reason: "readable" | "no-sample" | "database-unavailable" | "configuration" | "access-denied" | "missing-object" | "sample-changed" | "metadata-mismatch" | "timeout" | "provider-error";
};

/** HEAD only; never uploads, reads media bytes, returns keys, or logs credentials. */
export async function probeStorageRead(): Promise<StorageProbeResult> {
  let config: ReturnType<typeof buildS3ClientConfig>;
  const bucket = process.env.S3_BUCKET_NAME?.trim();
  try {
    if (!bucket) return { status: "error", reason: "configuration" };
    config = buildS3ClientConfig();
  } catch { return { status: "error", reason: "configuration" }; }

  let sample: { id: string; storagePath: string; sizeBytes: bigint } | null;
  try {
    sample = await prisma.$transaction(tx => tx.video.findFirst({
      // Upload routes pre-create Video rows before S3 accepts bytes. An
      // abandoned upload can leave a permanent row with no object. Sample a
      // video that reached a consumer instead of treating that row as bucket
      // failure; a missing attached object remains an error below.
      where: {
        clipsDeletedAt: null,
        sizeBytes: { gt: 0 },
        createdAt: { lt: new Date(Date.now() - 10 * 60_000) },
        OR: [
          { scheduledPosts: { some: {} } },
          { deliveredForPosts: { some: {} } },
          { unifiedVideos: { some: {} } },
        ],
      },
      orderBy: { createdAt: "desc" },
      select: { id: true, storagePath: true, sizeBytes: true },
    }), { maxWait: 1_000, timeout: 5_000 });
  } catch { return { status: "unknown", reason: "database-unavailable" }; }
  if (!sample) return { status: "unknown", reason: "no-sample" };

  const client = new S3Client({ ...config, maxAttempts: 1 });
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5_000);
  try {
    const head = await client.send(new HeadObjectCommand({ Bucket: bucket, Key: sample.storagePath }), { abortSignal: controller.signal });
    if (!Number.isSafeInteger(head.ContentLength) || BigInt(head.ContentLength!) !== sample.sizeBytes) {
      return { status: "error", reason: "metadata-mismatch" };
    }
    return { status: "ok", reason: "readable" };
  } catch (error) {
    if (controller.signal.aborted) return { status: "error", reason: "timeout" };
    const status = (error as { $metadata?: { httpStatusCode?: number } })?.$metadata?.httpStatusCode;
    if (status === 401 || status === 403) return { status: "error", reason: "access-denied" };
    if (status === 404) {
      try {
        const fresh = await prisma.$transaction(tx => tx.video.findUnique({
          where: { id: sample.id },
          select: {
            storagePath: true, clipsDeletedAt: true,
            scheduledPosts: { select: { id: true }, take: 1 },
            deliveredForPosts: { select: { id: true }, take: 1 },
            unifiedVideos: { select: { id: true }, take: 1 },
          },
        }), { maxWait: 1_000, timeout: 5_000 });
        if (!fresh || fresh.clipsDeletedAt || fresh.storagePath !== sample.storagePath ||
          (!fresh.scheduledPosts.length && !fresh.deliveredForPosts.length && !fresh.unifiedVideos.length)) {
          return { status: "unknown", reason: "sample-changed" };
        }
        return { status: "error", reason: "missing-object" };
      } catch { return { status: "unknown", reason: "database-unavailable" }; }
    }
    return { status: "error", reason: "provider-error" };
  } finally {
    clearTimeout(timer);
    client.destroy();
  }
}
