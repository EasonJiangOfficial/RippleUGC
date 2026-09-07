/**
 * `resolveCreatorStepMedia` — the material an admin attaches to a creator
 * roadmap step (owner 2026-08-15: *"for roadmap items it should be able to hold
 * videos, files, links, ect"*).
 *
 * Edges this file pins:
 *  · no media — no query on the creator dashboard hot path
 *  · bad type — javascript: / empty / non-http links dropped
 *  · large file — a 5 GB video is still a signed URL, never a storage path
 *  · member vs creator — a community (member) lesson id is scoped out
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({
  prisma: {
    campaign: { count: vi.fn() },
    driveWatchFolder: { count: vi.fn() },
    connectedAccount: { count: vi.fn() },
    scheduledPost: { count: vi.fn() },
    user: { findUnique: vi.fn() },
    lesson: { findMany: vi.fn() },
  },
  platformCourseOrgId: vi.fn(),
  createSignedDownloadUrl: vi.fn(),
  projectAttachedOrgResources: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("@/lib/plan", () => ({ getPlanStatus: vi.fn() }));
vi.mock("@/lib/site-settings", () => ({
  getPartnerCallBookingUrl: vi.fn(),
  getSiteSettings: vi.fn(),
}));
vi.mock("@/lib/discord/creator-join-gate", () => ({
  isDiscordJoinConfigured: vi.fn(),
  assertCreatorDiscordJoin: vi.fn(),
  discordJoinBlocks: vi.fn(),
}));
vi.mock("@/lib/editor/course-access", () => ({
  platformCourseOrgId: () => mocks.platformCourseOrgId(),
}));
vi.mock("@/lib/storage", () => ({
  createSignedDownloadUrl: (path: string) => mocks.createSignedDownloadUrl(path),
}));
vi.mock("@/lib/org/resources", () => ({
  orgResourceLinksInclude: {},
  projectAttachedOrgResources: (links: unknown, opts: unknown) =>
    mocks.projectAttachedOrgResources(links, opts),
}));

import { resolveCreatorStepMedia } from "@/lib/creator/onboarding-roadmap";

const PLATFORM_ORG = "org-ripple";

const LESSON = {
  id: "lesson-1",
  title: "How to connect Instagram",
  videoPath: "lessons/original.mov",
  videoRenditionPath: "lessons/web.mp4",
  pdfPath: "lessons/checklist.pdf",
  textContent: "Follow along.",
  durationSec: 154,
  resources: [
    { label: "Meta docs", url: "https://developers.facebook.com" },
    { label: "", url: "https://example.com" },
    { label: "No url" },
    { label: "Not http", url: "javascript:alert(1)" },
    { label: "Data url", url: "data:text/html,hi" },
    "a bare string",
  ],
  orgResources: [{ resource: { id: "res-1" }, sortOrder: 0 }],
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.platformCourseOrgId.mockResolvedValue(PLATFORM_ORG);
  mocks.createSignedDownloadUrl.mockImplementation(async (p: string) => `signed:${p}`);
  mocks.projectAttachedOrgResources.mockResolvedValue([
    {
      id: "res-1",
      kind: "PDF",
      title: "Brand kit",
      url: null,
      downloadUrl: "signed:res-1",
      mimeType: "application/pdf",
      filename: "kit.pdf",
      sortOrder: 0,
    },
  ]);
  mocks.prisma.lesson.findMany.mockResolvedValue([LESSON]);
});

describe("resolveCreatorStepMedia", () => {
  it("does not touch the database when no step has material — the default state", async () => {
    const media = await resolveCreatorStepMedia({
      steps: { publish: { title: "Ship it" } },
    });

    expect(media.size).toBe(0);
    expect(mocks.platformCourseOrgId).not.toHaveBeenCalled();
    expect(mocks.prisma.lesson.findMany).not.toHaveBeenCalled();
  });

  it("scopes the lookup to the platform org, so a foreign lesson id resolves to nothing", async () => {
    await resolveCreatorStepMedia({ steps: { publish: { lessonId: "lesson-1" } } });

    const where = mocks.prisma.lesson.findMany.mock.calls[0][0].where;
    expect(where.module.course.brandId).toBe(PLATFORM_ORG);
    expect(where.id.in).toEqual(["lesson-1"]);
  });

  it("a community (member) lesson id is treated as missing — creators never see another org's files", async () => {
    mocks.prisma.lesson.findMany.mockResolvedValue([]);

    const media = await resolveCreatorStepMedia({
      steps: { publish: { lessonId: "community-member-lesson" } },
    });
    expect(media.size).toBe(0);
    expect(mocks.prisma.lesson.findMany.mock.calls[0][0].where.module.course.brandId).toBe(
      PLATFORM_ORG,
    );
  });

  it("resolves video, PDF, notes, links and library files onto the step", async () => {
    const media = await resolveCreatorStepMedia({
      steps: { publish: { lessonId: "lesson-1" } },
    });

    // ONE ENTRY PER LESSON since 2026-09-05 (owner: *"you can have both videos
    // here"*), so a one-lesson step is a one-element list.
    const m = media.get("publish")?.[0];
    expect(m).toBeDefined();
    expect(media.get("publish")).toHaveLength(1);
    expect(m!.title).toBe("How to connect Instagram");
    expect(m!.videoUrl).toBe("signed:lessons/web.mp4");
    expect(m!.pdfUrl).toBe("signed:lessons/checklist.pdf");
    expect(m!.textContent).toBe("Follow along.");
    expect(m!.durationSec).toBe(154);
    expect(m!.links).toEqual([
      { label: "Meta docs", url: "https://developers.facebook.com" },
    ]);
    expect(m!.resources).toEqual([
      { id: "res-1", kind: "PDF", title: "Brand kit", url: null, downloadUrl: "signed:res-1" },
    ]);
    expect(mocks.projectAttachedOrgResources).toHaveBeenCalledWith(
      LESSON.orgResources,
      { sign: true },
    );
  });

  it("never returns a storage path, so a 5 GB video is still just a signed URL", async () => {
    const media = await resolveCreatorStepMedia({
      steps: { publish: { lessonId: "lesson-1" } },
    });
    const m = media.get("publish")![0];
    expect(m.videoUrl).toBe("signed:lessons/web.mp4");
    expect(m.videoUrl).not.toBe("lessons/original.mov");
    expect(m.videoUrl).not.toBe("lessons/web.mp4");
    expect(m.pdfUrl).toBe("signed:lessons/checklist.pdf");
    expect(m.pdfUrl).not.toBe("lessons/checklist.pdf");
  });

  it("falls back to the original upload when no rendition exists", async () => {
    mocks.prisma.lesson.findMany.mockResolvedValue([
      { ...LESSON, videoRenditionPath: null },
    ]);

    const media = await resolveCreatorStepMedia({
      steps: { publish: { lessonId: "lesson-1" } },
    });
    expect(media.get("publish")![0].videoUrl).toBe("signed:lessons/original.mov");
  });

  it("a signing failure costs that one asset, not the step", async () => {
    mocks.createSignedDownloadUrl.mockRejectedValue(new Error("S3 is having a day"));

    const media = await resolveCreatorStepMedia({
      steps: { publish: { lessonId: "lesson-1" } },
    });

    const m = media.get("publish")![0];
    expect(m.videoUrl).toBeNull();
    expect(m.pdfUrl).toBeNull();
    expect(m.textContent).toBe("Follow along.");
    expect(m.links).toHaveLength(1);
  });

  it("a lesson that no longer exists leaves the step with no material", async () => {
    mocks.prisma.lesson.findMany.mockResolvedValue([]);

    const media = await resolveCreatorStepMedia({
      steps: { publish: { lessonId: "deleted-or-foreign" } },
    });
    expect(media.size).toBe(0);
  });

  it("no platform org means no library, so nothing is attachable", async () => {
    mocks.platformCourseOrgId.mockResolvedValue(null);

    const media = await resolveCreatorStepMedia({
      steps: { publish: { lessonId: "lesson-1" } },
    });
    expect(media.size).toBe(0);
    expect(mocks.prisma.lesson.findMany).not.toHaveBeenCalled();
  });

  it("NEVER throws — a failed query is a step without material, not a dead page", async () => {
    mocks.prisma.lesson.findMany.mockRejectedValue(new Error("P2022"));

    await expect(
      resolveCreatorStepMedia({ steps: { publish: { lessonId: "lesson-1" } } }),
    ).resolves.toEqual(new Map());
  });

  it("signs a lesson once even when two steps carry it", async () => {
    const media = await resolveCreatorStepMedia({
      steps: {
        publish: { lessonId: "lesson-1" },
        accounts: { lessonId: "lesson-1" },
      },
    });

    expect(media.get("publish")![0].videoUrl).toBe("signed:lessons/web.mp4");
    expect(media.get("accounts")![0].videoUrl).toBe("signed:lessons/web.mp4");
    expect(mocks.prisma.lesson.findMany.mock.calls[0][0].where.id.in).toEqual(["lesson-1"]);
    expect(mocks.createSignedDownloadUrl).toHaveBeenCalledTimes(2);
  });
});

/**
 * THE "CAN'T WATCH AHEAD" RULE, ENFORCED WHERE THE URL IS MINTED.
 *
 * Owner, 2026-09-04: *"The video should be gated sequentially to make sure that
 * they can't watch ahead."* Hiding a locked row's player client-side is not
 * enough — a signed Supabase URL in the payload is a bearer token, and anyone
 * reading the JSON has the video. So a locked step's asset is never signed.
 *
 * ⛳ MOVED 2026-09-05, AND THE MOVE IS THE COURSE PAGE. The single
 * `allowedStepIds` set became `{ sign, only }`, because owner ruling 4 — *"they
 * click on the video and it takes them to a page with course videos for how to
 * use ripple"* — needs a locked step's lesson TITLE and LENGTH to draw the
 * padlocked row, and neither of those is a URL. So "locked" stopped meaning
 * ABSENT and started meaning UNSIGNED, which is the stronger statement: the
 * entry is in the payload and there is still nothing playable in it.
 *
 * ⛳ AND `sign` WENT PER-LESSON THE SAME DAY, which is why every case here
 * passes a Map rather than a Set. A step carries an ORDERED list now, and while
 * the set was keyed by STEP a signable step signed ALL of its lessons — so the
 * second lesson of an open step arrived with a live URL beside its own
 * `locked: true`. See the "a LOCKED LESSON inside an unlocked step" case.
 */
describe("resolveCreatorStepMedia — locked steps are never signed", () => {
  const twoSteps = {
    steps: { accounts: { lessonId: "lesson-1" }, publish: { lessonId: "lesson-1" } },
  };

  it("signs only the steps the sequence allows, and hands the rest a padlock", async () => {
    const media = await resolveCreatorStepMedia(twoSteps, {
      sign: new Map([["accounts", new Set(["lesson-1"])]]),
    });

    expect(media.get("accounts")![0].videoUrl).toBe("signed:lessons/web.mp4");

    // The locked step is PRESENT — the course page draws its row — and holds
    // nothing it could be played or read from.
    const locked = media.get("publish")![0];
    expect(locked.title).toBe("How to connect Instagram");
    expect(locked.durationSec).toBe(154);
    expect(locked.videoUrl).toBeNull();
    expect(locked.pdfUrl).toBeNull();
    expect(locked.textContent).toBeNull();
    expect(locked.links).toEqual([]);
    expect(locked.resources).toEqual([]);
  });

  it("an ALL-locked set signs nothing at all", async () => {
    const media = await resolveCreatorStepMedia(twoSteps, { sign: new Map() });

    expect(media.get("accounts")![0].videoUrl).toBeNull();
    expect(media.get("publish")![0].videoUrl).toBeNull();
    expect(mocks.createSignedDownloadUrl).not.toHaveBeenCalled();
  });

  /**
   * ⛳ THE INTRA-STEP HALF OF THE SAME RULE, AND IT WAS A LIVE HOLE UNTIL
   * 2026-09-05.
   *
   * `sign` was a set of STEP ids, so every lesson on an unlocked step was
   * signed — including one the builder had marked `locked: true` because the
   * lesson before it was unfinished. Measured on a real account with the
   * `credits` step `current`: lesson 2 came back `locked: true` with a URL that
   * answered 206 with 1024 bytes of video from bare node, no cookie. The play,
   * progress and finish routes 403 it, so the sequence could not be COMPLETED
   * out of order — it could only be WATCHED out of order, which is exactly what
   * *"they can't watch ahead"* forbids.
   *
   * The lesson entry is still PRESENT, for the same reason a locked step's is:
   * the course page draws a padlocked row from its title and length.
   */
  it("a LOCKED LESSON inside an unlocked step is present but unsigned", async () => {
    mocks.prisma.lesson.findMany.mockResolvedValue([
      LESSON,
      { ...LESSON, id: "lesson-2", title: "Second lesson", videoRenditionPath: "lessons/two.mp4" },
    ]);

    const media = await resolveCreatorStepMedia(
      { steps: { credits: { lessonIds: ["lesson-1", "lesson-2"] } } },
      // What `getCreatorOnboardingRoadmap` builds: the step is open, lesson 1
      // is the one that may be played, lesson 2 waits for it.
      { sign: new Map([["credits", new Set(["lesson-1"])]]) },
    );

    const [first, second] = media.get("credits")!;
    expect(first.videoUrl).toBe("signed:lessons/web.mp4");
    expect(second.title).toBe("Second lesson");
    expect(second.durationSec).toBe(154);
    expect(second.videoUrl).toBeNull();
    expect(second.pdfUrl).toBeNull();
    expect(second.textContent).toBeNull();
    expect(second.links).toEqual([]);
    expect(second.resources).toEqual([]);
    // And nothing was signed for it either — the cost tracks what may be opened.
    expect(mocks.createSignedDownloadUrl).not.toHaveBeenCalledWith("lessons/two.mp4");
  });

  it("`only` scopes the RESOLVE — a step this creator's plan skips is never queried", async () => {
    const media = await resolveCreatorStepMedia(twoSteps, { only: new Set(["accounts"]) });

    expect(media.has("accounts")).toBe(true);
    expect(media.has("publish")).toBe(false);
  });

  it("an empty `only` does not touch the database at all", async () => {
    const media = await resolveCreatorStepMedia(twoSteps, { only: new Set() });

    expect(media).toEqual(new Map());
    expect(mocks.prisma.lesson.findMany).not.toHaveBeenCalled();
    expect(mocks.createSignedDownloadUrl).not.toHaveBeenCalled();
  });

  it("an ABSENT set means every step, signed — the admin and fixture callers are unchanged", async () => {
    const media = await resolveCreatorStepMedia(twoSteps);

    expect(media.get("accounts")![0].videoUrl).toBe("signed:lessons/web.mp4");
    expect(media.get("publish")![0].videoUrl).toBe("signed:lessons/web.mp4");
  });
});
