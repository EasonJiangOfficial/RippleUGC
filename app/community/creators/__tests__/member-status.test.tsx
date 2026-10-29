// @vitest-environment jsdom
/**
 * Component tests for the member-status control now living in the Tracker
 * view's Notes dropdown (MemberStatusPicker inside CreatorTracker's
 * NotesDropdown — owner, 2026-08-14: "remove status, thats the light system
 * in the tracker"). It used to render directly on the roster CreatorCard;
 * relocating it did not change its behaviour, so every assertion below is the
 * same one the card used to guard, reached via the Roster|Tracker toggle and
 * the row's Notes <details>: the current status renders as a colored pill,
 * the dropdown lists the org's definitions + "No status", a change fires
 * PATCH /api/org/members/[creatorId]/status with the chosen statusId (and the
 * pill updates optimistically), read-only "View as" hides the control, and an
 * org with NO definitions gets the "Set up statuses…" settings link.
 *
 * Follows the page.test.tsx conventions (framer-motion/nav/toast/impersonation
 * mocks; fetch stubbed per-endpoint).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

import { statusDotColors } from "@/lib/org/member-statuses";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import {
  closeOptions,
  openOptions,
  pickOption,
  selectedText,
} from "@/__tests__/helpers/select-field";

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

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn() }),
}));

// STABLE toast object — the page's `load` callback depends on the useToast()
// value; a fresh object per render would re-arm the roster fetch effect after
// every state change and silently overwrite the optimistic status update
// (the real ToastProvider value is stable between toasts).
const { toastError, stableToast } = vi.hoisted(() => {
  const toastError = vi.fn();
  return {
    toastError,
    stableToast: { error: toastError, success: vi.fn() },
  };
});
vi.mock("@/lib/toast-context", () => ({
  useToast: () => stableToast,
}));

const { readOnly } = vi.hoisted(() => ({ readOnly: { value: false } }));
vi.mock("@/components/ImpersonationBanner", () => ({
  useImpersonation: () => ({ readOnly: readOnly.value }),
}));

// The shared invite card (components/org/OrgInviteCreatorsCard) — the SAME
// component /brand/creators renders. A marker that also reports a code up the
// way the real card does: the empty-state "Copy Invite Code" CTA reads it.
vi.mock("@/components/org/OrgInviteCreatorsCard", () => ({
  OrgInviteCreatorsCard: ({
    orgKind,
    onCodeChange,
  }: {
    orgKind: string;
    onCodeChange?: (code: string | null) => void;
  }) => {
    const React = require("react");
    React.useEffect(() => {
      onCodeChange?.("CODE1234");
    }, [onCodeChange]);
    return <div data-testid="invite-card">{orgKind}</div>;
  },
}));

vi.mock("@/components/brand/RemoveCreatorDialog", () => ({
  RemoveCreatorDialog: () => null,
}));

import CommunityCreatorsPage from "@/app/community/creators/page";

/** A row in the SHARED roster contract (lib/org/roster-row.ts). */
function creatorRow(over: Record<string, unknown> = {}) {
  return {
    id: "c1",
    creatorId: "c1",
    name: "Alice",
    email: null,
    image: null,
    username: null,
    totalViews: 1000,
    videoCount: 3,
    platforms: ["tiktok"],
    connectedAccountCount: 1,
    about: { headline: null, bio: null },
    accounts: [],
    portfolioUrl: null,
    publicProfileUrl: null,
    deals: [],
    joinedAt: "2024-01-01T00:00:00.000Z",
    status: null,
    latestEntry: null,
    // The status control lives in the Tracker view's Notes dropdown now
    // (owner, 2026-08-14), which reads `tracker` off every row directly —
    // without this the real CreatorTracker crashes on `c.tracker`.
    tracker: {
      light: null,
      startDate: null,
      milestone: null,
      notes: null,
      phase: null,
    },
    ...over,
  };
}

const ONBOARDING = { id: "s1", label: "Onboarding", color: "#112233" };
const ACTIVE = { id: "s2", label: "Active", color: "#22c55e" };

interface PatchCall {
  url: string;
  body: unknown;
}

/** Stub fetch for roster + definitions + the assignment PATCH. */
function mockFetch({
  creators,
  statuses = [ONBOARDING, ACTIVE],
  patchOk = true,
}: {
  creators: unknown[];
  statuses?: unknown[];
  patchOk?: boolean;
}): PatchCall[] {
  const patchCalls: PatchCall[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      if (url === "/api/community/creators") {
        return { ok: true, json: async () => ({ creators }) };
      }
      if (url === "/api/org/member-statuses?orgKind=community") {
        return { ok: true, json: async () => ({ statuses }) };
      }
      if (
        url.startsWith("/api/org/members/") &&
        url.endsWith("/status?orgKind=community") &&
        init?.method === "PATCH"
      ) {
        patchCalls.push({ url, body: JSON.parse(String(init.body)) });
        return {
          ok: patchOk,
          status: patchOk ? 200 : 404,
          json: async () => (patchOk ? { status: null } : { error: "nope" }),
        };
      }
      return { ok: false, status: 404, json: async () => ({}) };
    }),
  );
  return patchCalls;
}

beforeEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  readOnly.value = false;
});

/** Switch to the Tracker view, then open Alice's row Notes <details>. */
async function openTrackerNotes(summaryText: string | RegExp = "Add notes") {
  fireEvent.click(await screen.findByRole("tab", { name: /tracker/i }));
  const summary = (await screen.findByText(summaryText)).closest("summary")!;
  fireEvent.click(summary);
}

describe("CommunityCreatorsPage · member status in the Tracker's Notes dropdown", () => {
  it("renders the current status as a pill and the dropdown with definitions + 'No status'", async () => {
    mockFetch({ creators: [creatorRow({ status: ONBOARDING })] });
    render(<CommunityCreatorsPage />);
    await openTrackerNotes();

    const select = await screen.findByRole("combobox", {
      name: /set status for alice/i,
    });

    // Dropdown: No status + the two org definitions, preselected to current
    // (s1). The standard dropdown (owner 2026-10-29): open, then read.
    expect(selectedText(select)).toBe("Onboarding");
    const items = openOptions(select);
    expect(items.map((o) => o.textContent)).toEqual(["No status", "Onboarding", "Active"]);
    expect(items.find((o) => o.getAttribute("data-state") === "checked")?.textContent).toBe(
      "Onboarding",
    );
    closeOptions();

    // Pill: label + colored dot driven by the org-defined hex.
    const pill = screen.getByTitle("Onboarding");
    expect(pill.textContent).toContain("Onboarding");
    // The dot's colour now rides two custom properties on the pill (light and
    // dark), each CLAMPED to the 3:1 non-text contrast floor — see
    // `statusDotColors`. It is still the org-defined hex that drives it.
    expect(pill.style.getPropertyValue("--status-dot")).toBe(
      statusDotColors(ONBOARDING.color).light,
    );
    expect(pill.style.getPropertyValue("--status-dot-dark")).toBe(
      statusDotColors(ONBOARDING.color).dark,
    );
    expect(pill.querySelector("[aria-hidden]")).not.toBeNull();
  });

  it("fires PATCH /api/org/members/[creatorId]/status and swaps the pill optimistically", async () => {
    const patchCalls = mockFetch({ creators: [creatorRow()] });
    render(<CommunityCreatorsPage />);
    await openTrackerNotes();

    const select = await screen.findByRole("combobox", {
      name: /set status for alice/i,
    });
    await pickOption(select, "Active"); // s2

    await waitFor(() => expect(patchCalls).toHaveLength(1));
    expect(patchCalls[0].url).toBe(
      "/api/org/members/c1/status?orgKind=community",
    );
    expect(patchCalls[0].body).toEqual({ statusId: "s2" });

    // Optimistic pill.
    expect(screen.getByTitle("Active")).toBeTruthy();
    expect(toastError).not.toHaveBeenCalled();
  });

  it("clears the status via the 'No status' option (statusId: null)", async () => {
    const patchCalls = mockFetch({
      creators: [creatorRow({ status: ONBOARDING })],
    });
    render(<CommunityCreatorsPage />);
    await openTrackerNotes();

    const select = await screen.findByRole("combobox", {
      name: /set status for alice/i,
    });
    await pickOption(select, "No status");

    await waitFor(() => expect(patchCalls).toHaveLength(1));
    expect(patchCalls[0].body).toEqual({ statusId: null });
  });

  it("rolls the pill back and toasts when the PATCH fails", async () => {
    mockFetch({ creators: [creatorRow({ status: ONBOARDING })], patchOk: false });
    render(<CommunityCreatorsPage />);
    await openTrackerNotes();

    const select = await screen.findByRole("combobox", {
      name: /set status for alice/i,
    });
    await pickOption(select, "Active"); // s2

    // Both the toast AND the rollback land from the same catch block, but on
    // a POST-await continuation (not a synchronous event-handler flush like
    // the optimistic update above) — so they must be awaited TOGETHER, not
    // as two separate steps, or the DOM check can race React's commit.
    await waitFor(() => {
      expect(toastError).toHaveBeenCalled();
      // Rolled back to the original status.
      expect(screen.getByTitle("Onboarding")).toBeTruthy();
    });
  });

  it("read-only (view-as): shows the pill but NO dropdown", async () => {
    readOnly.value = true;
    mockFetch({ creators: [creatorRow({ status: ONBOARDING })] });
    render(<CommunityCreatorsPage />);
    // Read-only Notes summary has no milestone/notes to show either, so its
    // collapsed label is "No notes" rather than the editable "Add notes".
    await openTrackerNotes("No notes");

    expect(await screen.findByTitle("Onboarding")).toBeTruthy();
    expect(
      screen.queryByRole("combobox", { name: /set status for alice/i }),
    ).toBeNull();
  });

  it("org with NO definitions: shows the 'Set up statuses…' settings link instead of a dropdown", async () => {
    mockFetch({ creators: [creatorRow()], statuses: [] });
    render(<CommunityCreatorsPage />);
    await openTrackerNotes();

    const link = (await screen.findByRole("link", {
      name: /set up statuses/i,
    })) as HTMLAnchorElement;
    expect(link.getAttribute("href")).toBe("/settings");
    expect(
      screen.queryByRole("combobox", { name: /set status for alice/i }),
    ).toBeNull();
  });
});
