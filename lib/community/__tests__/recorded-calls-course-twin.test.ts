/**
 * Recorded calls is a COURSE TWIN, not a second stack: the same
 * Course/CourseModule/Lesson tables, the same upload/play/progress/finish
 * routes, split by `Course.kind`.
 *
 * Two rules make it a twin and not a copy, and both are pinned here:
 *  1. every read is SCOPED by kind, so a Course never shows up under Recorded
 *     calls and a recorded call never shows up under Course (or as a linkable
 *     roadmap-step requirement);
 *  2. Recorded calls have NO watch-to-the-end gate — a member may open and
 *     finish any item in any order, so `canFinish` is content-based, while
 *     Course keeps the video gate exactly as it is today.
 *
 * The migration guard at the bottom exists because this feature is the one
 * schema change on the branch: it must stay purely additive, since it lands on
 * a production table that already holds rows.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";

const { prismaMock, signMock } = vi.hoisted(() => ({
  prismaMock: {
    course: { findMany: vi.fn() },
    lesson: { findMany: vi.fn() },
    lessonProgress: { findMany: vi.fn() },
  },
  signMock: vi.fn(),
}));
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));
vi.mock("@/lib/storage", () => ({ createSignedDownloadUrl: signMock }));

import {
  COURSE_KINDS,
  memberBlockForCourseKind,
  parseCourseKind,
  skipLessonVideoFinishGate,
} from "@/lib/community/course-kind";
import {
  findLinkableLessons,
  getCoursesForLeader,
  getPublishedCoursesForMember,
} from "@/lib/community/courses";

beforeEach(() => {
  vi.clearAllMocks();
  prismaMock.lessonProgress.findMany.mockResolvedValue([]);
  signMock.mockImplementation((p: string) => Promise.resolve(`signed:${p}`));
});

/** A video-only lesson with a known duration and NO progress banked. */
function videoLesson() {
  return {
    id: "l1",
    title: "Weekly call, 12 Aug",
    description: null,
    videoPath: "c/1/call.mp4",
    pdfPath: null,
    textContent: null,
    durationSec: 3600,
    resources: null,
    sortOrder: 0,
  };
}

function primeMemberCourse(kind: string) {
  prismaMock.course.findMany.mockResolvedValue([
    {
      id: "c1",
      title: "Group",
      published: true,
      kind,
      modules: [{ id: "m1", title: "Module", sortOrder: 0, lessons: [videoLesson()] }],
    },
  ]);
}

describe("course-kind helpers", () => {
  it("offers exactly two kinds", () => {
    expect([...COURSE_KINDS]).toEqual(["COURSE", "RECORDED_CALLS"]);
  });

  it("parses only the exact RECORDED_CALLS token, everything else is COURSE", () => {
    expect(parseCourseKind("RECORDED_CALLS")).toBe("RECORDED_CALLS");
    // Fail SAFE on junk: an unknown ?kind= never opens a third collection, and
    // never silently reads the recorded-calls one.
    for (const junk of [null, undefined, "", "recorded_calls", "COURSE", "nonsense", 7, {}]) {
      expect(parseCourseKind(junk)).toBe("COURSE");
    }
  });

  it("maps each kind onto its own MASTER member block", () => {
    expect(memberBlockForCourseKind("RECORDED_CALLS")).toBe("recorded-calls");
    expect(memberBlockForCourseKind("COURSE")).toBe("course");
    // A row read back before the migration lands has no kind at all. It must
    // fall back to the Course block, never to an unblocked route.
    expect(memberBlockForCourseKind(null)).toBe("course");
    expect(memberBlockForCourseKind(undefined)).toBe("course");
  });

  it("skips the video finish gate for Recorded calls ONLY", () => {
    expect(skipLessonVideoFinishGate("RECORDED_CALLS")).toBe(true);
    expect(skipLessonVideoFinishGate("COURSE")).toBe(false);
    expect(skipLessonVideoFinishGate(null)).toBe(false);
  });
});

describe("every read is scoped by kind", () => {
  it("the leader builder defaults to COURSE and never sees recorded calls", async () => {
    prismaMock.course.findMany.mockResolvedValue([]);
    await getCoursesForLeader("brand-1");
    expect(prismaMock.course.findMany.mock.calls[0][0].where).toEqual({
      brandId: "brand-1",
      kind: "COURSE",
    });
  });

  it("the leader builder asks for RECORDED_CALLS when that is the collection", async () => {
    prismaMock.course.findMany.mockResolvedValue([]);
    await getCoursesForLeader("brand-1", "RECORDED_CALLS");
    expect(prismaMock.course.findMany.mock.calls[0][0].where).toEqual({
      brandId: "brand-1",
      kind: "RECORDED_CALLS",
    });
  });

  it("the member tree defaults to COURSE and filters to published", async () => {
    prismaMock.course.findMany.mockResolvedValue([]);
    await getPublishedCoursesForMember("brand-1", "member-1");
    expect(prismaMock.course.findMany.mock.calls[0][0].where).toEqual({
      brandId: "brand-1",
      published: true,
      kind: "COURSE",
    });
  });

  it("the member tree asks for RECORDED_CALLS when the recorded-calls route calls it", async () => {
    prismaMock.course.findMany.mockResolvedValue([]);
    await getPublishedCoursesForMember("brand-1", "member-1", "RECORDED_CALLS");
    expect(prismaMock.course.findMany.mock.calls[0][0].where).toEqual({
      brandId: "brand-1",
      published: true,
      kind: "RECORDED_CALLS",
    });
  });

  it("a roadmap step can NEVER require a recorded call", async () => {
    prismaMock.lesson.findMany.mockResolvedValue([]);
    await findLinkableLessons("brand-1", ["l1"]);
    // Recorded calls have no sequential progression, so requiring one as a
    // roadmap step would be a step nothing ever unlocks.
    expect(prismaMock.lesson.findMany.mock.calls[0][0].where.module.course).toEqual({
      brandId: "brand-1",
      published: true,
      kind: "COURSE",
    });
  });
});

describe("Recorded calls have no watch-to-the-end gate", () => {
  it("an unwatched hour-long recorded call is finishable immediately", async () => {
    primeMemberCourse("RECORDED_CALLS");
    const [group] = await getPublishedCoursesForMember("b1", "m1", "RECORDED_CALLS");
    expect(group.modules[0].lessons[0].canFinish).toBe(true);
  });

  it("the SAME row under Course still has to be watched (no regression)", async () => {
    primeMemberCourse("COURSE");
    const [course] = await getPublishedCoursesForMember("b1", "m1");
    expect(course.modules[0].lessons[0].canFinish).toBe(false);
  });

  it("an EMPTY recorded call is still not finishable — skipping the gate is not skipping content", async () => {
    prismaMock.course.findMany.mockResolvedValue([
      {
        id: "c1",
        title: "Group",
        published: true,
        kind: "RECORDED_CALLS",
        modules: [
          {
            id: "m1",
            title: "Module",
            sortOrder: 0,
            lessons: [
              { ...videoLesson(), videoPath: null, pdfPath: null, textContent: null },
            ],
          },
        ],
      },
    ]);
    const [group] = await getPublishedCoursesForMember("b1", "m1", "RECORDED_CALLS");
    // An empty lesson is dropped from the member tree entirely (D8), so there
    // is nothing to finish.
    expect(group.modules[0].lessons).toEqual([]);
  });
});

describe("the CourseKind migration is additive and safe on a live table", () => {
  const dir = path.join(process.cwd(), "prisma", "migrations");
  const migration = readdirSync(dir).find((d) => d.endsWith("_course_kind_recorded_calls"));

  it("exists", () => {
    expect(migration).toBeDefined();
  });

  it("adds the enum, the defaulted column, and the lookup index — and drops nothing", () => {
    const sql = readFileSync(path.join(dir, migration!, "migration.sql"), "utf8");
    expect(sql).toMatch(/CREATE TYPE "CourseKind" AS ENUM \('COURSE', 'RECORDED_CALLS'\)/);
    // NOT NULL is only safe here because of the DEFAULT: existing Course rows
    // are back-filled by the default, so this can be applied to production
    // without a data migration.
    expect(sql).toMatch(
      /ALTER TABLE "Course" ADD COLUMN\s+"kind" "CourseKind" NOT NULL DEFAULT 'COURSE'/,
    );
    expect(sql).toMatch(/CREATE INDEX "Course_brandId_kind_idx"/);
    for (const destructive of [/DROP TABLE/i, /DROP COLUMN/i, /DROP SCHEMA/i, /TRUNCATE/i, /ALTER\s+\w+\s+DROP/i]) {
      expect(sql).not.toMatch(destructive);
    }
  });

  it("the schema declares the same default, so a fresh generate matches the migration", () => {
    const schema = readFileSync(path.join(process.cwd(), "prisma", "schema.prisma"), "utf8");
    expect(schema).toMatch(/enum CourseKind \{\s*\n\s*COURSE\s*\n\s*RECORDED_CALLS\s*\n\}/);
    expect(schema).toMatch(/kind\s+CourseKind\s+@default\(COURSE\)/);
    expect(schema).toMatch(/@@index\(\[brandId, kind\]\)/);
  });
});
