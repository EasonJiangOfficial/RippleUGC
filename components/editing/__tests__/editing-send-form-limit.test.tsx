// @vitest-environment jsdom
/**
 * The send form tells the creator their real upload allowance BEFORE they pick
 * files, and says WHY an upload was refused.
 *
 * THE DEFECT: `/editing` is gated on having an assigned editor, NOT on a plan,
 * so a FREE creator reaches a ten-clip dropzone. Every clip still goes through
 * `POST /api/videos/presign`, which refuses with a 429 the moment
 * `canUploadVideo` (which IS `canCreatePost`: 3 Free / 10 Pro / 25 Max) is
 * exhausted. The form showed "Up to 10 clips" and, on refusal, a bare
 * "did not upload. Try it again." — telling someone to retry something that
 * cannot succeed until tomorrow.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import { EditingSendForm } from "@/components/editing/EditingSendForm";

vi.mock("@/lib/toast-context", () => ({
  useToast: () => ({ success: vi.fn(), error: vi.fn() }),
}));

function stubPlan(uploads: { today: number; limit: number } | null) {
  globalThis.fetch = vi.fn(async () => ({
    ok: true,
    // `safeJson` reads `.text()`, not `.json()`.
    text: async () => JSON.stringify(uploads ? { uploads } : {}),
  })) as unknown as typeof fetch;
}

beforeEach(() => {
  vi.clearAllMocks();
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe("EditingSendForm — the daily allowance", () => {
  it("names the plan's real daily limit, not just the 10-clip form cap", async () => {
    stubPlan({ today: 1, limit: 3 });
    render(<EditingSendForm canMutate onSent={vi.fn()} />);

    const line = await screen.findByTestId("editing-upload-allowance");
    expect(line.textContent).toContain("3 uploads a day");
    expect(line.textContent).toContain("used 1 today");
    // The picker is still usable.
    expect(
      (screen.getByTestId("editing-clip-input") as HTMLInputElement).disabled,
    ).toBe(false);
  });

  it("disables the picker and says what to do once the cap is spent", async () => {
    stubPlan({ today: 3, limit: 3 });
    render(<EditingSendForm canMutate onSent={vi.fn()} />);

    const line = await screen.findByTestId("editing-upload-allowance");
    expect(line.textContent).toContain("used all 3 today");
    expect(line.textContent).toContain("tomorrow");
    // No em dashes in user-facing copy.
    expect(line.textContent).not.toContain("—");
    await waitFor(() => {
      expect(
        (screen.getByTestId("editing-clip-input") as HTMLInputElement).disabled,
      ).toBe(true);
    });
  });

  it("shows no allowance line at all on an unlimited plan", async () => {
    // `Infinity` serialises to null through JSON, so an unlimited plan arrives
    // with no numeric limit and must add no noise to the form.
    stubPlan(null);
    render(<EditingSendForm canMutate onSent={vi.fn()} />);
    await screen.findByTestId("editing-clip-dropzone");
    expect(screen.queryByTestId("editing-upload-allowance")).toBeNull();
  });
});
