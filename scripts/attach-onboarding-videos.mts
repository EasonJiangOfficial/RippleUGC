/**
 * Attach the owner's onboarding videos to the creator roadmap steps.
 *
 * Owner, 2026-09-05, handing over seven screen recordings: *"these are the
 * videos you need to attach to the onboarding items, use the names of the files
 * to figure out what to attach, you might need to make more steps on onboarding
 * for some of these"*. The extra steps (credits, finances) are already in the
 * code; this is the half that puts the bytes behind them.
 *
 * ─── WHAT IT DOES, PER VIDEO ────────────────────────────────────────────────
 *  1. find-or-create the Lesson in the platform org's "Creator roadmap material"
 *     course / "Roadmap steps" module — the SAME container the admin tab's
 *     upload button mints (see lib/creator/onboarding-roadmap-overrides.ts);
 *  2. upload the mp4 to the SAME key layout the admin lesson upload uses
 *     (`lessonUploadKey(orgId, lessonId, uuid, ext)`), never a new prefix;
 *  3. set `videoPath`, `durationSec` (ffprobe) and `videoTranscodeStatus`;
 *  4. point the step's override at the lesson id, with its video REQUIRED.
 *
 * ─── WHY `videoTranscodeStatus = SKIPPED` ───────────────────────────────────
 * These files are already 1440p H.264 + faststart mp4, which is exactly what
 * the lesson transcoder would produce. SKIPPED is the schema's own word for
 * "the source was already web-sane; the original IS the rendition", and
 * `resolveLessonVideoPlayback` serves `videoPath` whenever there is no
 * rendition, so playback is correct with `videoRenditionPath` left null.
 * Nothing is enqueued either way: only `PATCH /api/community/courses/lessons/
 * [id]` enqueues a transcode, and this script writes through Prisma.
 *
 * ─── IDEMPOTENT ─────────────────────────────────────────────────────────────
 * A second run re-uses the same lesson, and re-uploads NOTHING when the object
 * already in storage is the same byte length as the local file. That matters
 * more than usual here: the bucket is the production media bucket, so a re-run
 * that minted a fresh key every time would leave orphaned multi-megabyte
 * objects behind.
 *
 * ─── LOCAL ONLY ─────────────────────────────────────────────────────────────
 * Refuses any non-localhost DATABASE_URL, like scripts/seed-trial-account.mts.
 *
 * ⚠️ GO-LIVE IS AN OWNER ACTION, NOT AN AUTOMATED ONE. On production the same
 * result is reached through the admin panel: Admin → Creator Roadmap → open a
 * step → upload the video onto it, then leave "Video required" on. That path
 * goes through the audited admin routes and the optimistic-concurrency check on
 * the override blob. This script exists so the LOCAL database can be brought to
 * the same state for review; it is deliberately unable to run against
 * production.
 *
 * Run:
 *   node --env-file=.env.local --import tsx scripts/attach-onboarding-videos.mts [dir]
 */
import { PrismaClient } from "@prisma/client";
import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { getOrCreatePlatformOrg } from "../lib/platform-org";
import { lessonUploadKey } from "../lib/community/lesson-upload-limits";
import { uploadLocalFile, headObject } from "../lib/storage";
import {
  ROADMAP_MATERIAL_COURSE_TITLE,
  ROADMAP_MATERIAL_MODULE_TITLE,
  parseCreatorRoadmapOverrides,
  type CreatorRoadmapOverrides,
} from "../lib/creator/onboarding-roadmap-overrides";

const DEFAULT_DIR =
  "/private/tmp/claude-501/-Users-easonjiangabc-Documents-Local-Dev-Projects-RippleUGC/56ee4dfb-0d9f-4525-a850-67629ae463f7/scratchpad/onboarding-videos";

/**
 * file slug → the step it belongs to and the lesson title a creator reads.
 * The owner's own words for each recording, trimmed to a lesson title.
 */
const MAPPING: { slug: string; stepId: string; title: string }[] = [
  // ⛳ `discord.mp4` WAS DROPPED and the script reported 7/7 anyway — see the
  // leftover check below, which is what stops that class of miss. `discord` is
  // the FIRST row of the sequence, the one every new creator meets before they
  // can do anything else, and it was the only step in the checklist with no
  // material at all (`.../steps/discord/video/play` answered 404 `no_video`).
  { slug: "discord", stepId: "discord", title: "Joining the Ripple Discord" },
  { slug: "campaign-boosted-vs-normal", stepId: "campaign", title: "Boosted vs normal posting, and UGC deals" },
  { slug: "accounts-connect-to-deals", stepId: "accounts", title: "Connecting your accounts to UGC deals" },
  { slug: "inspiration", stepId: "inspiration", title: "Finding ideas in the inspiration section" },
  { slug: "editing", stepId: "editing", title: "Sending a post to editing" },
  { slug: "credits", stepId: "credits", title: "How credits work" },
  { slug: "finances", stepId: "finances", title: "Your finances page" },
  { slug: "publish-posting-and-planning", stepId: "publish", title: "Posting and planning" },
];

const db = new PrismaClient();
const url = process.env.DATABASE_URL ?? "";
if (!/localhost|127\.0\.0\.1/.test(url)) {
  console.error("REFUSING: DATABASE_URL is not local ->", url.slice(0, 40));
  process.exit(1);
}

const dir = process.argv[2] ?? DEFAULT_DIR;

// ═══ NOTHING THE OWNER HANDED OVER MAY BE DROPPED SILENTLY ══════════════════
//
// The final line used to print `${rows.length}/${MAPPING.length}`, which is
// 7/7 BY CONSTRUCTION: it compares the table with itself and can never see a
// recording the table has no row for. Two of the owner's nine videos
// (`discord.mp4`, `accounts-social-media.mp4`) were attached to nothing and
// the run reported success. So the DIRECTORY is the source of truth for what
// must be attached, and a leftover is fatal, not a warning: the owner's
// instruction was *"these are the videos you need to attach to the onboarding
// items"*, and a file with no step needs a decision (usually a new step —
// *"you might need to make more steps on onboarding for some of these"*), not
// a silent drop.
if (fs.existsSync(dir)) {
  const mapped = new Set(MAPPING.map((entry) => entry.slug));
  const unattached = fs
    .readdirSync(dir)
    .filter((name) => name.endsWith(".mp4"))
    .map((name) => name.replace(/\.mp4$/, ""))
    .filter((slug) => !mapped.has(slug))
    .sort();
  if (unattached.length > 0) {
    console.error(
      `REFUSING: ${unattached.length} recording(s) in ${dir} are attached to no ` +
        `onboarding step: ${unattached.join(", ")}.\n` +
        `Give each one a MAPPING row (adding a step if it needs one) or move the ` +
        `file out of the folder. This script must never report success while a ` +
        `video the owner handed over reaches no creator.`,
    );
    process.exit(1);
  }
}

/** Whole seconds, or null when ffprobe cannot read the file. Never fatal. */
function probeDurationSec(file: string): number | null {
  for (const bin of ["/opt/homebrew/bin/ffprobe", "ffprobe"]) {
    try {
      const out = execFileSync(
        bin,
        ["-v", "error", "-show_entries", "format=duration", "-of", "json", file],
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

const settings = await db.siteSettings.findFirst({ select: { id: true, creatorRoadmapOverrides: true } });
if (!settings) {
  console.error("REFUSING: there is no SiteSettings row to write the overrides onto.");
  process.exit(1);
}
const overrides: CreatorRoadmapOverrides = parseCreatorRoadmapOverrides(
  settings.creatorRoadmapOverrides,
);
const steps = { ...(overrides.steps ?? {}) };

const rows: string[][] = [];
/** Videos ffprobe could not measure on this run. See the duration block below. */
const unmeasured: string[] = [];

for (const [index, entry] of MAPPING.entries()) {
  const file = path.join(dir, `${entry.slug}.mp4`);
  if (!fs.existsSync(file)) {
    console.error(`MISSING ${file} — skipping ${entry.stepId}`);
    continue;
  }
  const bytes = fs.statSync(file).size;

  // The lesson this step already points at, but only if it really is one of
  // ours — a stale id from another module must not be overwritten in place.
  const attachedId = steps[entry.stepId]?.lessonId;
  const existing =
    (attachedId
      ? await db.lesson.findFirst({
          where: { id: attachedId, moduleId: courseModule.id },
          select: { id: true, videoPath: true },
        })
      : null) ??
    (await db.lesson.findFirst({
      where: { moduleId: courseModule.id, title: entry.title },
      select: { id: true, videoPath: true },
    }));

  const lesson =
    existing ??
    (await db.lesson.create({
      data: { moduleId: courseModule.id, title: entry.title, sortOrder: index },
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

  // ═══ A DURATION WE COULD NOT MEASURE IS NEVER WRITTEN ════════════════════
  //
  // `canFinishLesson` (lib/community/courses.ts) has no denominator when
  // `durationSec` is null, so it falls back to "any non-zero playhead ping" —
  // ONE request at playhead 1 finishes a mandatory step video of any length,
  // and `stepVideo()` still marks that step `required: true`. The owner's
  // *"make it mandatory for them to watch it"* is simply off for it, and
  // nothing in the product shows that.
  //
  // This script was the producer: `probeDurationSec` returns null when ffprobe
  // is missing or chokes on a file, and that null went into the UPDATE
  // unconditionally — so a re-run on a box without ffprobe ALSO overwrote a
  // previously-good duration with null and turned a working gate off.
  //
  // Two rules, in this order:
  //   · never write null over the column — the previous value, probed on a box
  //     that had ffprobe, is better evidence than this run's failure;
  //   · refuse the whole run when a video ends up with no duration at all,
  //     because attaching it would mint exactly the ungated mandatory step
  //     above. Install ffprobe (`brew install ffmpeg`) and re-run.
  const durationSec = probeDurationSec(file);
  if (durationSec === null) {
    unmeasured.push(entry.slug);
  }
  await db.lesson.update({
    where: { id: lesson.id },
    data: {
      title: entry.title,
      videoPath: key,
      // `undefined` is Prisma's "leave this column alone"; `null` would clear it.
      ...(durationSec === null ? {} : { durationSec }),
      sortOrder: index,
      // Already web-sane. See the header: this is the schema's own "do not
      // re-encode" state, and playback falls through to the original.
      videoTranscodeStatus: "SKIPPED",
      videoRenditionPath: null,
    },
  });

  steps[entry.stepId] = { ...(steps[entry.stepId] ?? {}), lessonId: lesson.id };
  rows.push([
    entry.stepId,
    lesson.id,
    key,
    durationSec === null ? "? (kept)" : `${durationSec}s`,
    `${(bytes / 1_048_576).toFixed(1)} MB`,
    uploaded ? "uploaded" : "already there",
  ]);
}

// Every attached video is REQUIRED (owner: "Make it mandatory for them to watch
// it"), and required is the absence of an entry in `optionalVideoSteps`.
const attachedIds = new Set(rows.map((r) => r[0]));
const stillOptional = (overrides.optionalVideoSteps ?? []).filter((id) => !attachedIds.has(id));

const next: CreatorRoadmapOverrides = { ...overrides, steps };
if (stillOptional.length === 0) delete next.optionalVideoSteps;
else next.optionalVideoSteps = stillOptional;

await db.siteSettings.update({
  where: { id: settings.id },
  data: { creatorRoadmapOverrides: next as object },
});

const header = ["step", "lesson", "key", "duration", "size", "upload"];
const widths = header.map((h, i) =>
  Math.max(h.length, ...rows.map((r) => r[i]?.length ?? 0)),
);
const line = (cells: string[]) => cells.map((c, i) => c.padEnd(widths[i])).join("  ");
console.log(line(header));
console.log(line(widths.map((w) => "-".repeat(w))));
for (const r of rows) console.log(line(r));
console.log(`\n${rows.length}/${MAPPING.length} videos attached. Every one is required.`);

// The last thing the run says, and it is non-zero. A step whose lesson carries
// no duration is a MANDATORY video the server cannot check the end of — see the
// duration block above.
if (unmeasured.length > 0) {
  console.error(
    `\nFAILED: ffprobe could not measure ${unmeasured.join(", ")}. Any step ` +
      `whose lesson has no durationSec is finishable from a single one-second ` +
      `ping, so the "watch it to the end" gate is off for it. Install ffprobe ` +
      `(brew install ffmpeg) and re-run; nothing above was rolled back, and a ` +
      `previously-probed duration was left intact.`,
  );
  await db.$disconnect();
  process.exit(1);
}

await db.$disconnect();
