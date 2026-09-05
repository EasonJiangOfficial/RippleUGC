// @vitest-environment jsdom
/**
 * Admin → Creator Roadmap: the WRITE is only as trustworthy as the READ.
 *
 * The tab replaces the stored override blob WHOLE, because that is the only
 * way "reset this field" can be expressed at all (an absent key IS the reset;
 * a server-side deep merge would make deletion unexpressible). That semantic
 * is kept. What it costs is a duty this file pins:
 *
 *   A whole-blob write is a lie unless the blob it replaces was actually read.
 *
 * Two ways the read can fail to be real, and both used to end in silent data
 * loss:
 *
 *   1. The GET failed. The form fell back to the CODE DEFAULTS and rendered
 *      them in editable inputs — indistinguishable from "nothing has ever been
 *      saved". An admin who changed one title then saved wrote a blob built
 *      from defaults and destroyed every override already stored.
 *   2. The GET succeeded but is now STALE — a second admin, or the same admin
 *      with an old tab. The later save replaced the earlier one wholesale.
 *
 * The rule these tests hold: when the saved state is unknown or out of date,
 * REFUSE and say so. Never present a fallback as if it were saved data.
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

/** A stored blob an admin has already saved — the thing that must not vanish. */
const STORED = {
  steps: { campaign: { title: "Kick off your first campaign" } },
  order: ["publish", "discord", "campaign", "partner-call", "accounts", "plan"],
};

function okGet(body: unknown) {
  return { ok: true, status: 200, json: async () => body };
}

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

/** Every PATCH the component issued, as parsed bodies. */
function patchBodies(): Array<Record<string, unknown>> {
  return fetchMock.mock.calls
    .filter((c) => (c[1] as RequestInit | undefined)?.method === "PATCH")
    .map((c) => JSON.parse(String((c[1] as RequestInit).body)));
}

describe("a failed read can never become a write", () => {
  it("a 500 on GET refuses the editor instead of showing the code defaults", async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 500, json: async () => ({}) });
    render(<AdminCreatorRoadmapTab />);

    await screen.findByText(/could not be loaded/i);
    // THE TRAP: an editable form full of code defaults is indistinguishable
    // from "nothing is saved". It must not be offered at all.
    expect(screen.queryByTestId("creator-roadmap-row-campaign")).toBeNull();
    expect(screen.queryByRole("button", { name: /save roadmap/i })).toBeNull();
    expect(patchBodies()).toHaveLength(0);
  });

  it("a network error on GET refuses the same way", async () => {
    fetchMock.mockRejectedValue(new Error("network down"));
    render(<AdminCreatorRoadmapTab />);

    await screen.findByText(/could not be loaded/i);
    expect(screen.queryByTestId("creator-roadmap-row-campaign")).toBeNull();
    expect(screen.queryByRole("button", { name: /save roadmap/i })).toBeNull();
  });

  it("a 200 whose body has no roadmap field is a FAILED read, not an empty one", async () => {
    // An app deployed ahead of its migration answers 200 with the column
    // missing from the row. Treating that as "no overrides" is precisely the
    // fallback-looks-like-data trap, so it must refuse too.
    fetchMock.mockResolvedValue(okGet({ maintenanceMode: false }));
    render(<AdminCreatorRoadmapTab />);

    await screen.findByText(/could not be loaded/i);
    expect(screen.queryByRole("button", { name: /save roadmap/i })).toBeNull();
  });

  it("retry recovers, and the editor then shows the SAVED copy, not the defaults", async () => {
    fetchMock.mockResolvedValueOnce({ ok: false, status: 503, json: async () => ({}) });
    render(<AdminCreatorRoadmapTab />);
    await screen.findByText(/could not be loaded/i);

    fetchMock.mockResolvedValueOnce(okGet({ creatorRoadmapOverrides: STORED }));
    fireEvent.click(screen.getByRole("button", { name: /try again/i }));

    await screen.findByTestId("creator-roadmap-row-campaign");
    expect(screen.getByText("Kick off your first campaign")).toBeTruthy();
  });
});

describe("the gating editor shows the consequence before it is saved", () => {
  async function renderLoaded(overrides: unknown = {}) {
    fetchMock.mockResolvedValueOnce(okGet({ creatorRoadmapOverrides: overrides }));
    render(<AdminCreatorRoadmapTab />);
    await screen.findByTestId("creator-roadmap-row-campaign");
  }

  it("shows the exact sentence a blocked creator reads", async () => {
    await renderLoaded();
    // /finances is gated on "accounts" by the code table.
    const row = screen.getByTestId("creator-roadmap-gate-/finances");
    expect(row.textContent).toContain("Locked: Connect your accounts to unlock");
  });

  it("says so plainly when a feature is open to everyone", async () => {
    await renderLoaded({ navRules: { "/finances": [] } });
    const row = screen.getByTestId("creator-roadmap-gate-/finances");
    expect(row.textContent).toContain("Open to every creator");
  });

  it("refuses a trap in the form, before any request is made", async () => {
    await renderLoaded();
    // Gate the accounts modal on the accounts step itself: the step's own
    // destination, so nobody could ever complete it.
    fireEvent.click(
      screen.getByRole("checkbox", { name: "Gate Connect accounts panel behind accounts" }),
    );
    await screen.findByTestId("creator-roadmap-gate-violations");
    expect(
      (screen.getByRole("button", { name: /save roadmap/i }) as HTMLButtonElement).disabled,
    ).toBe(true);
    expect(patchBodies()).toHaveLength(0);
  });

  it("names the escape hatches it will never let you gate", async () => {
    await renderLoaded();
    expect(screen.getByText(/can never be locked/i).textContent).toContain("/settings");
  });
});

describe("a save carries the baseline it read, so a stale write is detectable", () => {
  async function renderLoaded() {
    fetchMock.mockResolvedValueOnce(okGet({ creatorRoadmapOverrides: STORED }));
    render(<AdminCreatorRoadmapTab />);
    await screen.findByTestId("creator-roadmap-row-campaign");
  }

  it("sends the blob it read alongside the blob it wants stored", async () => {
    await renderLoaded();
    // Named by the SHOWN title, so this also pins that the move controls are
    // labelled with what the admin sees rather than the code default.
    fireEvent.click(
      screen.getByRole("button", { name: "Move Kick off your first campaign up" }),
    );
    fetchMock.mockResolvedValueOnce(okGet({ creatorRoadmapOverrides: STORED }));
    fireEvent.click(screen.getByRole("button", { name: /save roadmap/i }));

    await waitFor(() => expect(patchBodies()).toHaveLength(1));
    const body = patchBodies()[0];
    // Without this the server cannot tell a first-write from an overwrite of
    // someone else's work.
    expect(body.creatorRoadmapOverridesBaseline).toEqual(STORED);
    expect(body.creatorRoadmapOverrides).toBeDefined();
  });

  it("a 409 tells the admin their edit was NOT saved and keeps their draft", async () => {
    await renderLoaded();
    // Named by the SHOWN title, so this also pins that the move controls are
    // labelled with what the admin sees rather than the code default.
    fireEvent.click(
      screen.getByRole("button", { name: "Move Kick off your first campaign up" }),
    );
    fetchMock.mockResolvedValueOnce({
      ok: false,
      status: 409,
      json: async () => ({ error: "stale" }),
    });
    fireEvent.click(screen.getByRole("button", { name: /save roadmap/i }));

    // Legible, not silent, and not a lie about having saved.
    await screen.findByText(/changed the roadmap|not saved/i);
    // The draft survives so the admin can reload and re-apply rather than
    // losing what they typed.
    expect(screen.getByTestId("creator-roadmap-row-campaign")).toBeTruthy();
  });
});

describe("the Material picker attaches a lesson without taking the editor down", () => {
  const COURSES = {
    courses: [
      {
        title: "Creator setup",
        modules: [
          {
            title: "Accounts",
            lessons: [
              {
                id: "clx-lesson-1",
                title: "How to connect Instagram",
                hasVideo: true,
                hasPdf: true,
                hasText: false,
                isEmpty: false,
                resources: [{ label: "Meta docs", url: "https://developers.facebook.com" }],
                orgResources: [],
              },
            ],
          },
        ],
      },
    ],
  };

  function mockReads(overrides: unknown = {}) {
    fetchMock.mockImplementation((url: RequestInfo | URL) => {
      const href = String(url);
      if (href.includes("/api/community/courses")) {
        return Promise.resolve(okGet(COURSES));
      }
      return Promise.resolve(okGet({ creatorRoadmapOverrides: overrides }));
    });
  }

  it("a courses outage leaves the copy editor working", async () => {
    fetchMock.mockImplementation((url: RequestInfo | URL) => {
      const href = String(url);
      if (href.includes("/api/community/courses")) {
        return Promise.resolve({ ok: false, status: 500, json: async () => ({}) });
      }
      return Promise.resolve(okGet({ creatorRoadmapOverrides: {} }));
    });
    render(<AdminCreatorRoadmapTab />);
    await screen.findByTestId("creator-roadmap-row-campaign");
    // Production's copy for this step is "Set up your UGC deal" (V2 said "Set
    // up your deal"); lib/creator/onboarding-roadmap-shared.ts is the source.
    fireEvent.click(screen.getByText("Set up your UGC deal"));
    expect(
      await screen.findByText(/library could not be loaded/i),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: /save roadmap/i })).toBeTruthy();
  });

  it("picking a lesson puts lessonIds in the save blob", async () => {
    mockReads();
    render(<AdminCreatorRoadmapTab />);
    await screen.findByTestId("creator-roadmap-row-campaign");
    fireEvent.click(screen.getByText("Connect your accounts"));
    // Reusing library material is still here, but DEMOTED behind a disclosure:
    // uploading straight onto the step is the primary action now.
    fireEvent.click(await screen.findByRole("button", { name: /from ripple's library/i }));
    const select = await screen.findByTestId("creator-roadmap-accounts-lessonId");
    fireEvent.change(select, { target: { value: "clx-lesson-1" } });

    fetchMock.mockImplementationOnce(() =>
      Promise.resolve(okGet({ creatorRoadmapOverrides: {} })),
    );
    fireEvent.click(screen.getByRole("button", { name: /save roadmap/i }));

    await waitFor(() => expect(patchBodies()).toHaveLength(1));
    const body = patchBodies()[0];
    // ⛳ `lessonIds`, NOT `lessonId` (2026-09-05). A step carries an ORDERED
    // LIST since the owner asked for two videos on one row, and the picker
    // APPENDS to it — so a one-video step is a one-element list.
    expect(
      (body.creatorRoadmapOverrides as { steps: { accounts: { lessonIds: string[] } } }).steps
        .accounts.lessonIds,
    ).toEqual(["clx-lesson-1"]);
  });

  it("spells out what the attached lesson carries on the collapsed row", async () => {
    mockReads({ steps: { accounts: { lessonId: "clx-lesson-1" } } });
    render(<AdminCreatorRoadmapTab />);
    const row = await screen.findByTestId("creator-roadmap-row-accounts");
    expect(row.textContent).toMatch(/Video/);
    expect(row.textContent).toMatch(/PDF/);
    expect(row.textContent).toMatch(/link/i);
  });
});
