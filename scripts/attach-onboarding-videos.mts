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
 *  4. point the step's override at the lesson ids (BOTH `lessonIds` and the
 *     legacy `lessonId`, see the write-back block for why).
 *
 * ⛔ IT DOES NOT DECIDE WHETHER A VIDEO IS MANDATORY. It used to, on the
 * 2026-09-04 ruling. The owner reversed that on 2026-09-05 (*"dont maek them
 * complete the video"*), and `optionalVideoSteps` is now an owner setting this
 * script carries through untouched.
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
 * step → upload the video onto it. That path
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
 *
 * ⛳ TWO ENTRIES SHARE A STEP, AND THE ORDER OF THIS ARRAY IS THE ORDER THE
 * CREATOR MUST WATCH THEM IN. A step's lessons are stored as
 * `CreatorRoadmapStepOverride.lessonIds`, where the second is LOCKED until the
 * first is finished, so a reorder here changes what a creator has to do next.
 *
 * ⛔ THE FIRST TWO ROWS ARE THE OWNER'S BUG REPORT, FIXED. They read
 * `campaign → campaign-boosted-vs-normal` and `accounts →
 * accounts-connect-to-deals` until 2026-09-05, when the owner walked their own
 * onboarding and said, at the "Set up your UGC deal" row: *"This is the wrong
 * video for this section. It should be the setup UGC deal video not this one.
 * There should be another step talking about boosted and normal UGCD."* Then,
 * at the credits row: *"For this step rename it to How boosted versus normal
 * UGC deals and credits work: have both the credits video and the boosted
 * video under that. Move this step above the campaign creation thing."*
 *
 * So: `campaign` carries the SET-UP video and nothing else, and the renamed
 * `credits` step carries the boosted video followed by the credits video.
 * (`accounts` carried none under that ruling; superseded hours later — see the
 * note inside the array.)
 */
const MAPPING: { slug: string; stepId: string; title: string }[] = [
  // ⛳ The leftover check below exists because `discord.mp4` was once
  // dropped and the script still reported full coverage. A recording that
  // maps to no step is now fatal, not a warning.
  // ⚠️ 2026-09-05 13:50 — the owner handed over two MORE recordings after the
  // block above was written, one per previously video-less step:
  //   "use this video for the discord step on onboarding"
  //   "use this video for the connecting social media accounts"
  // The second SUPERSEDES the sentence above that `accounts` carries none. All
  // eight steps now have a video. Both were uploaded by hand first, so these
  // titles must match the lessons already in the module or the script mints
  // duplicates instead of finding them (it looks up by `title`).
  { slug: "discord", stepId: "discord", title: "Joining the Ripple Discord" },
  { slug: "campaign-boosted-vs-normal", stepId: "credits", title: "Boosted vs normal posting, and UGC deals" },
  { slug: "credits", stepId: "credits", title: "How credits work" },
  { slug: "accounts-connect-to-deals", stepId: "campaign", title: "Connecting your accounts to UGC deals" },
  { slug: "accounts-social-media", stepId: "accounts", title: "Connecting your social media accounts" },
  { slug: "inspiration", stepId: "inspiration", title: "Finding ideas in the inspiration section" },
  { slug: "editing", stepId: "editing", title: "Sending a post to editing" },
  { slug: "finances", stepId: "finances", title: "Your finances page" },
  { slug: "publish-posting-and-planning", stepId: "publish", title: "Posting and planning" },
];

/**
 * STEPS THAT MUST END UP CARRYING NOTHING, and this list is the reason the
 * script CONVERGES rather than merely adds: a step named here has its lesson
 * fields CLEARED, so a stale attachment cannot survive a re-run.
 *
 * ⛔ EMPTY SINCE 2026-09-05, AND DELIBERATELY KEPT. It held
 * `["accounts", "discord"]` until the owner supplied a recording for each of
 * those two steps; leaving them here would have DELETED the videos they had
 * just asked for, because clearing is exactly what this list does. Every step
 * now carries a video. The mechanism stays for the next time a step loses one.
 */
const NO_LESSONS = [] as const satisfies readonly string[];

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
/** step id → its lessons, in the order the creator must watch them. */
const targetLessonIds = new Map<string, string[]>();

/** Videos ffprobe could not measure on this run. See the duration block below. */
const unmeasured: string[] = [];

for (const [index, entry] of MAPPING.entries()) {
  const file = path.join(dir, `${entry.slug}.mp4`);
  if (!fs.existsSync(file)) {
    console.error(`MISSING ${file} — skipping ${entry.stepId}`);
    continue;
  }
  const bytes = fs.statSync(file).size;

  // ⛳ FOUND BY TITLE FIRST SINCE 2026-09-05, and the inversion is the whole
  // re-pointing story. The step's CURRENT attachment is no longer a reliable
  // handle on the lesson this row means: the owner's correction moved two
  // videos between steps, so `steps["campaign"].lessonId` still named the
  // BOOSTED lesson while this row now wants the SET-UP one. Overwriting in
  // place would have retitled the boosted lesson and uploaded the wrong bytes
  // over it. The lesson title is the stable identity — it is what the previous
  // run wrote and what the admin panel shows — so it is what we look up.
  const existing = await db.lesson.findFirst({
    where: { moduleId: courseModule.id, title: entry.title },
    select: { id: true, videoPath: true },
  });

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

  // ORDERED, AND APPENDED IN `MAPPING` ORDER. `lessonIds` is the field the
  // builder reads (`stepLessonIds`); the legacy single `lessonId` is DELETED on
  // every step this script touches, so there is exactly one answer to "what
  // does this step play" in the stored blob.
  targetLessonIds.set(entry.stepId, [...(targetLessonIds.get(entry.stepId) ?? []), lesson.id]);
  rows.push([
    entry.stepId,
    lesson.id,
    key,
    durationSec === null ? "? (kept)" : `${durationSec}s`,
    `${(bytes / 1_048_576).toFixed(1)} MB`,
    uploaded ? "uploaded" : "already there",
  ]);
}

// ─── CONVERGE ON THE TARGET STATE ───────────────────────────────────────────
// Every step this script has an opinion about is written from scratch: the ones
// it attached get `lessonIds`, the ones in NO_LESSONS get both lesson fields
// removed. A step it has no opinion about (an admin's own attachment on a step
// with no recording) is untouched.
// ⚠️ BOTH KEYS, ALWAYS, AND THE SINGULAR IS THE HEAD OF THE LIST.
// Writing `lessonIds` alone was measured to WIPE EVERY ONBOARDING VIDEO on
// 2026-09-05: this script ran from `wip/roadmap-course-page` against the LOCAL
// database that the owner's `v2/catchup` server also reads, and that branch's
// `parseCreatorRoadmapOverrides` understands only `lessonId: string`. It
// dropped the whole blob, `resolveCreatorStepMedia` returned an empty map, and
// the owner reported every step video gone. One database, two branches, two
// parsers — so the blob has to satisfy both until the branches merge.
// The multi-lesson steps degrade honestly on the old reader: it plays the FIRST
// lesson rather than nothing.
for (const [stepId, ids] of targetLessonIds) {
  steps[stepId] = { ...(steps[stepId] ?? {}), lessonIds: ids, lessonId: ids[0] };
}
for (const stepId of NO_LESSONS) {
  const { lessonId: _legacy, lessonIds: _ids, ...rest } = steps[stepId] ?? {};
  // An override with no fields left is not an override — drop the whole entry,
  // exactly as the admin panel's own reset does.
  if (Object.keys(rest).length === 0) delete steps[stepId];
  else steps[stepId] = rest;
}

// ⛔ THIS SCRIPT NO LONGER TOUCHES `optionalVideoSteps`. IT USED TO STRIP IT.
//
// It used to filter the list down to steps it had NOT attached, on the 2026-09-04
// ruling *"Make it mandatory for them to watch it"* — required being the absence
// of an entry. The owner reversed that on 2026-09-05, pointing at "Watch to the
// end of the video first.": *"dont maek them complete the video"*. All eight
// steps are listed as optional now.
//
// Left as it was, this block would have silently re-imposed the gate on every
// run, because attaching a video was the very thing that removed the step from
// the list. Whether a video is mandatory is an OWNER SETTING with its own admin
// UI (app/admin/components/AdminCreatorRoadmapTab.tsx); an upload script has no
// business having an opinion about it. It is carried through untouched by the
// spread below.
const next: CreatorRoadmapOverrides = { ...overrides, steps };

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
console.log(`\n${rows.length}/${MAPPING.length} videos attached across ${targetLessonIds.size} steps. Whether any is REQUIRED is the owner's optionalVideoSteps setting, untouched here.`);
for (const [stepId, ids] of targetLessonIds) console.log(`  ${stepId}: ${ids.join(", ")}`);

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
