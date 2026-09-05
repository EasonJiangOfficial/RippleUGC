// @vitest-environment jsdom
/**
 * Admin → Creator Roadmap: the two things stage 2 added, and the trap in each.
 *
 * ═══ 1. THE PICKER NOW SEES EVERY ORG'S LIBRARY ═════════════════════════════
 *
 * Owner, 2026-09-04: *"There are already courses, like the course 'Feature
 * Build Out for Organizations'. Repurpose that for Ripple onboarding in
 * general."* Repurposing one means FINDING it, so the picker reads
 * `/api/community/courses?scope=all` — every org, not just Ripple's.
 *
 * ⚠️ AND A LESSON IT FINDS THERE IS NOT USABLE YET. `resolveCreatorStepMedia`
 * scopes by the platform org and renders anything else as NO material at all —
 * silently. So a foreign lesson that could be SELECTED would attach a video
 * that a creator never sees and nobody would find out until someone opened the
 * step. It is listed and DISABLED, and the adopt action is what makes it real.
 *
 * ═══ 2. "VIDEO REQUIRED" IS STORED INVERTED, ON PURPOSE ═════════════════════
 *
 * Owner: *"Make it mandatory for them to watch it."* Required is therefore the
 * DEFAULT, and only the exception is written — as `optionalVideoSteps`, the
 * same "store only the meaningful value" convention `optional` and `hidden`
 * use. So an untouched deployment stores nothing and every attached video is
 * homework. Leaving the toggle on must write NOTHING; turning it off must write
 * the step id.
 */
import React, { createElement, type ReactNode } from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, cleanup } from "@testing-library/react";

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

async function openAccountsPicker() {
  render(<AdminCreatorRoadmapTab />);
  await screen.findByTestId("creator-roadmap-row-accounts");
  fireEvent.click(screen.getByText("Connect your accounts"));
  fireEvent.click(await screen.findByRole("button", { name: /from ripple's library/i }));
  return (await screen.findByTestId("creator-roadmap-accounts-lessonId")) as HTMLSelectElement;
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

  it("lists a lesson from another org's course, and refuses to let it be picked", async () => {
    mockReads();
    const select = await openAccountsPicker();
    const options = Array.from(select.querySelectorAll("option"));

    const ours = options.find((o) => o.value === "clx-ours");
    const theirs = options.find((o) => o.value === "clx-theirs");

    // Listed: an admin has to be able to SEE the course they are about to adopt.
    expect(theirs).toBeTruthy();
    expect(theirs?.textContent).toContain("Acme Corp");
    // Not attachable: `resolveCreatorStepMedia` would render it as no material.
    expect(theirs?.disabled).toBe(true);
    expect(ours?.disabled).toBe(false);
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

describe("an attached video is homework unless the admin says otherwise", () => {
  it("shows no toggle at all until something is attached", async () => {
    mockReads();
    render(<AdminCreatorRoadmapTab />);
    await screen.findByTestId("creator-roadmap-row-accounts");
    fireEvent.click(screen.getByText("Connect your accounts"));
    await screen.findByRole("button", { name: /from ripple's library/i });
    expect(screen.queryByTestId("creator-roadmap-accounts-video-required")).toBeNull();
  });

  it("defaults to required, and leaving it on writes NOTHING to the blob", async () => {
    mockReads({ steps: { accounts: { lessonId: "clx-ours" } } });
    render(<AdminCreatorRoadmapTab />);
    await screen.findByTestId("creator-roadmap-row-accounts");
    fireEvent.click(screen.getByText("Connect your accounts"));

    const box = (await screen.findByTestId(
      "creator-roadmap-accounts-video-required",
    )) as HTMLInputElement;
    expect(box.checked).toBe(true);

    // Something else has to change for the save button to be live at all.
    fireEvent.change(screen.getByTestId("creator-roadmap-accounts-title"), {
      target: { value: "Connect your accounts now" },
    });
    fireEvent.click(screen.getByRole("button", { name: /save roadmap/i }));

    await waitFor(() => expect(patchBodies()).toHaveLength(1));
    expect(patchBodies()[0].creatorRoadmapOverrides).not.toHaveProperty("optionalVideoSteps");
  });

  it("turning it off writes the step id, and turning it back on removes it again", async () => {
    mockReads({ steps: { accounts: { lessonId: "clx-ours" } } });
    render(<AdminCreatorRoadmapTab />);
    await screen.findByTestId("creator-roadmap-row-accounts");
    fireEvent.click(screen.getByText("Connect your accounts"));

    const box = (await screen.findByTestId(
      "creator-roadmap-accounts-video-required",
    )) as HTMLInputElement;
    fireEvent.click(box);
    expect(box.checked).toBe(false);

    fireEvent.click(screen.getByRole("button", { name: /save roadmap/i }));
    await waitFor(() => expect(patchBodies()).toHaveLength(1));
    expect(
      (patchBodies()[0].creatorRoadmapOverrides as { optionalVideoSteps?: string[] })
        .optionalVideoSteps,
    ).toEqual(["accounts"]);

    // Back on, and the key is GONE rather than left as an empty array — an
    // empty list is residue that makes an untouched deployment look edited.
    fireEvent.click(box);
    expect(box.checked).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: /save roadmap/i }));
    await waitFor(() => expect(patchBodies()).toHaveLength(2));
    expect(patchBodies()[1].creatorRoadmapOverrides).not.toHaveProperty("optionalVideoSteps");
  });
});
