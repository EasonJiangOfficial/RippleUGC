// @vitest-environment jsdom
/**
 * Post Details panel field order + presentation (owner request 2026-07-22):
 *
 *   1. Attach Reference Video (first)
 *   2. Caption — single-line input (was a multi-line textarea)
 *   3. Hashtags — directly under Caption
 *   4. Script — auto-grows with content, normalizes to one sentence per
 *      line on BLUR and PASTE only (never per keystroke)
 *
 * Covers the create-form render path (renderCreateForm), which is what the
 * slideout shows under the "Post Details" title for a blank-draft row (the
 * planner pre-creates a draft before opening the slideout, so this is the
 * common case) as well as for a genuinely new post.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { PlannerSlideout } from "@/components/posts/PlannerSlideout";

// ─── Mock surface (mirrors the sibling planner-slideout-*.test.tsx files) ────

vi.mock("next/navigation", () => ({
  useRouter: () => ({
    push: vi.fn(),
    replace: vi.fn(),
    refresh: vi.fn(),
    back: vi.fn(),
    prefetch: vi.fn(),
  }),
}));

vi.mock("next-auth/react", () => ({
  useSession: () => ({
    data: { user: { id: "user-1", email: "u@example.com" } },
    status: "authenticated",
  }),
}));

vi.mock("@/lib/toast-context", () => ({
  useToast: () => ({
    success: vi.fn(),
    error: vi.fn(),
    warning: vi.fn(),
    info: vi.fn(),
  }),
}));

vi.mock("next/dynamic", () => ({
  default: () => {
    const DynamicStub = () => null;
    return DynamicStub;
  },
}));

vi.mock("@/components/campaigns/InspirationSection", () => ({
  InspirationSection: () => null,
}));

// ─── Fixtures ────────────────────────────────────────────────────────────────

function slideoutProps(over: Record<string, unknown> = {}) {
  return {
    open: true,
    onClose: vi.fn(),
    campaignId: "camp-1",
    campaignName: "Campaign One",
    campaignColor: "#3b82f6",
    campaignAccounts: [],
    prefillDate: "2026-06-09",
    onPostCreated: vi.fn(),
    ...over,
  } as React.ComponentProps<typeof PlannerSlideout>;
}

function makeBlankDraftPost(overrides: Record<string, unknown> = {}) {
  return {
    id: "post-1",
    description: "",
    script: null,
    hashtags: null,
    status: "SCHEDULED",
    rejectionReason: null,
    scheduledAt: "2026-06-10T12:00:00.000Z",
    createdAt: "2026-06-09T12:00:00.000Z",
    warmupScheduled: false,
    video: null,
    videoUrl: null,
    campaign: { id: "camp-1", name: "Campaign One", color: "#3b82f6" },
    targets: [],
    totalViews: 0,
    revenue: null,
    logs: [],
    ...overrides,
  };
}

class FakeEventSource {
  onmessage: ((e: MessageEvent) => void) | null = null;
  onerror: (() => void) | null = null;
  close(): void {}
}

function stubFetch(post: Record<string, unknown>) {
  vi.stubGlobal("EventSource", FakeEventSource);
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : String(input);
      if (url.includes("/api/posts/post-1")) {
        return { ok: true, json: async () => post };
      }
      return { ok: false, json: async () => ({}) };
    }),
  );
}

beforeEach(() => {
  localStorage.clear();
  vi.unstubAllGlobals();
});

// ─── Section order ─────────────────────────────────────────────────────────

describe("PlannerSlideout — Post Details section order", () => {
  // The slideout's content renders through components/ui/SlideoutPanel's
  // createPortal (into a document.body-appended target), so RTL's `render()`
  // return-value `container` stays empty — query `document.body` instead,
  // which spans the portal.

  it("blank-draft row (title = Post Details): reference video, then caption, then hashtags, then script", async () => {
    stubFetch(makeBlankDraftPost());
    render(<PlannerSlideout {...slideoutProps({ existingPostId: "post-1" })} />);

    // Wait for the draft to load (blank-draft mode only kicks in once the
    // GET resolves and confirms no video / no targets).
    await screen.findByTestId("caption-section");

    const order = Array.from(
      document.body.querySelectorAll(
        '[data-testid="reference-video-section"], [data-testid="caption-section"], [data-testid="hashtags-section"], [data-testid="script-section"]',
      ),
    ).map((el) => el.getAttribute("data-testid"));

    expect(order).toEqual([
      "reference-video-section",
      "caption-section",
      "hashtags-section",
      "script-section",
    ]);
  });

  it("brand-new post (no existingPostId, no reference-video section yet): caption, then hashtags, then script", () => {
    render(<PlannerSlideout {...slideoutProps()} />);

    // No saved post id yet -> the reference-video picker can't attach to
    // anything, so it doesn't render at all (existing behavior, unchanged).
    expect(screen.queryByTestId("reference-video-section")).toBeNull();

    const order = Array.from(
      document.body.querySelectorAll(
        '[data-testid="caption-section"], [data-testid="hashtags-section"], [data-testid="script-section"]',
      ),
    ).map((el) => el.getAttribute("data-testid"));

    expect(order).toEqual(["caption-section", "hashtags-section", "script-section"]);
  });
});

// ─── Caption: single-line input, same data plumbing ───────────────────────

describe("PlannerSlideout — Caption is a single-line input", () => {
  it("renders an <input type=text>, not a <textarea>, and round-trips the existing value", () => {
    render(<PlannerSlideout {...slideoutProps()} />);

    const section = screen.getByTestId("caption-section");
    const captionField = within(section).getByPlaceholderText(
      "Write an engaging caption...",
    );
    expect(captionField.tagName).toBe("INPUT");
    expect(captionField).toHaveAttribute("type", "text");

    fireEvent.change(captionField, { target: { value: "A snappy hook" } });
    expect((captionField as HTMLInputElement).value).toBe("A snappy hook");
  });

  it("Enter does not submit the form (single-line field guard)", () => {
    render(<PlannerSlideout {...slideoutProps()} />);

    const section = screen.getByTestId("caption-section");
    const captionField = within(section).getByPlaceholderText(
      "Write an engaging caption...",
    );
    const event = fireEvent.keyDown(captionField, { key: "Enter", code: "Enter" });
    // fireEvent returns false when preventDefault() was called.
    expect(event).toBe(false);
  });
});

// ─── Script: auto-grow + sentence-per-line normalize on blur/paste ────────

describe("PlannerSlideout — Script auto-grows and normalizes on blur/paste", () => {
  it("is a resizable, min-height textarea (jsdom has no layout engine and " +
    "silently drops the unrecognized `field-sizing` CSS property from its " +
    "CSSOM, so the actual auto-grow-to-content is verified visually via " +
    "Playwright, not here — this pins the supporting markup instead)", () => {
    render(<PlannerSlideout {...slideoutProps()} />);

    const section = screen.getByTestId("script-section");
    const scriptField = within(section).getByPlaceholderText(
      "Your talking points, script notes...",
    );
    expect(scriptField.tagName).toBe("TEXTAREA");
    expect(scriptField.className).toContain("min-h-[6rem]");
    expect(scriptField.className).toContain("resize-y");
  });

  it("normalizes to one sentence per line on BLUR", () => {
    render(<PlannerSlideout {...slideoutProps()} />);

    const section = screen.getByTestId("script-section");
    const scriptField = within(section).getByPlaceholderText(
      "Your talking points, script notes...",
    ) as HTMLTextAreaElement;

    fireEvent.change(scriptField, {
      target: { value: "Hook line. Second sentence! Third one?" },
    });
    // Not yet normalized mid-type (never per keystroke).
    expect(scriptField.value).toBe("Hook line. Second sentence! Third one?");

    fireEvent.blur(scriptField);
    expect(scriptField.value).toBe(
      "Hook line.\nSecond sentence!\nThird one?",
    );
  });

  it("does NOT normalize on every keystroke — typing mid-sentence leaves the value untouched", () => {
    render(<PlannerSlideout {...slideoutProps()} />);

    const section = screen.getByTestId("script-section");
    const scriptField = within(section).getByPlaceholderText(
      "Your talking points, script notes...",
    ) as HTMLTextAreaElement;

    fireEvent.change(scriptField, {
      target: { value: "First sentence. Second se" },
    });
    expect(scriptField.value).toBe("First sentence. Second se");
  });

  it("normalizes immediately on PASTE", async () => {
    const user = userEvent.setup();
    render(<PlannerSlideout {...slideoutProps()} />);

    const section = screen.getByTestId("script-section");
    const scriptField = within(section).getByPlaceholderText(
      "Your talking points, script notes...",
    ) as HTMLTextAreaElement;

    await user.click(scriptField);
    await user.paste("Hook line. Second sentence! Third one?");

    expect(scriptField.value).toBe(
      "Hook line.\nSecond sentence!\nThird one?",
    );
  });

  it("mutation guard: blur on an untouched (already one-sentence) script is a no-op", () => {
    render(<PlannerSlideout {...slideoutProps()} />);

    const section = screen.getByTestId("script-section");
    const scriptField = within(section).getByPlaceholderText(
      "Your talking points, script notes...",
    ) as HTMLTextAreaElement;

    fireEvent.change(scriptField, { target: { value: "Just one line" } });
    fireEvent.blur(scriptField);
    expect(scriptField.value).toBe("Just one line");
  });
});

// ─── Hashtags: unchanged behavior, new position ────────────────────────────

describe("PlannerSlideout — Hashtags keeps its existing behavior", () => {
  it("still round-trips a value and lives directly under Caption", () => {
    render(<PlannerSlideout {...slideoutProps()} />);

    const hashtagsSection = screen.getByTestId("hashtags-section");
    const hashtagsField = within(hashtagsSection).getByPlaceholderText(
      "#brand #marketing #ugc",
    );
    fireEvent.change(hashtagsField, { target: { value: "#ugc #brand" } });
    expect((hashtagsField as HTMLTextAreaElement).value).toBe("#ugc #brand");
  });
});
