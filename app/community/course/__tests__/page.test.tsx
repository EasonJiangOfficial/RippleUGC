// @vitest-environment jsdom
/**
 * Minimal render coverage for the community leader Course builder page.
 *
 * This page previously shipped the exact contrast bug from the owner's prod
 * screenshot: the "Add course" button fills with the themed brand primary
 * (`bg-[var(--color-primary)]`) but hardcoded `text-white` — unreadable when
 * a brand/community picks a light/cream primary color. The fix swaps the
 * hardcoded class for the computed `--color-primary-foreground` CSS var
 * (`lib/brand-theme.ts`), which already derives dark-ink-vs-white text from
 * the primary color's own luminance. This test pins the button's class so a
 * revert back to `text-white` is caught immediately.
 */
import { describe, it, expect, vi, afterEach } from "vitest";
import {
  render,
  screen,
  cleanup,
  waitFor,
  fireEvent,
} from "@testing-library/react";
import CourseBuilderPage from "@/app/community/course/page";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("CourseBuilderPage", () => {
  it('the "Add course" button derives its text color from --color-primary-foreground, never a hardcoded text-white', async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() =>
        Promise.resolve({
          ok: true,
          json: () => Promise.resolve({ courses: [] }),
        } as Response),
      ),
    );

    render(<CourseBuilderPage />);

    const button = await waitFor(() =>
      screen.getByRole("button", { name: /add course/i }),
    );

    expect(button.className).toContain("bg-[var(--color-primary)]");
    expect(button.className).toContain("text-[var(--color-primary-foreground)]");
    expect(button.className).not.toContain("text-white");
  });

  it("renders the empty state once courses load", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() =>
        Promise.resolve({
          ok: true,
          json: () => Promise.resolve({ courses: [] }),
        } as Response),
      ),
    );

    render(<CourseBuilderPage />);

    expect(
      // The bare "No courses yet — …" line became the shared EmptyState
      // display surface (Ripple V2.1): headline + description. Same
      // assertion — the empty view rendered — new markup.
      await screen.findByText("No courses yet"),
    ).toBeTruthy();
  });
});

/**
 * Regression coverage — owner report 2026-07-17: "For the course modules on
 * the brand and community side, I should be able to rename the modules but
 * now I'm not able to." Root cause: ModuleBlock never shipped a rename
 * affordance (only LessonRow got inline editing in #464) — `mod.title`
 * rendered as a static, unclickable heading. This pins the new "Edit
 * section" affordance this round adds. Brand reuses this exact page
 * (app/brand/course/page.tsx re-exports it), so this single suite covers
 * both sides.
 */
describe("CourseBuilderPage — module (section) rename", () => {
  function course(moduleTitle = "Getting Started") {
    return {
      id: "course-1",
      title: "Onboarding",
      summary: null,
      published: false,
      modules: [
        {
          id: "mod-1",
          title: moduleTitle,
          summary: null,
          sortOrder: 0,
          lessons: [],
        },
      ],
    };
  }

  it('clicking a module title reveals an inline editor; Save PATCHes the new title and reloads', async () => {
    let currentTitle = "Getting Started";
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      if (url === "/api/community/courses" && method === "GET") {
        return {
          ok: true,
          json: async () => ({ courses: [course(currentTitle)] }),
        } as Response;
      }
      if (url === "/api/community/courses/modules/mod-1" && method === "PATCH") {
        const body = JSON.parse(String(init?.body));
        expect(body).toEqual({ title: "Deep Dive" });
        currentTitle = body.title;
        return {
          ok: true,
          json: async () => ({ module: { id: "mod-1", title: currentTitle } }),
        } as Response;
      }
      if (String(url).includes("/api/org/resources?all=1")) {
        return { ok: true, json: async () => ({ resources: [] }) } as Response;
      }
      throw new Error(`Unexpected fetch: ${method} ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    render(<CourseBuilderPage />);

    const editTrigger = await screen.findByTitle("Edit section");
    fireEvent.click(editTrigger);

    const input = await screen.findByPlaceholderText("Section title");
    fireEvent.change(input, { target: { value: "Deep Dive" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() =>
      expect(
        fetchMock.mock.calls.some(
          ([u, i]) =>
            String(u) === "/api/community/courses/modules/mod-1" &&
            (i as RequestInit | undefined)?.method === "PATCH",
        ),
      ).toBe(true),
    );

    // Reloads (a second GET) so the renamed title actually reaches the page.
    expect(await screen.findByText("Deep Dive")).toBeTruthy();
  });

  it("Escape cancels without PATCHing, and clearing the field to empty falls back to the prior title (never PATCHes an empty string)", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      if (url === "/api/community/courses" && method === "GET") {
        return { ok: true, json: async () => ({ courses: [course()] }) } as Response;
      }
      if (url === "/api/community/courses/modules/mod-1" && method === "PATCH") {
        const body = JSON.parse(String(init?.body));
        // Only reached by the Save-with-empty-field path below; must never
        // carry an empty title (the client falls back to the prior title).
        expect(body.title).toBe("Getting Started");
        return {
          ok: true,
          json: async () => ({ module: { id: "mod-1", title: body.title } }),
        } as Response;
      }
      if (String(url).includes("/api/org/resources?all=1")) {
        return { ok: true, json: async () => ({ resources: [] }) } as Response;
      }
      throw new Error(`Unexpected fetch: ${method} ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    render(<CourseBuilderPage />);

    // Escape: no PATCH at all, reverts to view mode with the original title.
    fireEvent.click(await screen.findByTitle("Edit section"));
    let input = await screen.findByPlaceholderText("Section title");
    fireEvent.change(input, { target: { value: "Abandoned Edit" } });
    fireEvent.keyDown(input, { key: "Escape" });
    expect(screen.queryByPlaceholderText("Section title")).toBeNull();
    expect(
      fetchMock.mock.calls.some(([, i]) => (i as RequestInit | undefined)?.method === "PATCH"),
    ).toBe(false);
    expect(screen.getByText("Getting Started")).toBeTruthy();

    // Clear-and-Save: client-side fallback keeps the PATCH title non-empty.
    fireEvent.click(screen.getByTitle("Edit section"));
    input = await screen.findByPlaceholderText("Section title");
    fireEvent.change(input, { target: { value: "   " } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(
        fetchMock.mock.calls.some(([, i]) => (i as RequestInit | undefined)?.method === "PATCH"),
      ).toBe(true),
    );
  });
});

/**
 * Owner 2026-07-24: "For the course each lesson should allow you to have
 * multiple types of learning whether that's video, PDF, or text. It could be
 * all three... It shouldn't be switching between one of the three."
 *
 * This replaces the old mutually-exclusive VIDEO/PDF/Text segmented control
 * (LESSON_TYPES + setType()) with three independent slots, each fillable,
 * replaceable, and removable on its own. The server projects presence as
 * hasVideo/hasPdf/hasText + isEmpty (`contentType` is gone from the wire).
 */
/**
 * Fix #5 (agent worktree round): every LessonRow used to call
 * `useOrgResourceCatalog()` itself, so it independently fired
 * `GET /api/org/resources?all=1` — measured as 4 calls for a 2-lesson dev
 * fixture under StrictMode (1 per row in production), i.e. 35+ identical
 * requests on this repo's real 35-lesson course, each running
 * `requireOrgLeader()` + a DB query. The catalog fetch is now hoisted to
 * `CourseBuilderPage` (mirroring `app/community/roadmap/page.tsx`'s
 * `resourceCatalog` prop-threading) and passed down — this pins it at
 * exactly ONE call regardless of lesson count.
 */
describe("CourseBuilderPage — org resource catalog fetched once, not per lesson row (fix 5)", () => {
  function courseWithLessons(n: number) {
    return {
      id: "course-1",
      title: "Onboarding",
      summary: null,
      published: false,
      modules: [
        {
          id: "mod-1",
          title: "Getting Started",
          summary: null,
          sortOrder: 0,
          lessons: Array.from({ length: n }, (_, i) => ({
            id: `lesson-${i + 1}`,
            title: `Lesson ${i + 1}`,
            description: null,
            videoPath: null,
            pdfPath: null,
            textContent: null,
            durationSec: null,
            resources: null,
            sortOrder: i,
            hasVideo: false,
            hasPdf: false,
            hasText: false,
            isEmpty: true,
            orgResources: [],
          })),
        },
      ],
    };
  }

  it("fires exactly ONE GET /api/org/resources?all=1 for a multi-lesson course", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      if (url === "/api/community/courses" && method === "GET") {
        return { ok: true, json: async () => ({ courses: [courseWithLessons(5)] }) } as Response;
      }
      if (url.includes("/api/org/resources?all=1")) {
        return { ok: true, json: async () => ({ resources: [] }) } as Response;
      }
      throw new Error(`Unexpected fetch: ${method} ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    render(<CourseBuilderPage />);

    await screen.findByText("Lesson 1");
    await screen.findByText("Lesson 5");

    const catalogCalls = fetchMock.mock.calls.filter(([u]) =>
      String(u).includes("/api/org/resources?all=1"),
    );
    expect(catalogCalls.length).toBe(1);
  });
});

describe("CourseBuilderPage — lesson content slots (multi-format, no segmented control)", () => {
  function lesson(over: Record<string, unknown> = {}) {
    return {
      id: "lesson-1",
      title: "Ripple Setup Guide",
      description: null,
      videoPath: null,
      pdfPath: null,
      textContent: null,
      durationSec: null,
      resources: null,
      sortOrder: 0,
      hasVideo: false,
      hasPdf: false,
      hasText: false,
      isEmpty: true,
      ...over,
    };
  }
  function course(lessons: ReturnType<typeof lesson>[]) {
    return {
      id: "course-1",
      title: "Onboarding",
      summary: null,
      published: false,
      modules: [
        { id: "mod-1", title: "Getting Started", summary: null, sortOrder: 0, lessons },
      ],
    };
  }

  it("renders three independent slots (no VIDEO/PDF/Text switch) and a Needs-content badge for an empty lesson", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          ({ ok: true, json: async () => ({ courses: [course([lesson()])] }) }) as Response,
      ),
    );

    render(<CourseBuilderPage />);

    expect(await screen.findByText("No video")).toBeTruthy();
    expect(screen.getByText("No PDF")).toBeTruthy();
    expect(screen.getByText("No text")).toBeTruthy();
    expect(screen.getByText("Needs content")).toBeTruthy();
    // The old segmented control's standalone type buttons are gone.
    expect(screen.queryByRole("button", { name: "Video" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Text" })).toBeNull();
  });

  it("shows all three content indicators together for a lesson with video + PDF + text (headline requirement)", async () => {
    const full = lesson({
      videoPath: "v.mp4",
      pdfPath: "n.pdf",
      textContent: "words",
      hasVideo: true,
      hasPdf: true,
      hasText: true,
      isEmpty: false,
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({ ok: true, json: async () => ({ courses: [course([full])] }) }) as Response),
    );

    render(<CourseBuilderPage />);

    expect(await screen.findByText("Video ✓")).toBeTruthy();
    expect(screen.getByText("PDF ✓")).toBeTruthy();
    expect(screen.getByText("Text ✓")).toBeTruthy();
    expect(screen.queryByText("Needs content")).toBeNull();
  });

  it("removing a lesson's only format surfaces the server's lesson_would_be_empty error INLINE, never via alert()", async () => {
    const pdfOnly = lesson({ pdfPath: "n.pdf", hasPdf: true, isEmpty: false });
    const alertSpy = vi.fn();
    vi.stubGlobal("confirm", vi.fn(() => true));
    vi.stubGlobal("alert", alertSpy);
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      if (url === "/api/community/courses" && method === "GET") {
        return { ok: true, json: async () => ({ courses: [course([pdfOnly])] }) } as Response;
      }
      if (url === "/api/community/courses/lessons/lesson-1" && method === "PATCH") {
        return {
          ok: false,
          json: async () => ({
            error:
              "A lesson must keep at least one of video, PDF or text. Add another format before removing this one.",
            code: "lesson_would_be_empty",
          }),
        } as Response;
      }
      if (String(url).includes("/api/org/resources?all=1")) {
        return { ok: true, json: async () => ({ resources: [] }) } as Response;
      }
      throw new Error(`Unexpected fetch: ${method} ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    render(<CourseBuilderPage />);

    const removeBtn = await screen.findByRole("button", { name: "Remove PDF" });
    fireEvent.click(removeBtn);

    expect(
      await screen.findByText(/must keep at least one of video, PDF or text/),
    ).toBeTruthy();
    expect(alertSpy).not.toHaveBeenCalled();
  });

  it("save() always sends textContent — the old contentType===\"TEXT\" conditional is gone", async () => {
    const l = lesson({ textContent: "old text", hasText: true, isEmpty: false });
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      if (url === "/api/community/courses" && method === "GET") {
        return { ok: true, json: async () => ({ courses: [course([l])] }) } as Response;
      }
      if (url === "/api/community/courses/lessons/lesson-1" && method === "PATCH") {
        const body = JSON.parse(String(init?.body));
        expect(body).toHaveProperty("textContent");
        expect(body.textContent).toBe("new text");
        return { ok: true, json: async () => ({ lesson: { ...l, textContent: "new text" } }) } as Response;
      }
      if (String(url).includes("/api/org/resources?all=1")) {
        return { ok: true, json: async () => ({ resources: [] }) } as Response;
      }
      throw new Error(`Unexpected fetch: ${method} ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    render(<CourseBuilderPage />);

    fireEvent.click(await screen.findByRole("button", { name: "Edit" }));
    const textarea = await screen.findByPlaceholderText(
      "Written lesson content (shown to members alongside any video/PDF)…",
    );
    fireEvent.change(textarea, { target: { value: "new text" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() =>
      expect(
        fetchMock.mock.calls.some(
          ([u, i]) =>
            String(u) === "/api/community/courses/lessons/lesson-1" &&
            (i as RequestInit | undefined)?.method === "PATCH",
        ),
      ).toBe(true),
    );
  });

  /**
   * Visual-verifier nit (round 2): opening the pencil used to swap the whole
   * row for a title/description/text form ONLY — the video/PDF/text slot
   * pills vanished entirely, so a leader editing a lesson couldn't see (or
   * touch) its video/PDF, and an empty lesson lost its "Needs content" cue
   * until they hit Cancel. The pill row (and the badge) must now survive
   * entering edit mode.
   */
  it("keeps the content-slot pills AND the Needs-content badge visible while editing (does not blind the leader to what the lesson contains)", async () => {
    const l = lesson({ pdfPath: "n.pdf", hasPdf: true, isEmpty: false });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({ ok: true, json: async () => ({ courses: [course([l])] }) }) as Response),
    );

    render(<CourseBuilderPage />);

    fireEvent.click(await screen.findByTitle("Edit lesson"));

    // Still editing (title is now an input, not the read-only button)…
    expect(await screen.findByPlaceholderText("Lesson title")).toBeTruthy();
    // …but the pills are still right there.
    expect(screen.getByText("PDF ✓")).toBeTruthy();
    expect(screen.getByText("No video")).toBeTruthy();
    expect(screen.getByText("No text")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Remove PDF" })).toBeTruthy();
  });

  it("keeps the Needs-content badge visible for an empty lesson while editing", async () => {
    const empty = lesson();
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () => ({ ok: true, json: async () => ({ courses: [course([empty])] }) }) as Response,
      ),
    );

    render(<CourseBuilderPage />);

    fireEvent.click(await screen.findByTitle("Edit lesson"));

    expect(await screen.findByPlaceholderText("Lesson title")).toBeTruthy();
    expect(screen.getByText("Needs content")).toBeTruthy();
  });

  /**
   * Visual-verifier nit (round 2): at narrow widths the lesson title used to
   * truncate down to a handful of characters ("Pick your ni…") because it sat
   * in a single fixed row alongside the badge and two 44px action buttons. The
   * title button no longer truncates — it wraps instead.
   */
  it("does not truncate the lesson title (wraps instead, so it reads fully at narrow widths)", async () => {
    const l = lesson({
      title: "A genuinely long lesson title that would previously be crushed down to a few characters",
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({ ok: true, json: async () => ({ courses: [course([l])] }) }) as Response),
    );

    render(<CourseBuilderPage />);

    const titleButton = await screen.findByTitle("Edit lesson");
    expect(titleButton.className).not.toContain("truncate");
    expect(titleButton.className).toContain("break-words");
    expect(titleButton.textContent).toBe(l.title);
  });
});

/**
 * Owner report 2026-08-14: uploading course material in the admin panel's
 * Editor Course tab showed a bare red box reading exactly "Upload failed" —
 * no status, no reason, no next step. These pin the fix at the ONE surface
 * the owner actually saw it on: the rendered text of the red `role="alert"`
 * box (`lib/upload/lesson-upload.ts`'s `UploadError` messages are unit-tested
 * directly in `lib/upload/__tests__/lesson-upload.test.ts` and
 * `multipart-upload.test.ts`; this file proves they actually reach the DOM).
 *
 * All four use a file well under the 16 MB multipart threshold, so the flow
 * never reaches the real `xhrPut`/XHR machinery — only `fetch`, which is
 * already mocked at this layer, same as every other test in this file.
 */
describe("CourseBuilderPage — lesson upload errors report what actually happened", () => {
  function lesson(over: Record<string, unknown> = {}) {
    return {
      id: "lesson-1",
      title: "Ripple Setup Guide",
      description: null,
      videoPath: null,
      pdfPath: null,
      textContent: null,
      durationSec: null,
      resources: null,
      sortOrder: 0,
      hasVideo: false,
      hasPdf: false,
      hasText: false,
      isEmpty: true,
      ...over,
    };
  }
  function course(lessons: ReturnType<typeof lesson>[]) {
    return {
      id: "course-1",
      title: "Onboarding",
      summary: null,
      published: false,
      modules: [
        { id: "mod-1", title: "Getting Started", summary: null, sortOrder: 0, lessons },
      ],
    };
  }
  const smallFile = () => new File(["x"], "clip.mp4", { type: "video/mp4" });

  async function pickVideo() {
    const input = (await screen.findByTestId("lesson-video-input")) as HTMLInputElement;
    fireEvent.change(input, { target: { files: [smallFile()] } });
  }

  it("a 403 refusal (the admin-platform-scope path) renders as an access problem, not a generic failure", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/community/courses") {
        return { ok: true, json: async () => ({ courses: [course([lesson()])] }) } as Response;
      }
      if (url.includes("/api/org/resources")) {
        return { ok: true, json: async () => ({ resources: [] }) } as Response;
      }
      if (url === "/api/community/courses/lessons/lesson-1/upload-url") {
        return {
          ok: false,
          status: 403,
          json: async () => ({ error: "Forbidden" }),
        } as Response;
      }
      throw new Error(`Unexpected fetch: ${init?.method ?? "GET"} ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    render(<CourseBuilderPage />);
    await pickVideo();

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toMatch(/403/);
    expect(alert.textContent).toMatch(/access/i);
    expect(alert.textContent).not.toBe("Upload failed");
  });

  it("the presign call failing reports the SERVER's own status and message, not a generic one", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/community/courses") {
        return { ok: true, json: async () => ({ courses: [course([lesson()])] }) } as Response;
      }
      if (url.includes("/api/org/resources")) {
        return { ok: true, json: async () => ({ resources: [] }) } as Response;
      }
      if (url === "/api/community/courses/lessons/lesson-1/upload-url") {
        return {
          ok: false,
          status: 503,
          json: async () => ({ error: "S3 credentials missing or empty" }),
        } as Response;
      }
      throw new Error(`Unexpected fetch: ${init?.method ?? "GET"} ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    render(<CourseBuilderPage />);
    await pickVideo();

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toMatch(/503/);
    expect(alert.textContent).toContain("S3 credentials missing or empty");
    expect(alert.textContent).not.toBe("Upload failed");
  });

  it("a file over the cap reports the server's real limit, not a generic failure", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/community/courses") {
        return { ok: true, json: async () => ({ courses: [course([lesson()])] }) } as Response;
      }
      if (url.includes("/api/org/resources")) {
        return { ok: true, json: async () => ({ resources: [] }) } as Response;
      }
      if (url === "/api/community/courses/lessons/lesson-1/upload-url") {
        return {
          ok: false,
          status: 413,
          json: async () => ({ error: "Video exceeds the 5 GB limit" }),
        } as Response;
      }
      throw new Error(`Unexpected fetch: ${init?.method ?? "GET"} ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    render(<CourseBuilderPage />);
    await pickVideo();

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("5 GB");
  });

  it("cancelling the upload never renders a red alert box", async () => {
    // The presign call never resolves on its own — it settles only when the
    // signal aborts, giving the test a window to click Cancel while the
    // upload is genuinely still "in flight".
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/community/courses") {
        return { ok: true, json: async () => ({ courses: [course([lesson()])] }) } as Response;
      }
      if (url.includes("/api/org/resources")) {
        return { ok: true, json: async () => ({ resources: [] }) } as Response;
      }
      if (url === "/api/community/courses/lessons/lesson-1/upload-url") {
        const signal = init?.signal;
        return new Promise<Response>((_resolve, reject) => {
          signal?.addEventListener("abort", () =>
            reject(new DOMException("The user aborted a request.", "AbortError")),
          );
        });
      }
      throw new Error(`Unexpected fetch: ${init?.method ?? "GET"} ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    render(<CourseBuilderPage />);
    await pickVideo();

    const cancelBtn = await screen.findByRole("button", { name: /cancel video upload/i });
    fireEvent.click(cancelBtn);

    // Give the rejected promise a tick to be handled, then confirm no error
    // box appeared — a cancel is the user getting what they asked for.
    await waitFor(() => expect(screen.queryByTestId("lesson-video-input")).toBeTruthy());
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
