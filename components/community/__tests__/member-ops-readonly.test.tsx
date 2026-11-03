// @vitest-environment jsdom
/**
 * READ-ONLY ("View as") guard for the three MUTATING member-ops panes —
 * CreatorTodoEditor, CreatorWeeklyGoalEditor and CreatorInfoCard — on BOTH
 * leader lenses.
 *
 * Why this exists: the two creator-detail pages mount CreatorMemberOpsCard
 * during a read-only impersonation session too, and the impersonation
 * middleware 403s EVERY non-GET /api/* while that cookie is present. Leaving
 * the composers, edit/delete affordances and Save button mounted showed the
 * leader enabled controls that could not possibly work. Same convention (and
 * prop name) as ProgressLogTimeline / CreatorTracker / MemberStatusPicker.
 *
 * Every case runs on BOTH `apiPrefix`es: the owner's standing rule is that
 * leader member-ops behaves identically on the brand and community sides, so a
 * fix applied to one lens only fails here.
 *
 * Each pane is checked in BOTH directions — controls GONE under readOnly, and
 * still PRESENT in a normal session — so the guard cannot silently become
 * unfailable (e.g. by a selector that never matched anything).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { pickOption, selectedText } from "@/__tests__/helpers/select-field";

// The to-do composer's DateField renders DateTimePicker, which calls
// useToast() — a STABLE hoisted object so the mock never remounts the tree.
const toast = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  warning: vi.fn(),
  info: vi.fn(),
}));
vi.mock("@/lib/toast-context", () => ({ useToast: () => toast }));

vi.mock("framer-motion", () => {
  const React = require("react");
  const cache = new Map<string, unknown>();
  const passthrough = (tag: string) => {
    if (!cache.has(tag)) {
      cache.set(
        tag,
        React.forwardRef((props: Record<string, unknown>, ref: unknown) => {
          const { initial, animate, exit, transition, whileTap, whileHover, ...rest } =
            props;
          return React.createElement(tag, { ...rest, ref });
        }),
      );
    }
    return cache.get(tag);
  };
  return {
    AnimatePresence: ({ children }: { children: React.ReactNode }) => children,
    motion: new Proxy({}, { get: (_t, tag: string) => passthrough(tag) }),
  };
});

import { CreatorTodoEditor } from "@/components/community/CreatorTodoEditor";
import { CreatorWeeklyGoalEditor } from "@/components/community/CreatorWeeklyGoalEditor";
import { CreatorInfoCard } from "@/components/community/CreatorInfoCard";
import type { MemberOpsApiPrefix } from "@/components/community/member-ops-api";

const PREFIXES: MemberOpsApiPrefix[] = [
  "/api/community/creators",
  "/api/brand/creators",
];

const MEMBER = "m1";

/** Monday (UTC) of the current week — what CreatorWeeklyGoalEditor filters on. */
function currentWeekStart(): string {
  const d = new Date();
  const day = d.getUTCDay();
  const daysFromMonday = day === 0 ? 6 : day - 1;
  return new Date(
    Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - daysFromMonday),
  )
    .toISOString()
    .slice(0, 10);
}

const fetchMock = vi.fn();

beforeEach(() => {
  vi.clearAllMocks();
  fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
    const url = String(input);
    const ok = (payload: unknown) => ({ ok: true, json: () => Promise.resolve(payload) });
    if (url.endsWith("/todos")) {
      return ok({
        todos: [
          {
            id: "t1",
            title: "SEEDED TODO",
            description: null,
            startDate: null,
            dueDate: "2026-03-05T00:00:00.000Z",
            completedAt: null,
            status: "due",
          },
        ],
      });
    }
    if (url.endsWith("/weekly-goals")) {
      return ok({
        goals: [
          {
            id: "g1",
            title: "SEEDED GOAL",
            description: null,
            weekStartDate: `${currentWeekStart()}T00:00:00.000Z`,
            dueDate: `${currentWeekStart()}T00:00:00.000Z`,
            completedAt: null,
            status: "due",
          },
        ],
      });
    }
    if (url.endsWith("/info")) {
      return ok({
        info: {
          phone: "555-0000",
          meetingDayOfWeek: 3,
          meetingTime: "14:00",
          portfolioUrl: "https://example.com/portfolio",
        },
        email: "member@example.com",
        suggestedPortfolioUrl: "https://suggested.example",
      });
    }
    return ok({});
  });
  vi.stubGlobal("fetch", fetchMock);
});

describe.each(PREFIXES)("member-ops panes are read-only under View as [%s]", (apiPrefix) => {
  describe("CreatorTodoEditor", () => {
    it("readOnly: the add composer and per-row edit/delete are GONE (the list still shows)", async () => {
      render(
        <CreatorTodoEditor memberId={MEMBER} apiPrefix={apiPrefix} readOnly embedded />,
      );
      expect(await screen.findByText("SEEDED TODO")).toBeInTheDocument();

      expect(screen.queryByRole("button", { name: /add to-do/i })).not.toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Edit to-do" })).not.toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Delete to-do" })).not.toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Mark complete" })).not.toBeInTheDocument();
      expect(
        screen.queryByPlaceholderText(/To-do title/i),
      ).not.toBeInTheDocument();
    });

    it("normal session: every one of those controls is present (the guard can fail)", async () => {
      render(<CreatorTodoEditor memberId={MEMBER} apiPrefix={apiPrefix} embedded />);
      expect(await screen.findByText("SEEDED TODO")).toBeInTheDocument();

      expect(screen.getByRole("button", { name: /add to-do/i })).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Edit to-do" })).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Delete to-do" })).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Mark complete" })).toBeInTheDocument();
      expect(screen.getByPlaceholderText(/To-do title/i)).toBeInTheDocument();
    });
  });

  describe("CreatorWeeklyGoalEditor", () => {
    it("readOnly: the composer and per-row edit/delete are GONE (the list still shows)", async () => {
      render(
        <CreatorWeeklyGoalEditor
          memberId={MEMBER}
          apiPrefix={apiPrefix}
          orgLabel="brand"
          readOnly
          embedded
        />,
      );
      expect(await screen.findByText("SEEDED GOAL")).toBeInTheDocument();

      expect(
        screen.queryByRole("button", { name: /add weekly goal/i }),
      ).not.toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Edit goal" })).not.toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Delete goal" })).not.toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Mark complete" })).not.toBeInTheDocument();
      expect(screen.queryByPlaceholderText(/Goal title/i)).not.toBeInTheDocument();
    });

    it("normal session: every one of those controls is present (the guard can fail)", async () => {
      render(
        <CreatorWeeklyGoalEditor
          memberId={MEMBER}
          apiPrefix={apiPrefix}
          orgLabel="brand"
          embedded
        />,
      );
      expect(await screen.findByText("SEEDED GOAL")).toBeInTheDocument();

      expect(screen.getByRole("button", { name: /add weekly goal/i })).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Edit goal" })).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Delete goal" })).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Mark complete" })).toBeInTheDocument();
      expect(screen.getByPlaceholderText(/Goal title/i)).toBeInTheDocument();
    });
  });

  describe("CreatorInfoCard", () => {
    it("readOnly: the fields render as STATIC text — no inputs, no Save, no auto-fill", async () => {
      render(
        <CreatorInfoCard memberId={MEMBER} apiPrefix={apiPrefix} readOnly embedded />,
      );
      expect(await screen.findByText("member@example.com")).toBeInTheDocument();

      // The stored values are still readable…
      expect(screen.getByText("555-0000")).toBeInTheDocument();
      expect(screen.getByText("Wednesday at 14:00")).toBeInTheDocument();
      expect(screen.getByText("https://example.com/portfolio")).toBeInTheDocument();

      // …but every write path is gone.
      expect(screen.queryByRole("button", { name: "Save" })).not.toBeInTheDocument();
      expect(
        screen.queryByRole("button", { name: /auto-fill from ripple/i }),
      ).not.toBeInTheDocument();
      expect(screen.queryByLabelText("Phone")).not.toBeInTheDocument();
      expect(screen.queryByLabelText("Meeting day of week")).not.toBeInTheDocument();
      expect(screen.queryByLabelText("Meeting time")).not.toBeInTheDocument();
      expect(screen.queryByLabelText("Portfolio link")).not.toBeInTheDocument();
    });

    it("normal session: the editable form (and Save) is present (the guard can fail)", async () => {
      render(<CreatorInfoCard memberId={MEMBER} apiPrefix={apiPrefix} embedded />);
      expect(await screen.findByText("member@example.com")).toBeInTheDocument();

      expect(screen.getByRole("button", { name: "Save" })).toBeInTheDocument();
      expect(
        screen.getByRole("button", { name: /auto-fill from ripple/i }),
      ).toBeInTheDocument();
      expect(screen.getByLabelText("Phone")).toHaveValue("555-0000");
      expect(screen.getByLabelText("Meeting day of week")).toBeInTheDocument();
      expect(screen.getByLabelText("Meeting time")).toBeInTheDocument();
      expect(screen.getByLabelText("Portfolio link")).toBeInTheDocument();
    });

    it("meeting day: the standard dropdown saves a day as a number and 'No set day' as null", async () => {
      render(<CreatorInfoCard memberId={MEMBER} apiPrefix={apiPrefix} embedded />);
      expect(await screen.findByText("member@example.com")).toBeInTheDocument();
      const day = screen.getByLabelText("Meeting day of week");
      expect(selectedText(day)).toBe("Wednesday"); // stored 3

      const patches = () =>
        fetchMock.mock.calls
          .filter(([, init]) => (init as RequestInit | undefined)?.method === "PATCH")
          .map(([, init]) => JSON.parse((init as RequestInit).body as string));

      await pickOption(day, "Monday");
      fireEvent.click(screen.getByRole("button", { name: "Save" }));
      await waitFor(() => expect(patches()).toHaveLength(1));
      expect(patches()[0].meetingDayOfWeek).toBe(1);

      await pickOption(screen.getByLabelText("Meeting day of week"), "No set day");
      expect(selectedText(screen.getByLabelText("Meeting day of week"))).toBe("No set day");
      fireEvent.click(screen.getByRole("button", { name: "Save" }));
      await waitFor(() => expect(patches()).toHaveLength(2));
      // "" reaches the wire as null, never the dropdown's internal sentinel.
      expect(patches()[1].meetingDayOfWeek).toBeNull();
      expect(JSON.stringify(patches())).not.toContain("__select_empty__");
    });

    it("readOnly with nothing stored shows an em dash rather than an empty control", async () => {
      fetchMock.mockImplementationOnce(async () => ({
        ok: true,
        json: () =>
          Promise.resolve({
            info: {
              phone: null,
              meetingDayOfWeek: null,
              meetingTime: null,
              portfolioUrl: null,
            },
            email: null,
            suggestedPortfolioUrl: null,
          }),
      }));
      render(
        <CreatorInfoCard memberId={MEMBER} apiPrefix={apiPrefix} readOnly embedded />,
      );
      // Email, phone, meeting and portfolio all fall back to the dash.
      expect(await screen.findAllByText("—")).toHaveLength(4);
      expect(screen.queryByRole("button", { name: "Save" })).not.toBeInTheDocument();
    });
  });
});
