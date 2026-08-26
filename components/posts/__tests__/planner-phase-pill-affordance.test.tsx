// @vitest-environment jsdom
/**
 * PostPlannerTable — the phase pill's "you can change me" affordance.
 *
 * Owner 2026-08-02: *"if I hover over the certain phase there should be an
 * effect indicating it can change"*.
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * WHY THIS FILE ASSERTS KEYBOARD/SR STATE AND NOT JUST A HOVER CLASS.
 *
 * A hover-only affordance is invisible to touch and keyboard users. That exact
 * class of bug shipped twice on the review page's eye icon (2026-08-02) before
 * it was fixed. So the pill's affordance is specified as: a real button with
 * aria-haspopup/aria-expanded and an accessible name that says what it DOES,
 * plus reveal styling keyed on `group-hover/phase` AND `group-focus-visible/
 * phase` — never hover alone. jsdom cannot evaluate `:hover`, so the styling
 * half is asserted through the class contract; the semantics half is asserted
 * for real.
 * ─────────────────────────────────────────────────────────────────────────────
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { PostPlannerTable } from "@/components/posts/PostPlannerTable";

const { toastMock } = vi.hoisted(() => ({
  toastMock: {
    success: vi.fn(),
    error: vi.fn(),
    warning: vi.fn(),
    info: vi.fn(),
  },
}));
vi.mock("@/lib/toast-context", () => ({ useToast: () => toastMock }));

vi.mock("framer-motion", () => {
  const React = require("react");
  const cache = new Map<string, unknown>();
  const passthrough = (tag: string) => {
    if (!cache.has(tag)) {
      cache.set(
        tag,
        React.forwardRef((props: Record<string, unknown>, ref: unknown) => {
          const {
            initial,
            animate,
            exit,
            transition,
            whileTap,
            whileHover,
            ...rest
          } = props;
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

vi.mock("@/components/posts/VideoThumbnail", () => ({
  VideoThumbnail: () => null,
}));
vi.mock("@/components/posts/ReferenceVideoCell", () => ({
  ReferenceVideoCell: () => null,
}));

const CAMPAIGNS = [
  {
    id: "camp-1",
    name: "Main Program",
    color: "#3366ff",
    brandId: null,
    brand: null,
    // 0 so the table generates no synthetic placeholder rows — this file
    // asserts counts of REAL rows.
    dailyVideos: 0,
    driveWatchFolder: null,
  },
];

const POSTS = [
  {
    id: "p-1",
    status: "SCHEDULED",
    creativePhase: "FILMING",
    description: "Serum routine",
    scheduledAt: "2026-06-20T15:00:00.000Z",
    campaignId: "camp-1",
    video: { id: "v-1", filename: "a.mp4", thumbnailUrl: null },
    targets: [],
    referenceVideoType: null,
    referenceVideoId: null,
    referenceVideoSnapshot: null,
    sortOrder: 1000,
    filledFromDriveAt: null,
  },
];

const fetchMock = vi.fn();

beforeEach(() => {
  vi.clearAllMocks();
  window.localStorage.clear();
  fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes("/api/campaigns")) {
      return { ok: true, json: async () => CAMPAIGNS } as Response;
    }
    if (url.includes("/api/posts")) {
      return { ok: true, json: async () => POSTS } as Response;
    }
    return { ok: false, json: async () => ({}) } as Response;
  });
  global.fetch = fetchMock as unknown as typeof fetch;
});

async function renderTable() {
  render(<PostPlannerTable onRowClick={vi.fn()} />);
  await waitFor(() => {
    expect(screen.getAllByTestId("planner-row").length).toBeGreaterThan(0);
  });
}

function phaseTrigger(): HTMLElement {
  const pill = screen.getByTestId("phase-pill");
  const trigger = pill.closest("button");
  if (!trigger) throw new Error("phase pill is not inside a button");
  return trigger;
}

describe("the phase pill is a real, announced control", () => {
  it("is a button, not a bare span", async () => {
    await renderTable();
    expect(phaseTrigger().tagName).toBe("BUTTON");
  });

  it("has an accessible name that says it CHANGES the phase, and names the current one", async () => {
    await renderTable();
    const name = phaseTrigger().getAttribute("aria-label") ?? "";
    expect(name).toContain("Change creative phase");
    expect(name).toContain("Filming");
  });

  it("declares a menu popup and reports aria-expanded in BOTH states", async () => {
    const user = userEvent.setup();
    await renderTable();
    const trigger = phaseTrigger();

    expect(trigger).toHaveAttribute("aria-haspopup", "menu");
    expect(trigger).toHaveAttribute("aria-expanded", "false");

    await user.click(trigger);
    await screen.findByRole("menu");
    expect(phaseTrigger()).toHaveAttribute("aria-expanded", "true");
  });

  it("is reachable and operable from the keyboard alone", async () => {
    const user = userEvent.setup();
    await renderTable();
    const trigger = phaseTrigger();

    trigger.focus();
    expect(document.activeElement).toBe(trigger);
    await user.keyboard("{Enter}");
    expect(await screen.findByRole("menu")).toBeInTheDocument();
  });
});

describe("the affordance is not hover-only", () => {
  it("carries a focus-visible ring on the trigger", async () => {
    await renderTable();
    expect(phaseTrigger().className).toContain("focus-visible:ring-2");
  });

  it("reveals its chevron on FOCUS as well as hover", async () => {
    await renderTable();
    const chevron = screen
      .getByTestId("phase-pill")
      .querySelector("svg");
    expect(chevron).not.toBeNull();
    const cls = chevron?.getAttribute("class") ?? "";
    expect(cls).toContain("group-hover/phase:opacity-70");
    // The half that keyboard users actually get. Losing this line is the
    // regression this test exists to catch.
    expect(cls).toContain("group-focus-visible/phase:opacity-70");
  });

  it("shifts the pill's ring on hover AND focus", async () => {
    await renderTable();
    const cls = screen.getByTestId("phase-pill").className;
    expect(cls).toContain("group-hover/phase:ring-current/50");
    expect(cls).toContain("group-focus-visible/phase:ring-current/50");
  });

  it("shifts the trigger's background on hover AND focus", async () => {
    // The owner asked for "a background/border shift". It lives on the
    // TRIGGER rather than the pill because the pill already owns a per-phase
    // `bg-*` class and a second background utility on the same element is a
    // specificity coin-toss.
    await renderTable();
    const cls = phaseTrigger().className;
    // Ripple x Linear redesign (docs/design/RIPPLE-LINEAR-SPEC.md): this used
    // to pin the two raw alpha halves of the shift, `hover:bg-black/[0.05]`
    // plus `dark:hover:bg-white/[0.07]`. That pair IS a theme flip written by
    // hand — one token now says it once, and says it on the surface ladder
    // rather than 5% one way and 7% the other. Same claim: hover AND focus
    // both shift the trigger's background.
    expect(cls).toContain("hover:bg-[var(--surface-hover)]");
    expect(cls).toContain("focus-visible:bg-[var(--surface-hover)]");
    // …and never on a locked pill.
    expect(cls).toContain("disabled:hover:bg-transparent");
  });

  it("gives the trigger a pointer cursor", async () => {
    await renderTable();
    expect(phaseTrigger().className).toContain("cursor-pointer");
  });
});

describe("a pill that cannot change does not pretend it can", () => {
  it("drops the chevron and the hover ring while a phase change is in flight", async () => {
    // The real locked case: between the optimistic phase write and the PATCH
    // resolving, StatusPicker is `disabled`. Advertising "click me" during a
    // window where clicking does nothing is exactly the lie the affordance
    // must not tell — so hold the PATCH open and assert the pill goes quiet.
    // Typed through a holder: TS narrows a `let` assigned only inside a
    // closure to `never` at the later call site.
    const patchGate: { release: (() => void) | null } = { release: null };
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.includes("/api/campaigns")) {
        return { ok: true, json: async () => CAMPAIGNS } as Response;
      }
      if (method === "PATCH") {
        await new Promise<void>((resolve) => {
          patchGate.release = resolve;
        });
        return { ok: true, json: async () => ({}) } as Response;
      }
      if (url.includes("/api/posts")) {
        return { ok: true, json: async () => POSTS } as Response;
      }
      return { ok: false, json: async () => ({}) } as Response;
    });

    const user = userEvent.setup();
    await renderTable();
    expect(screen.getByTestId("phase-pill").querySelector("svg")).not.toBeNull();

    await user.click(phaseTrigger());
    await screen.findByRole("menu");
    // NOT "Editing": that option is disabled on purpose — it is the editor
    // hold, and only a real hand-off may enter it (lib/posts/editor-hold.ts).
    await user.click(screen.getByRole("menuitem", { name: /Feedback/i }));

    await waitFor(() => {
      expect(phaseTrigger()).toBeDisabled();
    });
    const pill = screen.getByTestId("phase-pill");
    expect(pill.querySelector("svg")).toBeNull();
    expect(pill.className).toContain("opacity-60");
    expect(pill.className).not.toContain("group-hover/phase:ring-current/50");

    patchGate.release?.();
  });
});
