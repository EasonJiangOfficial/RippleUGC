/**
 * Bulk hash generation for PlatformPosts.
 *
 * Downloads thumbnails from platform-provided URLs and computes dHash
 * fingerprints. Skips posts that already have a hash (idempotent).
 */
import axios from "axios";
import { prisma } from "@/lib/prisma";
import { computeDHash } from "./utils";

/** Max concurrent thumbnail downloads. */
const CONCURRENCY = 10;

/** Video media types we want to hash (skip IMAGE / CAROUSEL). */
const VIDEO_TYPES = ["VIDEO", "REELS", "REEL"];

interface HashResult {
  hashed: number;
  failed: number;
  skipped: number;
}

/**
 * Generate dHash fingerprints for all un-hashed video PlatformPosts
 * belonging to a user's connected accounts.
 *
 * @param userId   - Owner of the connected accounts.
 * @param force    - If true, re-hash posts that already have a hash.
 */
export async function generateHashes(
  userId: string,
  { force = false }: { force?: boolean } = {}
): Promise<HashResult> {
  // Find all PlatformPosts belonging to this user's accounts that are
  // videos and don't yet have a hash (unless force).
  const posts = await prisma.platformPost.findMany({
    where: {
      connectedAccount: { userId },
      mediaType: { in: VIDEO_TYPES },
      ...(force ? {} : { hash: { is: null } }),
    },
    select: {
      id: true,
      mediaUrl: true,
    },
  });

  let hashed = 0;
  let failed = 0;
  let skipped = 0;

  // Process in batches of CONCURRENCY
  for (let i = 0; i < posts.length; i += CONCURRENCY) {
    const batch = posts.slice(i, i + CONCURRENCY);

    const results = await Promise.allSettled(
      batch.map(async (post) => {
        if (!post.mediaUrl) {
          // No thumbnail available — mark as failed so it shows in unmatched
          await upsertHash(post.id, { hashFailed: true });
          return "failed" as const;
        }

        try {
          const res = await axios.get<Buffer>(post.mediaUrl, {
            responseType: "arraybuffer",
            timeout: 10_000,
          });

          const hashValue = await computeDHash(Buffer.from(res.data));
          await upsertHash(post.id, { hashValue, hashFailed: false });
          return "hashed" as const;
        } catch (err) {
          console.error(
            `[Matching] Failed to hash PlatformPost ${post.id}:`,
            err instanceof Error ? err.message : err
          );
          await upsertHash(post.id, { hashFailed: true });
          return "failed" as const;
        }
      })
    );

    for (const result of results) {
      if (result.status === "fulfilled") {
        if (result.value === "hashed") hashed++;
        else if (result.value === "failed") failed++;
      } else {
        failed++;
      }
    }
  }

  console.log(
    `[Matching] Hash generation complete: ${hashed} hashed, ${failed} failed, ${skipped} skipped`
  );
  return { hashed, failed, skipped };
}

async function upsertHash(
  platformPostId: string,
  data: { hashValue?: string; hashFailed: boolean }
): Promise<void> {
  await prisma.platformPostHash.upsert({
    where: { platformPostId },
    create: {
      platformPostId,
      hashAlgorithm: "dhash",
      hashValue: data.hashValue ?? "",
      hashFailed: data.hashFailed,
    },
    update: {
      hashValue: data.hashValue ?? "",
      hashFailed: data.hashFailed,
    },
  });
}
