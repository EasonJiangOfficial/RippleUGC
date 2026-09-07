// @vitest-environment jsdom
/**
 * Admin → Creator Roadmap: a step must be able to carry media UPLOADED RIGHT
 * HERE, not only media somebody already built in another tab.
 *
 * Owner, 2026-08-16: *"for attaching media to roadmap items I should be able to
 * just upload vids, pdfs, links, etc. it shouldn't just be attaching stuff in
 * ripple resources"*.
 *
 * Before this change the step editor offered exactly two ways to carry media: a
 * MEDIA text box you pasted a URL into, and a MATERIAL dropdown listing lessons
 * from the Editor Course tab — so attaching a video meant leaving the page,
 * building a lesson somewhere else, and coming back. With an empty library the
 * tab literally said "add one in the Editor Course tab" and that was the whole
 * answer.
 *
 * ═══ WHAT THESE TESTS PIN, AND WHY EACH ONE IS LOAD-BEARING ═════════════════
 *
 *  1. THE FEATURE ITSELF. A file picked on the step reaches storage and ends up
 *     as this step's `lessonId` in the blob that gets saved.
 *
 *  2. A FAILED UPLOAD LEAVES NOTHING BEHIND. The backing lesson is created
 *     BEFORE the bytes move (the upload routes are lesson-scoped, so there is
 *     no other order available). If the transfer then fails, that lesson is
 *     empty, invisible, and attached to nothing — so it is deleted, and the
 *     step is left exactly as it was. A half-created lesson dangling off a step
 *     is the specific failure this guards.
 *
 *  3. LINKS ARE PLURAL. `resources` is an array; the owner said "links".
 *
 *  4. THERE IS ONLY ONE WAY TO ATTACH A URL. The old MEDIA paste box is gone —
 *     two overlapping ways to attach a URL is how this gets confusing again.
 */
import React, { createElement, type ReactNode } from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, cleanup, within } from "@testing-library/react";

vi.mock("framer-motion", () => ({
  motion: new Proxy({} as Record<string, unknown>, {
    get:
      (_t, tag) =>
      (props: Record<string, unknown>) => {
        const { children, initial: _i, animate: _a, exit: _e, transition: _tr, ...rest } = props;
        return createElement(String(tag), rest, children as ReactNode);
      },
  }),
  AnimatePresence: ({ children }: { children?: ReactNode }) => children,
}));

const uploadLessonFile = vi.fn();
vi.mock("@/lib/upload/lesson-upload", () => ({
  uploadLessonFile: (...args: unknown[]) => uploadLessonFile(...args),
}));

import AdminCreatorRoadmapTab from "@/app/admin/components/AdminCreatorRoadmapTab";

const fetchMock = vi.fn();

/** The lesson the material route hands back for a step that had none. */
const NEW_LESSON_ID = "clx-fresh-lesson";

function okGet(body: unknown, status = 200) {
  return { ok: true, status, json: async () => body };
}

/** The platform library, as `/api/community/courses` returns it. */
function coursesBody(
  lessons: Array<Record<string, unknown>> = [],
): Record<string, unknown> {
  return {
    courses: [
      {
        title: "Creator roadmap material",
        modules: [{ title: "Roadmap steps", lessons }],
      },
    ],
  };
}

/**
 * One fetch router for the whole tab. `library` is read fresh on every
 * `/api/community/courses` call so a test can grow it as the component writes.
 */
function mockApi(options: {
  overrides?: unknown;
  library?: () => Array<Record<string, unknown>>;
  materialStatus?: number;
}) {
  const { overrides = {}, library = () => [], materialStatus = 201 } = options;
  fetchMock.mockImplementation((url: RequestInfo | URL, init?: RequestInit) => {
    const href = String(url);
    if (href.includes("/api/admin/creator-roadmap/material")) {
      if (materialStatus !== 201) {
        return Promise.resolve({
          ok: false,
          status: materialStatus,
          json: async () => ({ error: "no" }),
        });
      }
      return Promise.resolve(okGet({ lessonId: NEW_LESSON_ID }, 201));
    }
    if (href.includes("/api/community/courses")) {
      return Promise.resolve(okGet(coursesBody(library())));
    }
    if (href.includes("/api/admin/settings") && init?.method === "PATCH") {
      return Promise.resolve(okGet({ creatorRoadmapOverrides: {} }));
    }
    return Promise.resolve(okGet({ creatorRoadmapOverrides: overrides }));
  });
}

/** Every call the component made to `url`, as [url, init] pairs. */
function callsTo(fragment: string) {
  return fetchMock.mock.calls.filter((c) => String(c[0]).includes(fragment));
}

/** The parsed body of the LAST request to `url` with `method`. */
function lastBody(fragment: string, method: string): Record<string, unknown> | null {
  const matching = fetchMock.mock.calls.filter(
    (c) => String(c[0]).includes(fragment) && (c[1] as RequestInit | undefined)?.method === method,
  );
  const last = matching[matching.length - 1];
  return last ? JSON.parse(String((last[1] as RequestInit).body)) : null;
}

/** Open the "Connect your accounts" step's editor. */
async function openAccountsStep(overridesLoaded = true) {
  render(<AdminCreatorRoadmapTab />);
  if (overridesLoaded) await screen.findByTestId("creator-roadmap-row-campaign");
  fireEvent.click(screen.getByText("Connect your accounts"));
}

/**
 * The file picker inside one of the step's attachment slots. Reached through
 * the step-scoped wrapper rather than by its own testid, because that testid
 * belongs to the SHARED `LessonAttachmentSlot` — the same component the course
 * builder uses, which is exactly the point of this feature reusing it.
 */
async function slotInput(step: string, kind: "video" | "pdf") {
  const slot = await screen.findByTestId(`creator-roadmap-${step}-${kind}-slot`);
  return within(slot).getByTestId(`lesson-${kind}-input`);
}

beforeEach(() => {
  fetchMock.mockReset();
  uploadLessonFile.mockReset();
  vi.stubGlobal("fetch", fetchMock);
  // jsdom has no media stack, so a video element never fires `loadedmetadata`.
  // Fail the duration probe outright rather than leaning on its 5s timeout —
  // `durationSec: null` is the production behaviour for an unreadable file
  // anyway, and this keeps the attach step deterministic.
  //
  // ⚠️ PATCHED ONTO THE REAL `URL`, never replaced with an object literal.
  // `isSafeRoadmapMediaUrl` parses with `new URL(...)`, so a stub that is not
  // constructible silently makes every link look unsafe.
  vi.spyOn(URL, "createObjectURL").mockImplementation(() => {
    throw new Error("no object URLs in jsdom");
  });
  vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => undefined);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("a roadmap step can carry media uploaded right on the step", () => {
  it("uploads a video, attaches it, and puts the new lesson in the save blob", async () => {
    let uploaded = false;
    mockApi({
      library: () =>
        uploaded
          ? [
              {
                id: NEW_LESSON_ID,
                title: "Connect your accounts",
                hasVideo: true,
                hasPdf: false,
                hasText: false,
                isEmpty: false,
                resources: [],
                orgResources: [],
              },
            ]
          : [],
    });
    uploadLessonFile.mockImplementation(async () => {
      uploaded = true;
      return { path: "community-courses/org/lesson/abc.mp4" };
    });

    await openAccountsStep();

    const input = await slotInput("accounts", "video");
    fireEvent.change(input, {
      target: { files: [new File(["x"], "intro.mp4", { type: "video/mp4" })] },
    });

    // The backing lesson is minted for the admin — they never picked a module.
    await waitFor(() => expect(callsTo("/api/admin/creator-roadmap/material")).toHaveLength(1));
    expect(
      JSON.parse(String((callsTo("/api/admin/creator-roadmap/material")[0][1] as RequestInit).body)),
    ).toEqual({ title: "Connect your accounts" });

    // ...and the bytes went through the EXISTING lesson upload pipeline, not a
    // second one written for this screen.
    await waitFor(() => expect(uploadLessonFile).toHaveBeenCalled());
    expect(uploadLessonFile.mock.calls[0][0]).toBe(NEW_LESSON_ID);
    expect(uploadLessonFile.mock.calls[0][2]).toBe("video");

    // The path is attached to the lesson, not to the roadmap blob.
    await waitFor(() =>
      expect(lastBody(`/api/community/courses/lessons/${NEW_LESSON_ID}`, "PATCH")).toMatchObject({
        videoPath: "community-courses/org/lesson/abc.mp4",
      }),
    );

    // And the STEP now points at that lesson once saved.
    fireEvent.click(screen.getByRole("button", { name: /save roadmap/i }));
    await waitFor(() => expect(lastBody("/api/admin/settings", "PATCH")).not.toBeNull());
    const body = lastBody("/api/admin/settings", "PATCH")!;
    // ⛳ `lessonIds`, NOT `lessonId` (2026-09-05). A step carries an ORDERED
    // LIST since the owner asked for two videos on one row (*"have both the
    // credits video and the boosted video under that"*), and the admin tab
    // writes only the list — leaving a stale single field behind would be a
    // second, invisible answer to "what does this step play".
    expect(
      (body.creatorRoadmapOverrides as { steps: { accounts: { lessonIds: string[] } } }).steps
        .accounts.lessonIds,
    ).toEqual([NEW_LESSON_ID]);
  });

  it("a failed upload leaves NO half-created lesson attached to the step", async () => {
    mockApi({});
    uploadLessonFile.mockRejectedValue(new Error("connection reset"));

    await openAccountsStep();

    const input = await slotInput("accounts", "video");
    fireEvent.change(input, {
      target: { files: [new File(["x"], "big.mp4", { type: "video/mp4" })] },
    });

    // The empty lesson we had to create first is cleaned up...
    await waitFor(() =>
      expect(
        callsTo(`/api/community/courses/lessons/${NEW_LESSON_ID}`).filter(
          (c) => (c[1] as RequestInit | undefined)?.method === "DELETE",
        ),
      ).toHaveLength(1),
    );
    // ...the admin is told, in the server's own words...
    expect(await screen.findByText(/connection reset/i)).toBeTruthy();

    // ...and the step is exactly as it was. Nothing was attached, so there is
    // nothing to save: a disabled Save button IS the assertion that the draft
    // never took the failed upload's lesson.
    expect(
      (screen.getByRole("button", { name: /save roadmap/i }) as HTMLButtonElement).disabled,
    ).toBe(true);
  });

  it("takes MORE THAN ONE link, because the owner said links", async () => {
    // A miniature server for the ONE lesson under test: it APPLIES the PATCH
    // before the component re-reads the library. Without that the second link
    // would be built on a stale empty list and silently replace the first —
    // which is exactly the bug "links, plural" has to rule out.
    const links: Array<{ label: string; url: string }> = [];
    fetchMock.mockImplementation((url: RequestInfo | URL, init?: RequestInit) => {
      const href = String(url);
      if (href.includes("/api/community/courses/lessons/clx-existing")) {
        if (init?.method === "PATCH") {
          const body = JSON.parse(String(init.body)) as {
            resources?: Array<{ label: string; url: string }>;
          };
          if (body.resources) links.splice(0, links.length, ...body.resources);
        }
        return Promise.resolve(okGet({}));
      }
      if (href.includes("/api/community/courses")) {
        return Promise.resolve(
          okGet(
            coursesBody([
              {
                id: "clx-existing",
                title: "Connect your accounts",
                hasVideo: false,
                hasPdf: false,
                hasText: false,
                isEmpty: false,
                resources: [...links],
                orgResources: [],
              },
            ]),
          ),
        );
      }
      return Promise.resolve(
        okGet({ creatorRoadmapOverrides: { steps: { accounts: { lessonId: "clx-existing" } } } }),
      );
    });

    await openAccountsStep();

    for (const [label, url] of [
      ["Instagram help", "https://help.instagram.com"],
      ["TikTok help", "https://support.tiktok.com"],
    ] as const) {
      fireEvent.change(await screen.findByTestId("creator-roadmap-accounts-link-label"), {
        target: { value: label },
      });
      fireEvent.change(screen.getByTestId("creator-roadmap-accounts-link-url"), {
        target: { value: url },
      });
      fireEvent.click(screen.getByRole("button", { name: /add link/i }));
      // The next link is built on top of what is on screen, so the re-read has
      // to have landed before adding it.
      await screen.findByText(new RegExp(label, "i"));
    }

    // BOTH survive. A step carries links, not "a link".
    expect(links).toEqual([
      { label: "Instagram help", url: "https://help.instagram.com" },
      { label: "TikTok help", url: "https://support.tiktok.com" },
    ]);
  });

  it("offers exactly ONE way to attach a URL: the old MEDIA paste box is gone", async () => {
    mockApi({});
    await openAccountsStep();
    await slotInput("accounts", "video");
    expect(screen.queryByTestId("creator-roadmap-accounts-mediaUrl")).toBeNull();
  });

  it("keeps picking an existing lesson, so one piece of material can serve two steps", async () => {
    mockApi({
      library: () => [
        {
          id: "clx-reusable",
          title: "How Ripple works",
          hasVideo: true,
          hasPdf: false,
          hasText: false,
          isEmpty: false,
          resources: [],
          orgResources: [],
        },
      ],
    });
    await openAccountsStep();
    // The picker is DEMOTED behind a disclosure now: uploading is the primary
    // action, reusing existing material is the secondary one.
    // ⛳ ITS LABEL CHANGED 2026-09-05 from "instead" to "Add": it APPENDS to
    // the step's ordered list rather than replacing what is on it.
    fireEvent.click(await screen.findByRole("button", { name: /from ripple's library/i }));
    const select = await screen.findByTestId("creator-roadmap-accounts-lessonId");
    fireEvent.change(select, { target: { value: "clx-reusable" } });

    fireEvent.click(screen.getByRole("button", { name: /save roadmap/i }));
    await waitFor(() => expect(lastBody("/api/admin/settings", "PATCH")).not.toBeNull());
    const body = lastBody("/api/admin/settings", "PATCH")!;
    // ⛳ `lessonIds`, NOT `lessonId` (2026-09-05). A step carries an ORDERED
    // LIST since the owner asked for two videos on one row (*"have both the
    // credits video and the boosted video under that"*), and the admin tab
    // writes only the list — leaving a stale single field behind would be a
    // second, invisible answer to "what does this step play".
    expect(
      (body.creatorRoadmapOverrides as { steps: { accounts: { lessonIds: string[] } } }).steps
        .accounts.lessonIds,
    ).toEqual(["clx-reusable"]);
  });
});
