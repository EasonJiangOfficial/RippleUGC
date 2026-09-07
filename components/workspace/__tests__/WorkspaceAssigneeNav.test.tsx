// @vitest-environment jsdom
/**
 * WorkspaceAssigneeNav — the `shouldShow` gate (owner's second screenshot:
 * "same with this in the nav bar" — the sidebar's "YOUR STUDENTS" / "None
 * assigned" block has the identical org-membership bug as the dashboard
 * card).
 *
 * `shouldShow` is evaluated against the SAME `listEndpoint` response the row
 * list already comes from (no second fetch), and the block must render
 * NOTHING — not "None assigned" — until the gate is confirmed true.
 */
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, waitFor, cleanup } from "@testing-library/react";

vi.mock("next/navigation", () => ({
  usePathname: () => "/editor/dashboard",
}));

import { WorkspaceAssigneeNav } from "@/components/workspace/WorkspaceAssigneeNav";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function stubFetch(json: unknown) {
  vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, json: async () => json })));
}

describe("WorkspaceAssigneeNav", () => {
  it("shows the section, headed 'Assigned clients', when shouldShow resolves true", async () => {
    stubFetch({ students: [{ id: "s1", name: "Sam", email: "sam@x.com" }], hasOrgRelationship: true });

    render(
      <WorkspaceAssigneeNav
        sectionLabel="Assigned clients"
        listEndpoint="/api/editor/videos"
        responseKey="students"
        hrefFor={(id) => `/editor/${id}`}
        shouldShow={(json) => json.hasOrgRelationship === true}
      />,
    );

    await waitFor(() => expect(screen.getByText("Sam")).toBeInTheDocument());
    expect(screen.getByText("Assigned clients")).toBeInTheDocument();
    expect(screen.queryByText("Your students")).toBeNull();
  });

  it("renders nothing — not 'None assigned' — when shouldShow resolves false", async () => {
    stubFetch({ students: [], hasOrgRelationship: false });

    const { container } = render(
      <WorkspaceAssigneeNav
        sectionLabel="Assigned clients"
        listEndpoint="/api/editor/videos"
        responseKey="students"
        hrefFor={(id) => `/editor/${id}`}
        shouldShow={(json) => json.hasOrgRelationship === true}
      />,
    );

    await waitFor(() => expect(fetch).toHaveBeenCalled());
    // Give the resolved gate a tick to apply.
    await waitFor(() => expect(container.firstChild).toBeNull());
    expect(screen.queryByText("Assigned clients")).toBeNull();
    expect(screen.queryByText("None assigned")).toBeNull();
    expect(screen.queryByText("Your students")).toBeNull();
  });

  it("renders immediately with no gate (backward-compatible — VA/other callers unaffected)", () => {
    stubFetch({ students: [] });

    render(
      <WorkspaceAssigneeNav
        sectionLabel="Your creators"
        listEndpoint="/api/va/creators"
        responseKey="students"
        hrefFor={(id) => `/va/${id}`}
      />,
    );

    expect(screen.getByText("Your creators")).toBeInTheDocument();
  });
});
