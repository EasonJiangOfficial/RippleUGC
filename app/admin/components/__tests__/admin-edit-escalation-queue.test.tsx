// @vitest-environment jsdom
import { createElement, type ReactNode } from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";

vi.mock("framer-motion", () => ({
  motion: new Proxy({} as Record<string, unknown>, {
    get:
      (_target, tag) =>
      (props: Record<string, unknown>) => {
        const { children, initial: _i, animate: _a, exit: _e, transition: _t, ...rest } = props;
        return createElement(String(tag), rest, children as ReactNode);
      },
  }),
}));

import AdminEditEscalationQueue from "@/app/admin/components/AdminEditEscalationQueue";

function row(overrides: Record<string, unknown> = {}) {
  return {
    id: "iss_1",
    editRequestId: "er_1",
    reasonCode: "TOO_MANY_ROUNDS",
    reasonNote: "third rewrite of the hook",
    createdAt: "2026-08-15T14:00:00.000Z",
    open: true,
    occurrenceCount: 1,
    actor: { id: "e1", name: "Jamie", email: "jamie@example.com" },
    job: {
      id: "er_1",
      status: "CLAIMED",
      title: "Coffee routine",
      caption: null,
      notes: "cut tight",
      createdAt: "2026-08-15T12:00:00.000Z",
      claimedAt: "2026-08-15T13:00:00.000Z",
      deliveryDeadlineAt: "2026-08-16T13:00:00.000Z",
      creditsCharged: 4,
      creator: { id: "c1", name: "Nova", email: "nova@example.com" },
      editor: { id: "e1", name: "Jamie", email: "jamie@example.com" },
      revisionCount: 3,
      latestRevision: {
        revisionNumber: 3,
        note: "start over from the walk-in",
        createdAt: "2026-08-15T13:50:00.000Z",
      },
    },
    ...overrides,
  };
}

beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: RequestInfo, init?: RequestInit) => {
      if ((init?.method ?? "GET") === "POST") {
        return { ok: true, json: async () => ({ ok: true, decision: "keep" }) };
      }
      return {
        ok: true,
        json: async () => ({ escalations: [row()], openCount: 1 }),
      };
    }),
  );
});

describe("AdminEditEscalationQueue", () => {
  it("shows the reason, the latest revision, and lets the owner keep the editor", async () => {
    render(<AdminEditEscalationQueue />);
    expect(await screen.findByText("Coffee routine")).toBeTruthy();
    expect(screen.getByText(/Too many revision rounds/i)).toBeTruthy();
    expect(screen.getByText(/start over from the walk-in/)).toBeTruthy();
    expect(screen.getByTestId("admin-edit-escalations-open-count").textContent).toMatch(/1/);

    fireEvent.click(screen.getByTestId("admin-edit-escalation-keep-iss_1"));
    await waitFor(() => {
      const calls = vi.mocked(fetch).mock.calls;
      const post = calls.find((c) => {
        const init = c[1] as RequestInit | undefined;
        return (init?.method ?? "GET") === "POST";
      });
      expect(post).toBeTruthy();
      expect(String(post?.[0])).toContain("/api/admin/edit-request-escalations/iss_1");
      expect(String((post?.[1] as RequestInit | undefined)?.body)).toContain("keep");
    });
  });

  it("shows the empty state when nothing is open", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: true,
        json: async () => ({ escalations: [], openCount: 0 }),
      })),
    );
    render(<AdminEditEscalationQueue />);
    expect(await screen.findByTestId("admin-edit-escalations-empty")).toBeTruthy();
  });
});
