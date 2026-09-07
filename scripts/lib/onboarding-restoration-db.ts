import { Prisma, type PrismaClient } from "@prisma/client";
import { ROADMAP_MATERIAL_COURSE_TITLE, ROADMAP_MATERIAL_MODULE_TITLE } from "../../lib/creator/onboarding-roadmap-overrides";
import { isLessonUploadPath } from "../../lib/community/lesson-upload-limits";
import { addLessonMappings, rawHash, stableId, stableStorageKey, PINNED_VIDEOS, type PlannedVideo, type RestorationPlan } from "./onboarding-restoration-plan";

type Tx = Prisma.TransactionClient;
type SettingsSnapshot = { creatorRoadmapOverrides: unknown; isSqlNull: boolean };
export async function readSettings(db: PrismaClient | Tx, lock = false): Promise<SettingsSnapshot> {
  const rows = lock
    ? await db.$queryRaw<SettingsSnapshot[]>`SELECT "creatorRoadmapOverrides", ("creatorRoadmapOverrides" IS NULL) AS "isSqlNull" FROM "SiteSettings" WHERE id = 'default' FOR UPDATE`
    : await db.$queryRaw<SettingsSnapshot[]>`SELECT "creatorRoadmapOverrides", ("creatorRoadmapOverrides" IS NULL) AS "isSqlNull" FROM "SiteSettings" WHERE id = 'default'`;
  if (rows.length !== 1) throw new Error("Exactly one existing default SiteSettings row is required");
  return rows[0];
}
export async function existingPlatformOrg(db: PrismaClient | Tx, expectedId?: string): Promise<string> {
  const rows = expectedId
    ? await db.$queryRaw<Array<{ id: string; role: string; orgType: string | null }>>`SELECT id, role, "orgType" FROM "User" WHERE "isPlatformOrg" = true FOR UPDATE`
    : await db.user.findMany({ where: { isPlatformOrg: true }, select: { id: true, role: true, orgType: true }, take: 2 });
  if (rows.length !== 1 || rows[0].role !== "BRAND" || rows[0].orgType !== "BRAND" || (expectedId && rows[0].id !== expectedId)) throw new Error("Existing platform organization did not match the reviewed target");
  return rows[0].id;
}

async function lockContainer(tx: Tx, plan: RestorationPlan): Promise<void> {
  const rows = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT m.id FROM "CourseModule" m JOIN "Course" c ON m."courseId" = c.id
    WHERE m.id = ${plan.moduleId} AND c.id = ${plan.courseId} AND c."brandId" = ${plan.orgId}
      AND c.title = ${ROADMAP_MATERIAL_COURSE_TITLE} AND m.title = ${ROADMAP_MATERIAL_MODULE_TITLE}
      AND c.published = false AND c.kind = 'COURSE' FOR UPDATE OF m, c`;
  if (rows.length !== 1) throw new Error("Reviewed lesson container ownership changed");
}

export function assertBaseline(snapshot: SettingsSnapshot, plan: RestorationPlan): "baseline" | "applied" {
  const hash = rawHash(snapshot.creatorRoadmapOverrides);
  if (hash === plan.afterHash && !snapshot.isSqlNull) return "applied";
  if (hash !== plan.baselineHash || snapshot.isSqlNull !== plan.baselineSqlNull) throw new Error("Roadmap changed since review; no settings were replaced");
  return "baseline";
}
/** Read-only inventory; existing targets with unrelated video content refuse. */
export async function inspectRestoration(db: PrismaClient) {
  return db.$transaction(async tx => {
    await tx.$executeRawUnsafe("SET TRANSACTION READ ONLY");
    await tx.$executeRawUnsafe("SET LOCAL statement_timeout = '5000ms'");
    const orgId = await existingPlatformOrg(tx);
    const settings = await readSettings(tx);
    const courses = await tx.course.findMany({ where: { brandId: orgId, title: ROADMAP_MATERIAL_COURSE_TITLE } });
    if (courses.length > 1 || courses.some(c => c.published || c.kind !== "COURSE")) throw new Error("Roadmap material container is ambiguous or published");
    const courseId = courses[0]?.id ?? stableId(`${orgId}:course`);
    const modules = await tx.courseModule.findMany({ where: { courseId, title: ROADMAP_MATERIAL_MODULE_TITLE } });
    if (modules.length > 1) throw new Error("Roadmap material module is ambiguous");
    const moduleId = modules[0]?.id ?? stableId(`${orgId}:module`);
    const existing = await tx.lesson.findMany({ where: { moduleId }, orderBy: [{ sortOrder: "asc" }, { id: "asc" }] });
    let nextOrder = Math.max(-1, ...existing.map(l => l.sortOrder)) + 1;
    const videos = PINNED_VIDEOS.map(pin => {
      const matches = existing.filter(l => l.title === pin.title);
      if (matches.length > 1) throw new Error(`Multiple existing lessons for ${pin.slug}`);
      const lesson = matches[0];
      const lessonId = lesson?.id ?? stableId(`${orgId}:${pin.slug}:${pin.sha256}`);
      const storageKey = stableStorageKey(orgId, lessonId, pin.sha256);
      if (lesson?.videoPath && lesson.videoPath !== storageKey) throw new Error(`Existing video content must be preserved for ${pin.slug}`);
      return { ...pin, lessonId, storageKey, sortOrder: lesson?.sortOrder ?? nextOrder++, lessonExisted: Boolean(lesson) };
    });
    return { orgId, courseId, moduleId, courseExisted: courses.length === 1, moduleExisted: modules.length === 1, baseline: settings.creatorRoadmapOverrides, baselineSqlNull: settings.isSqlNull, videos };
  }, { maxWait: 5000, timeout: 15_000 });
}
/** Small reservation transaction, never held open during S3/network work. */
export async function reserveLessons(db: PrismaClient, plan: RestorationPlan): Promise<void> {
  await db.$transaction(async tx => {
    await tx.$executeRawUnsafe("SET LOCAL statement_timeout = '5000ms'");
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`onboarding-restoration:${plan.orgId}`}, 0))`;
    await existingPlatformOrg(tx, plan.orgId);
    assertBaseline(await readSettings(tx, true), plan);
    const course = await tx.course.findUnique({ where: { id: plan.courseId } });
    if (course) {
      if (course.brandId !== plan.orgId || course.title !== ROADMAP_MATERIAL_COURSE_TITLE || course.published || course.kind !== "COURSE") throw new Error("Reviewed course changed");
    } else {
      if (plan.courseExisted || await tx.course.count({ where: { brandId: plan.orgId, title: ROADMAP_MATERIAL_COURSE_TITLE } })) throw new Error("Reviewed course disappeared or a new container was created");
      await tx.course.create({ data: { id: plan.courseId, brandId: plan.orgId, title: ROADMAP_MATERIAL_COURSE_TITLE, published: false } });
    }
    const module = await tx.courseModule.findUnique({ where: { id: plan.moduleId } });
    if (module) {
      if (module.courseId !== plan.courseId || module.title !== ROADMAP_MATERIAL_MODULE_TITLE) throw new Error("Reviewed module changed");
    } else {
      if (plan.moduleExisted || await tx.courseModule.count({ where: { courseId: plan.courseId, title: ROADMAP_MATERIAL_MODULE_TITLE } })) throw new Error("Reviewed module disappeared or another was created");
      await tx.courseModule.create({ data: { id: plan.moduleId, courseId: plan.courseId, title: ROADMAP_MATERIAL_MODULE_TITLE } });
    }
    await lockContainer(tx, plan);
    for (const video of plan.videos) {
      const lesson = await tx.lesson.findUnique({ where: { id: video.lessonId } });
      if (lesson) {
        if (lesson.moduleId !== plan.moduleId || lesson.title !== video.title || lesson.sortOrder !== video.sortOrder || (lesson.videoPath && lesson.videoPath !== video.storageKey)) throw new Error(`Reviewed lesson changed: ${video.slug}`);
      } else {
        if (video.lessonExisted || await tx.lesson.count({ where: { moduleId: plan.moduleId, title: video.title } })) throw new Error(`Reviewed lesson disappeared or duplicate title appeared: ${video.slug}`);
        await tx.lesson.create({ data: { id: video.lessonId, moduleId: plan.moduleId, title: video.title, sortOrder: video.sortOrder } });
      }
    }
  }, { maxWait: 5000, timeout: 20_000 });
}
export async function attachVerifiedVideo(db: PrismaClient, plan: RestorationPlan, video: PlannedVideo): Promise<void> {
  if (!isLessonUploadPath(video.storageKey, plan.orgId, video.lessonId)) throw new Error("Invalid upload path");
  await db.$transaction(async tx => {
    await tx.$executeRawUnsafe("SET LOCAL statement_timeout = '5000ms'");
    await existingPlatformOrg(tx, plan.orgId);
    await lockContainer(tx, plan);
    await tx.lesson.updateMany({
      where: { id: video.lessonId, moduleId: plan.moduleId, title: video.title, videoPath: null },
      data: { videoPath: video.storageKey, durationSec: video.durationSec, videoRenditionPath: null, videoTranscodeStatus: "PENDING" },
    });
    const current = await tx.lesson.findUnique({ where: { id: video.lessonId } });
    if (!current || current.moduleId !== plan.moduleId || current.videoPath !== video.storageKey || current.durationSec !== video.durationSec) throw new Error(`Video attachment did not match: ${video.slug}`);
  }, { maxWait: 5000, timeout: 10_000 });
}
/** Atomic, raw-preserving compare-and-set. No progress table is touched. */
export async function attachRoadmapMappings(db: PrismaClient, plan: RestorationPlan): Promise<"applied" | "already-applied"> {
  return db.$transaction(async tx => {
    await tx.$executeRawUnsafe("SET LOCAL statement_timeout = '5000ms'");
    await existingPlatformOrg(tx, plan.orgId);
    const state = assertBaseline(await readSettings(tx, true), plan);
    await lockContainer(tx, plan);
    await tx.$queryRaw`SELECT id FROM "Lesson" WHERE id IN (${Prisma.join(plan.videos.map(v => v.lessonId))}) FOR UPDATE`;
    for (const video of plan.videos) {
      const lesson = await tx.lesson.findUnique({ where: { id: video.lessonId }, select: { moduleId: true, videoPath: true, durationSec: true } });
      if (!lesson || lesson.moduleId !== plan.moduleId || lesson.videoPath !== video.storageKey || lesson.durationSec !== video.durationSec) throw new Error("Not all nine verified videos are attached");
    }
    if (state === "applied") return "already-applied";
    const next = addLessonMappings(plan.baseline, plan.videos);
    const changed = await tx.$executeRaw`
      UPDATE "SiteSettings" SET "creatorRoadmapOverrides" = ${JSON.stringify(next)}::jsonb
      WHERE id = 'default' AND
        (("creatorRoadmapOverrides" IS NULL AND ${plan.baselineSqlNull}) OR
         (NOT ${plan.baselineSqlNull} AND "creatorRoadmapOverrides" = ${JSON.stringify(plan.baseline)}::jsonb))`;
    if (changed !== 1) throw new Error("Roadmap compare-and-set lost a concurrent edit");
    return "applied";
  }, { maxWait: 5000, timeout: 15_000 });
}
