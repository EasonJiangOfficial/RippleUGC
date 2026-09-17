/**
 * Attach the owner's ONE welcome video to the creator roadmap.
 *
 * Owner, 2026-09-16: *"replace all the entire onboarding vids with just this
 * video, put it above the roadmap, and get rid of all the other onboarding
 * videos"*. This replaces scripts/attach-onboarding-videos.mts, which spread
 * nine recordings over eight steps; those step videos, and the routes that
 * played them, are gone.
 *
 * ─── WHAT IT DOES ───────────────────────────────────────────────────────────
 *  1. find-or-create ONE Lesson, by title, in the platform org's
 *     "Creator roadmap material" course / "Roadmap steps" module — the SAME
 *     container the admin tab's upload button mints;
 *  2. upload the mp4 under `lessonUploadKey(orgId, lessonId, uuid, ext)`,
 *     never a new prefix;
 *  3. set `videoPath`, `durationSec` (ffprobe) and `videoTranscodeStatus`;
 *  4. point `creatorRoadmapOverrides.welcomeLessonId` at it.
 *
 * ─── WHY `videoTranscodeStatus = SKIPPED` ───────────────────────────────────
 * The file handed over is already H.264 + faststart mp4, which is what the
 * lesson transcoder would produce. SKIPPED is the schema's own word for "the
 * source was already web-sane; the original IS the rendition", and
 * `resolveLessonVideoPlayback` serves `videoPath` when there is no rendition.
 * Nothing is enqueued either way: only `PATCH /api/community/courses/lessons/
 * [id]` enqueues a transcode, and this script writes through Prisma.
 *
 * ─── IDEMPOTENT ─────────────────────────────────────────────────────────────
 * A second run re-uses the same lesson and re-uploads NOTHING when the object
 * already in storage has the same byte length as the local file. That matters
 * here more than usual: the bucket is the production media bucket, so a re-run
 * minting a fresh key each time would strand 89 MB objects behind it.
 *
 * ─── LOCAL ONLY ─────────────────────────────────────────────────────────────
 * Refuses any non-localhost DATABASE_URL, like scripts/seed-trial-account.mts.
 *
 * ⚠️ GO-LIVE IS AN OWNER ACTION. On production the same result is reached
 * through Admin → Creator Roadmap → Welcome video → upload, which goes through
 * the audited admin routes and the optimistic-concurrency check on the override
 * blob. This script exists to bring a LOCAL database to the same state for
 * review, and is deliberately unable to run against production.
 *
 * ⛳ NO DURATION REFUSAL, UNLIKE ITS PREDECESSOR. That script exited non-zero
 * when ffprobe could not measure a file, because a null `durationSec` turned a
 * MANDATORY step video into one finishable from a single one-second ping. This
 * video gates nothing (*"of course they can exit out of it"*), so an unmeasured
 * duration costs a missing timestamp and nothing else. It is still never
 * written as null over a value a previous run probed.
 *
 * Run:
 *   node --env-file=.env.local --import tsx scripts/attach-welcome-video.mts <file.mp4>
 */
import { PrismaClient } from "@prisma/client";
import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { getOrCreatePlatformOrg } from "../lib/platform-org";
import { lessonUploadKey } from "../lib/community/lesson-upload-limits";
import { uploadLocalFile, headObject } from "../lib/storage";
import {
  ROADMAP_MATERIAL_COURSE_TITLE,
  ROADMAP_MATERIAL_MODULE_TITLE,
  parseCreatorRoadmapOverrides,
  type CreatorRoadmapOverrides,
} from "../lib/creator/onboarding-roadmap-overrides";

/**
 * The lesson title, and the stable identity this script looks up by. A creator
 * reads it above the player on /roadmap and in the popup header, so it is the
 * owner's own name for the thing rather than a slug.
 */
const WELCOME_LESSON_TITLE = "Welcome to Ripple";

const db = new PrismaClient();
const url = process.env.DATABASE_URL ?? "";
if (!/localhost|127\.0\.0\.1/.test(url)) {
  console.error("REFUSING: DATABASE_URL is not local ->", url.slice(0, 40));
  process.exit(1);
}

const file = process.argv[2];
if (!file || !fs.existsSync(file)) {
  console.error(`REFUSING: pass the mp4 to attach. Not found: ${file ?? "(no argument)"}`);
  process.exit(1);
}

/** Whole seconds, or null when ffprobe cannot read the file. Never fatal. */
function probeDurationSec(target: string): number | null {
  for (const bin of ["/opt/homebrew/bin/ffprobe", "ffprobe"]) {
    try {
      const out = execFileSync(
        bin,
        ["-v", "error", "-show_entries", "format=duration", "-of", "json", target],
        { encoding: "utf8" },
      );
      const seconds = Number(JSON.parse(out)?.format?.duration);
      if (Number.isFinite(seconds) && seconds > 0) return Math.round(seconds);
      return null;
    } catch {
      // Try the next binary; a missing ffprobe only costs the timestamp.
    }
  }
  return null;
}

const org = await getOrCreatePlatformOrg(db);

const course =
  (await db.course.findFirst({
    where: { brandId: org.id, title: ROADMAP_MATERIAL_COURSE_TITLE },
    select: { id: true },
  })) ??
  (await db.course.create({
    data: { brandId: org.id, title: ROADMAP_MATERIAL_COURSE_TITLE, published: false },
    select: { id: true },
  }));

const courseModule =
  (await db.courseModule.findFirst({
    where: { courseId: course.id, title: ROADMAP_MATERIAL_MODULE_TITLE },
    select: { id: true },
  })) ??
  (await db.courseModule.create({
    data: { courseId: course.id, title: ROADMAP_MATERIAL_MODULE_TITLE },
    select: { id: true },
  }));

const settings = await db.siteSettings.findFirst({
  select: { id: true, creatorRoadmapOverrides: true },
});
if (!settings) {
  console.error("REFUSING: there is no SiteSettings row to write the overrides onto.");
  process.exit(1);
}

const bytes = fs.statSync(file).size;

const existing = await db.lesson.findFirst({
  where: { moduleId: courseModule.id, title: WELCOME_LESSON_TITLE },
  select: { id: true, videoPath: true },
});

const lesson =
  existing ??
  (await db.lesson.create({
    data: { moduleId: courseModule.id, title: WELCOME_LESSON_TITLE, sortOrder: 0 },
    select: { id: true, videoPath: true },
  }));

// Re-upload only when storage does not already hold these exact bytes.
let key = lesson.videoPath ?? null;
let uploaded = false;
if (key !== null) {
  const head = await headObject(key).catch(() => null);
  if (head === null || head.contentLength !== bytes) key = null;
}
if (key === null) {
  key = lessonUploadKey(org.id, lesson.id, randomUUID(), "mp4");
  await uploadLocalFile(key, file, "video/mp4");
  uploaded = true;
}

const durationSec = probeDurationSec(file);
await db.lesson.update({
  where: { id: lesson.id },
  data: {
    title: WELCOME_LESSON_TITLE,
    videoPath: key,
    // `undefined` is Prisma's "leave this column alone"; `null` would clear a
    // duration a previous run probed on a box that had ffprobe.
    ...(durationSec === null ? {} : { durationSec }),
    sortOrder: 0,
    videoTranscodeStatus: "SKIPPED",
    videoRenditionPath: null,
  },
});

// ⛳ THE STEP LESSON FIELDS ARE NOT WRITTEN, AND NOT CLEARED EITHER. The parser
// already drops `lessonId`/`lessonIds`/`optionalVideoSteps` on read, so the nine
// attachments a production database still stores reach no creator whether or not
// anything rewrites the blob. Re-serialising it here is what the write below
// does anyway — `parse` then `update` — so the removal needs no data migration.
const overrides: CreatorRoadmapOverrides = parseCreatorRoadmapOverrides(
  settings.creatorRoadmapOverrides,
);
const next: CreatorRoadmapOverrides = { ...overrides, welcomeLessonId: lesson.id };

await db.siteSettings.update({
  where: { id: settings.id },
  data: { creatorRoadmapOverrides: next as object },
});

console.log(
  [
    `lesson    ${lesson.id} (${existing ? "re-used" : "created"})`,
    `key       ${key} (${uploaded ? "uploaded" : "already there"})`,
    `size      ${(bytes / 1_048_576).toFixed(1)} MB`,
    `duration  ${durationSec === null ? "? (kept)" : `${durationSec}s`}`,
    ``,
    `welcomeLessonId written. It plays in the first-visit popup and at the top`,
    `of /roadmap; nothing gates on watching it.`,
  ].join("\n"),
);

await db.$disconnect();
