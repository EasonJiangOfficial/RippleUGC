// @vitest-environment jsdom
/**
 * Owner 2026-08-03: "Actually for the plan flow I don't have the video
 * upload there but in the UI it should reference that it will upload the
 * video later." Earlier, also verbatim: "there's no step for me to upload
 * the video. It just skips over it. I think that's a bug."
 *
 * Resolved as NOT a bug — the Plan flow deliberately has no upload step
 * (PLAN_TAIL has `clips` where POST_TAIL has `video`;
 * lib/planner/composer-steps.ts). This pins the copy that makes the absence
 * read as intentional: the `reference` step must say the video comes later.
 *
 * ⚠️ AND IT IS PLAN-ONLY COPY ON A STEP THAT IS NOT PLAN-ONLY ANY MORE. Owner,
 * 2026-08-23: *"the rerfernce video attachment should be in both posting
 * flows"*. On Post the very next step IS the upload, so the sentence must not
 * appear there — the second test is what keeps that true.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NewVideoComposer } from "@/components/posts/composer/NewVideoComposer";

vi.mock("@/lib/toast-context", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/toast-context")>();
  return {
    ...actual,
    useToast: () => ({
      toasts: [],
      success: vi.fn(),
      error: vi.fn(),
      warning: vi.fn(),
      info: vi.fn(),
      dismiss: vi.fn(),
    }),
    ToastProvider: ({ children }: { children: React.ReactNode }) => children,
  };
});

import { ToastProvider } from "@/lib/toast-context";

// Ripple x Linear redesign: the em dash is out of user-facing copy
// (docs/design/RIPPLE-LINEAR-SPEC.md §7). Same sentence, same job.
const COPY = "You'll upload the video later. This just plans it.";

beforeEach(() => {
  // Zero campaigns drops the `campaign` step entirely (stepsForPath), so the
  // Plan path lands directly on `reference` — no network needed to get there.
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => {
      throw new Error("no fetch expected before the reference picker opens");
    }),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("NewVideoComposer — Plan flow explains the missing video-upload step", () => {
  it("shows the video-comes-later copy on the reference step", async () => {
    const user = userEvent.setup();
    render(
      <ToastProvider>
        <NewVideoComposer
          campaigns={[]}
          onCreated={() => {}}
          onConnectAccounts={() => {}}
        />
      </ToastProvider>,
    );

    await user.click(screen.getByRole("button", { name: /Plan.*I need to plan it/i }));
    // The count screen: this walk is the SINGLE flow.
    await user.click(screen.getByRole("button", { name: /^Just one/ }));

    // ⚠️ THE REFERENCE STEP MOVED BEHIND THE MATERIAL STEPS (2026-08-23). The
    // copy still belongs to it — this walks there rather than asserting it on
    // whichever screen happens to open first.
    const next = () => screen.getByRole("button", { name: /^Continue$/ });
    while (
      screen.queryByRole("heading", { name: "Start from a reference" }) === null
    ) {
      await user.click(next());
    }

    expect(await screen.findByText(COPY)).toBeInTheDocument();
  });

  it("does NOT show that copy anywhere on the Post path — reference step included", async () => {
    const user = userEvent.setup();
    render(
      <ToastProvider>
        <NewVideoComposer
          campaigns={[]}
          onCreated={() => {}}
          onConnectAccounts={() => {}}
        />
      </ToastProvider>,
    );

    await user.click(screen.getByRole("button", { name: /Post.*I have the video/i }));
    // The count screen: this walk is the SINGLE flow.
    await user.click(screen.getByRole("button", { name: /^Just one/ }));

    // ⛳ POST NOW OPENS ON THE REFERENCE STEP (no campaigns, so no deal step).
    // The Plan-only sentence must be absent HERE, on the very screen it would
    // have leaked onto.
    expect(
      await screen.findByRole("heading", { name: "Start from a reference" }),
    ).toBeInTheDocument();
    expect(screen.queryByText(COPY)).toBeNull();

    // …and still absent one step later, on the upload it would contradict.
    await user.click(screen.getByRole("button", { name: /^Continue$/ }));
    expect(
      await screen.findByText(/Upload the file you want Ripple to post/i),
    ).toBeInTheDocument();
    expect(screen.queryByText(COPY)).toBeNull();
  });
});
