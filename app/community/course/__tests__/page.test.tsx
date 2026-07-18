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
      await screen.findByText(/No courses yet — create your first one above\./),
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
