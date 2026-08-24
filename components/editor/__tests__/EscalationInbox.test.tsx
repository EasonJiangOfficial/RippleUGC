// @vitest-environment jsdom
/**
 * `components/editor/EscalationInbox.tsx` — the triage list, both lanes.
 *
 * Pinned here:
 *  - the ORG lane reads /api/org/escalations and PATCHes the org route (with
 *    its orgKind), the ADMIN lane reads /api/admin/edit-escalations and PATCHes
 *    the admin route. Crossing the two would either 403 an org or hand an org
 *    a button on Ripple's queue;
 *  - a `brandId: null` row is LABELLED as Ripple's, in the only queue that can
 *    see it. That row exists precisely because it has no org inbox;
 *  - a closed row offers REOPEN, never a second Resolve. Status is a stored
 *    column, so a row leaves the list only because a human moved it;
 *  - the empty state says so, instead of rendering a blank card.
 */
import React from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";

/**
 * framer-motion stubbed to inert DOM tags.
 *
 * ⚠️ The per-tag component is CACHED. A Proxy that mints a fresh function on
 * every `motion.div` access hands React a NEW component type each render, so
 * React unmounts and remounts the whole card — every node captured before that
 * point is detached, and a `fireEvent.click` on it silently does nothing.
 */
vi.mock("framer-motion", () => {
  const cache = new Map<string, React.ComponentType<Record<string, unknown>>>();
  return {
    motion: new Proxy(
      {},
      {
        get: (_t, tag: string) => {
          const hit = cache.get(tag);
          if (hit) return hit;
          const Component = ({
            children,
            ...rest
          }: {
            children?: React.ReactNode;
            [k: string]: unknown;
          }) => {
            const {
              initial: _i,
              animate: _a,
              transition: _tr,
              whileHover: _wh,
              whileTap: _wt,
              exit: _e,
              ...dom
            } = rest as Record<string, unknown>;
            return React.createElement(tag, dom, children);
          };
          cache.set(tag, Component as React.ComponentType<Record<string, unknown>>);
          return Component;
        },
      },
    ),
  };
});

vi.mock("@/components/shadcn/ripple-loader", () => ({
  RippleLoader: () => React.createElement("span", { "data-testid": "loader" }),
}));

import { EscalationInbox } from "@/components/editor/EscalationInbox";

function escalation(over: Record<string, unknown> = {}) {
  return {
    id: "esc-1",
    scheduledPostId: "post-1",
    brandId: "brand-1",
    reason: "CLAIM_TIMEOUT",
    status: "OPEN",
    revisionNumber: 2,
    raisedByUserId: null,
    note: "Nobody claimed it for three days.",
    createdAt: new Date(Date.now() - 2 * 86_400_000).toISOString(),
    resolvedAt: null,
    resolutionNote: null,
    post: {
      id: "post-1",
      scheduledAt: new Date().toISOString(),
      creativePhase: "EDITING",
      editorState: "NOT_STARTED",
      user: { id: "u1", name: "Ada Lovelace", email: "ada@example.com" },
    },
    ...over,
  };
}

const EMPTY_COUNTS = { OPEN: 0, IN_PROGRESS: 0, RESOLVED: 0, DISMISSED: 0 };

let fetchMock: ReturnType<typeof vi.fn>;

function respond(body: unknown) {
  return Promise.resolve({ ok: true, json: () => Promise.resolve(body) });
}

beforeEach(() => {
  fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("the org lane", () => {
  it("reads the org route with its orgKind and the default OPEN filter", async () => {
    fetchMock.mockImplementation(() =>
      respond({ escalations: [escalation()], counts: { ...EMPTY_COUNTS, OPEN: 1 } }),
    );

    render(<EscalationInbox variant="org" orgKind="brand" />);

    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/org/escalations?orgKind=brand&status=OPEN",
      ),
    );
    expect(await screen.findByText("Nobody picked this up")).toBeTruthy();
    expect(screen.getByText(/Ada Lovelace/)).toBeTruthy();
    expect(screen.getByText(/round 2/)).toBeTruthy();
  });

  it("PATCHes the org route, carrying the orgKind, then reloads", async () => {
    fetchMock.mockImplementation((url: string, init?: RequestInit) => {
      if (init?.method === "PATCH") return respond({ escalation: escalation() });
      return respond({ escalations: [escalation()], counts: EMPTY_COUNTS });
    });

    render(<EscalationInbox variant="org" orgKind="community" />);
    fireEvent.click(await screen.findByRole("button", { name: "Resolve" }));

    await waitFor(() => {
      const patch = fetchMock.mock.calls.find(
        (c) => (c[1] as RequestInit | undefined)?.method === "PATCH",
      );
      expect(patch?.[0]).toBe("/api/org/escalations/esc-1?orgKind=community");
      expect(JSON.parse(String((patch?.[1] as RequestInit).body))).toEqual({
        status: "RESOLVED",
      });
    });

    // The list is re-read after the write, so the tab counts cannot go stale.
    await waitFor(() => expect(fetchMock.mock.calls.length).toBeGreaterThan(2));
  });

  it("never labels an org row as Ripple's queue", async () => {
    fetchMock.mockImplementation(() =>
      respond({ escalations: [escalation()], counts: EMPTY_COUNTS }),
    );
    render(<EscalationInbox variant="org" orgKind="brand" />);
    await screen.findByTestId("escalation-row");
    expect(screen.queryByTestId("escalation-platform-badge")).toBeNull();
  });
});

describe("the admin lane", () => {
  it("reads the admin route and marks the brandId-null row as Ripple's", async () => {
    fetchMock.mockImplementation(() =>
      respond({
        escalations: [
          escalation({ id: "esc-2", brandId: null, reason: "EDITOR_BLOCKED" }),
        ],
        counts: { ...EMPTY_COUNTS, OPEN: 1 },
      }),
    );

    render(<EscalationInbox variant="admin" />);

    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/admin/edit-escalations?status=OPEN",
      ),
    );
    // A null brand is a ROUTE, not a gap: this is the only queue that shows it.
    expect(await screen.findByTestId("escalation-platform-badge")).toBeTruthy();
    expect(screen.getByText("The editor is stuck")).toBeTruthy();
  });

  it("PATCHes the admin route with no orgKind", async () => {
    fetchMock.mockImplementation((url: string, init?: RequestInit) => {
      if (init?.method === "PATCH") return respond({ escalation: escalation() });
      return respond({
        escalations: [escalation({ id: "esc-2", brandId: null })],
        counts: EMPTY_COUNTS,
      });
    });

    render(<EscalationInbox variant="admin" />);
    fireEvent.click(await screen.findByRole("button", { name: "Dismiss" }));

    await waitFor(() => {
      const patch = fetchMock.mock.calls.find(
        (c) => (c[1] as RequestInit | undefined)?.method === "PATCH",
      );
      expect(patch?.[0]).toBe("/api/admin/edit-escalations/esc-2");
      expect(JSON.parse(String((patch?.[1] as RequestInit).body))).toEqual({
        status: "DISMISSED",
      });
    });
  });
});

describe("status is a decision a human made", () => {
  it("a closed row offers Reopen and no Resolve", async () => {
    fetchMock.mockImplementation(() =>
      respond({
        escalations: [
          escalation({
            status: "RESOLVED",
            resolvedAt: new Date().toISOString(),
            resolutionNote: "Reassigned to another editor.",
          }),
        ],
        counts: { ...EMPTY_COUNTS, RESOLVED: 1 },
      }),
    );

    render(<EscalationInbox variant="org" orgKind="brand" />);

    expect(await screen.findByRole("button", { name: "Reopen" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Resolve" })).toBeNull();
    expect(screen.getByText(/Reassigned to another editor/)).toBeTruthy();
  });

  it("switching the filter re-reads with that status", async () => {
    fetchMock.mockImplementation(() =>
      respond({ escalations: [], counts: EMPTY_COUNTS }),
    );

    render(<EscalationInbox variant="admin" />);
    // Let the first read settle before touching the strip, then re-query: the
    // node has to be the one attached to the CURRENT render.
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByTestId("escalation-filter-DISMISSED"));

    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/admin/edit-escalations?status=DISMISSED",
      ),
    );
  });

  it("the All tab drops the status param entirely", async () => {
    fetchMock.mockImplementation(() =>
      respond({ escalations: [], counts: EMPTY_COUNTS }),
    );

    render(<EscalationInbox variant="org" orgKind="brand" />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByTestId("escalation-filter-ALL"));

    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith("/api/org/escalations?orgKind=brand"),
    );
  });
});

describe("the empty and failed states say what happened", () => {
  it("an empty queue is good news, and says so", async () => {
    fetchMock.mockImplementation(() =>
      respond({ escalations: [], counts: EMPTY_COUNTS }),
    );
    render(<EscalationInbox variant="org" orgKind="brand" />);
    expect(
      await screen.findByText(/Every editing job is on track/),
    ).toBeTruthy();
  });

  it("a failed read is not an empty queue", async () => {
    fetchMock.mockImplementation(() =>
      Promise.resolve({ ok: false, json: () => Promise.resolve({}) }),
    );
    render(<EscalationInbox variant="admin" />);
    expect(
      await screen.findByText(/could not load the escalations/),
    ).toBeTruthy();
  });
});
