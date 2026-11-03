// @vitest-environment jsdom
/**
 * Admin → Creator Roadmap: adopting a foreign course, and the one Welcome video.
 *
 * ═══ 1. THE LIBRARY STILL SEES EVERY ORG ════════════════════════════════════
 *
 * Owner, 2026-09-04: *"There are already courses, like the course 'Feature
 * Build Out for Organizations'. Repurpose that for Ripple onboarding in
 * general."* Repurposing one means FINDING it, so the tab reads
 * `/api/community/courses?scope=all` — every org, not just Ripple's. A foreign
 * lesson is listed DISABLED on the Welcome picker; adopt is what makes it real.
 *
 * ═══ 2. ONE WELCOME VIDEO, NOT PER-STEP ═════════════════════════════════════
 *
 * Owner, 2026-09-16: *"replace all the entire onboarding vids with just this
 * video"*. The per-step lesson picker and "Video required" toggle are gone.
 * `welcomeLessonId` is the only field that names a video. Clearing it removes
 * the field rather than storing an empty string.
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

import AdminCreatorRoadmapTab from "@/app/admin/components/AdminCreatorRoadmapTab";
import { openOptions, pickOption, selectedText } from "@/__tests__/helpers/select-field";

const fetchMock = vi.fn();

function okGet(body: unknown) {
  return { ok: true, status: 200, json: async () => body };
}

/** One lesson in Ripple's own library, one in somebody else's. */
const COURSES = {
  courses: [
    {
      id: "course-ripple",
      title: "Creator roadmap material",
      orgName: "Ripple",
      isPlatformOrg: true,
      modules: [
        {
          title: "Roadmap steps",
          lessons: [
            {
              id: "clx-ours",
              title: "Connecting your accounts to UGC deals",
              hasVideo: true,
              isEmpty: false,
              resources: [],
              orgResources: [],
            },
            {
              id: "clx-ours-2",
              title: "A second welcome cut",
              hasVideo: true,
              isEmpty: false,
              resources: [],
              orgResources: [],
            },
          ],
        },
      ],
    },
    {
      id: "course-foreign",
      title: "Feature Build Out for Organizations",
      orgName: "Acme Corp",
      isPlatformOrg: false,
      modules: [
        {
          title: "Walkthroughs",
          lessons: [
            {
              id: "clx-theirs",
              title: "Joining the Ripple Discord",
              hasVideo: true,
              isEmpty: false,
              resources: [],
              orgResources: [],
            },
          ],
        },
      ],
    },
  ],
};

function mockReads(overrides: unknown = {}) {
  fetchMock.mockImplementation((url: RequestInfo | URL, init?: RequestInit) => {
    const href = String(url);
    if (href.includes("/api/community/courses")) return Promise.resolve(okGet(COURSES));
    if (href.includes("/adopt-course")) {
      return Promise.resolve(okGet({ course: { id: "course-foreign" }, alreadyAdopted: false }));
    }
    // Echo the blob back, as the real route does: the tab adopts the SERVER's
    // value as its new baseline, so a mock that always answers `{}` makes the
    // next edit look like no change at all and no second save is ever sent.
    if (init?.method === "PATCH") {
      const sent = JSON.parse(String(init.body)) as Record<string, unknown>;
      return Promise.resolve(okGet({ creatorRoadmapOverrides: sent.creatorRoadmapOverrides }));
    }
    return Promise.resolve(okGet({ creatorRoadmapOverrides: overrides }));
  });
}

/** Every PATCH the component issued, as parsed bodies. */
function patchBodies(): Array<Record<string, unknown>> {
  return fetchMock.mock.calls
    .filter((c) => (c[1] as RequestInit | undefined)?.method === "PATCH")
    .map((c) => JSON.parse(String((c[1] as RequestInit).body)));
}

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function openWelcomePicker() {
  render(<AdminCreatorRoadmapTab />);
  const section = await screen.findByTestId("creator-roadmap-welcome");
  fireEvent.click(within(section).getByRole("button", { name: /from ripple's library/i }));
  // Owner 2026-10-29: the picker is the app's SelectField; the testid is on its trigger.
  return await screen.findByTestId("creator-roadmap-welcome-lessonId");
}

describe("the picker reaches every library, but only Ripple's is attachable", () => {
  it("reads the whole platform, not just the platform org", async () => {
    mockReads();
    render(<AdminCreatorRoadmapTab />);
    await screen.findByTestId("creator-roadmap-row-accounts");
    await waitFor(() =>
      expect(
        fetchMock.mock.calls.some((c) => String(c[0]).includes("/api/community/courses?scope=all")),
      ).toBe(true),
    );
  });

  it("offers to adopt the foreign course, and sends its id", async () => {
    mockReads();
    render(<AdminCreatorRoadmapTab />);
    await screen.findByTestId("creator-roadmap-adopt");
    // Ripple's own course is not offered — there is nothing to move.
    expect(screen.queryByText("Creator roadmap material")).toBeNull();
    expect(screen.getByText("Feature Build Out for Organizations")).toBeTruthy();

    fireEvent.click(
      screen.getByRole("button", { name: /adopt as the ripple onboarding course/i }),
    );

    await waitFor(() => {
      const call = fetchMock.mock.calls.find((c) => String(c[0]).includes("/adopt-course"));
      expect(call).toBeTruthy();
      expect((call![1] as RequestInit).method).toBe("POST");
      expect(JSON.parse(String((call![1] as RequestInit).body))).toEqual({
        courseId: "course-foreign",
      });
    });
  });

  it("warns that the move is one-way and that borrowed library files are dropped", async () => {
    // The route has no undo — a second adopt moves a SECOND course, it does not
    // give the first back — and it detaches the origin org's OrgResource joins
    // so Ripple never signs a customer's private PDF into a creator roadmap.
    // The admin reads both facts before clicking, or neither is true for them.
    mockReads();
    render(<AdminCreatorRoadmapTab />);
    const card = await screen.findByTestId("creator-roadmap-adopt");
    expect(card.textContent).toContain("There is no way to give it back");
    expect(card.textContent).toContain("resource library are unattached");
  });

  it("says nothing about adopting when every course is already Ripple's", async () => {
    fetchMock.mockImplementation((url: RequestInfo | URL) => {
      const href = String(url);
      if (href.includes("/api/community/courses")) {
        return Promise.resolve(okGet({ courses: [COURSES.courses[0]] }));
      }
      return Promise.resolve(okGet({ creatorRoadmapOverrides: {} }));
    });
    render(<AdminCreatorRoadmapTab />);
    await screen.findByTestId("creator-roadmap-row-accounts");
    await waitFor(() => expect(screen.queryByTestId("creator-roadmap-adopt")).toBeNull());
  });
});

describe("the one Welcome video section", () => {
  it("renders", async () => {
    mockReads();
    render(<AdminCreatorRoadmapTab />);
    const section = await screen.findByTestId("creator-roadmap-welcome");
    expect(section.textContent).toMatch(/Welcome video/);
  });

  it("attaching a platform-org lesson writes welcomeLessonId; the last pick wins", async () => {
    mockReads();
    const select = await openWelcomePicker();
    await pickOption(select, /Connecting your accounts to UGC deals/);
    await screen.findByTestId("creator-roadmap-welcome-lesson-0");
    // An ADD picker: it snaps back to its placeholder after each pick.
    expect(selectedText(screen.getByTestId("creator-roadmap-welcome-lessonId"))).toBe("Add a video…");
    await pickOption(screen.getByTestId("creator-roadmap-welcome-lessonId"), /A second welcome cut/);
    expect(selectedText(screen.getByTestId("creator-roadmap-welcome-lessonId"))).toBe("Add a video…");

    await waitFor(() => {
      const bodies = patchBodies();
      expect(bodies.length).toBeGreaterThanOrEqual(1);
      expect(
        (bodies[bodies.length - 1].creatorRoadmapOverrides as { welcomeLessonId?: string })
          .welcomeLessonId,
      ).toBe("clx-ours-2");
    });
    expect(
      (screen.getByRole("button", { name: /save roadmap/i }) as HTMLButtonElement).disabled,
    ).toBe(true);
  });

  it("clearing it removes the field rather than storing an empty string", async () => {
    mockReads({ welcomeLessonId: "clx-ours" });
    render(<AdminCreatorRoadmapTab />);
    const section = await screen.findByTestId("creator-roadmap-welcome");
    await screen.findByTestId("creator-roadmap-welcome-lessons");
    fireEvent.click(
      within(section).getByRole("button", {
        name: /Remove Connecting your accounts to UGC deals from this step/i,
      }),
    );

    await waitFor(() => expect(patchBodies().length).toBeGreaterThanOrEqual(1));
    const last = patchBodies()[patchBodies().length - 1];
    expect(last.creatorRoadmapOverrides).not.toHaveProperty("welcomeLessonId");
    expect(
      (last.creatorRoadmapOverrides as { welcomeLessonId?: string }).welcomeLessonId,
    ).not.toBe("");
  });

  it("lists a lesson from another org, and refuses to let it be picked", async () => {
    mockReads();
    const select = await openWelcomePicker();
    const options = openOptions(select);

    const ours = options.find((o) => o.textContent?.includes("Connecting your accounts to UGC deals"));
    const theirs = options.find((o) => o.textContent?.includes("Joining the Ripple Discord"));

    // Listed: an admin has to be able to SEE the course they are about to adopt.
    expect(theirs).toBeTruthy();
    expect(theirs?.textContent).toContain("Acme Corp");
    expect(theirs?.getAttribute("aria-disabled")).toBe("true");
    expect(ours?.getAttribute("aria-disabled")).not.toBe("true");
    // Under its own "Adopt the course first" group label.
    expect(screen.getByText("Adopt the course first")).toBeInTheDocument();
  });
});
