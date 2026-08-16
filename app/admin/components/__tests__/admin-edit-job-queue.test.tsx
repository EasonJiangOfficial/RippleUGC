// @vitest-environment jsdom
import { createElement, type ReactNode } from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";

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

import AdminEditJobQueue from "@/app/admin/components/AdminEditJobQueue";

function job(overrides: Record<string, unknown> = {}) {
  return {
    id: "er_1",
    status: "CLAIMED",
    title: "Coffee routine",
    caption: null,
    notes: "cut tight",
    creditsCharged: 4,
    trialSubsidised: false,
    reclaimCount: 0,
    createdAt: "2026-08-15T12:00:00.000Z",
    claimedAt: "2026-08-15T13:00:00.000Z",
    deliveredAt: null,
    cancelledAt: null,
    cancelReason: null,
    claimDeadlineAt: "2026-08-16T12:00:00.000Z",
    deliveryDeadlineAt: "2026-08-16T13:00:00.000Z",
    creator: { id: "c1", name: "Nova", email: "nova@example.com" },
    editor: { id: "e1", name: "Jamie", email: "jamie@example.com" },
    revisionCount: 2,
    escalationCount: 1,
    ...overrides,
  };
}

beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => ({
      ok: true,
      json: async () => ({ jobs: [job()], total: 1 }),
    })),
  );
});

describe("AdminEditJobQueue", () => {
  it("renders a job with creator, editor, and flag count", async () => {
    render(<AdminEditJobQueue />);
    expect(await screen.findByText("Coffee routine")).toBeTruthy();
    expect(screen.getByText("Nova")).toBeTruthy();
    expect(screen.getByText("Jamie")).toBeTruthy();
    expect(screen.getByTestId("admin-edit-jobs-count").textContent).toBe("1");
  });

  it("shows the empty state when the queue is empty", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: true,
        json: async () => ({ jobs: [], total: 0 }),
      })),
    );
    render(<AdminEditJobQueue />);
    expect(await screen.findByTestId("admin-edit-jobs-empty")).toBeTruthy();
  });
});
