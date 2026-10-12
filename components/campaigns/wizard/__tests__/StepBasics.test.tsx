// @vitest-environment jsdom
/**
 * StepBasics — name & color, and NOT the create moment any more.
 *
 * Owner, 2026-08-26: *"if a ugc deal is in the middle of creation but doesnt
 * finish it shouldnt show up it should be discarded"*. This step used to POST
 * /api/campaigns, which is precisely how a creator who typed a name and walked
 * away left a real, listed, allowance-consuming UGC Deal behind. The
 * adversarial focus is therefore inverted: NOTHING may reach the network from
 * here, the typed values must reach the parent instead, and a revisit (the row
 * now exists, created further along) must PATCH rather than create a second one.
 *
 * The server-rejection paths (409 duplicate name, 403 plan cap, malformed 2xx)
 * moved with the write itself — they are covered on the driver, at the
 * persistence boundary, in CreateCampaignWizard.flow.test.tsx.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { StepBasics } from "@/components/campaigns/wizard/StepBasics";

interface FetchCall {
  url: string;
  init?: RequestInit;
}

let calls: FetchCall[];

function mockFetch() {
  calls = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url, init });
      return { ok: true, status: 200, json: async () => ({}) } as Response;
    }) as unknown as typeof fetch,
  );
}

/** A well-formed campaign row, for the revisit (post-creation) cases. */
function existingCampaign(overrides: Record<string, unknown> = {}) {
  return {
    id: "new1",
    name: "Study Content",
    color: "#2563eb",
    brandId: null,
    defaultHashtags: null,
    dailyVideos: 1,
    paymentPerVideo: null,
    basePayMinViews: 0,
    viewBonuses: null,
    viewBonusMode: "REPLACE" as const,
    cpmRate: null,
    cpmViewUnit: 1000,
    cpmCapViews: null,
    cpmTiers: null,
    cpmMinViews: null,
    cpmMode: "ADD" as const,
    tierEvaluationMode: "PER_VIDEO" as const,
    viewAggregationMode: "HIGHEST" as const,
    viewFreezeDays: null,
    retainerEnabled: false,
    retainerAmount: null,
    flatRateEnabled: false,
    flatRateAmount: null,
    requiredPlatforms: [] as string[],
    boostedFacebookCrosspost: true,
    ...overrides,
  };
}

describe("StepBasics", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    mockFetch();
  });

  it("disables Continue and writes nothing while the name is empty", async () => {
    const onNext = vi.fn();
    render(<StepBasics onNext={onNext} />);

    const button = screen.getByRole("button", { name: /continue/i });
    expect(button).toBeDisabled();

    await userEvent.click(button);
    expect(calls).toHaveLength(0);
    expect(onNext).not.toHaveBeenCalled();
  });

  it("does not advance for a whitespace-only name", async () => {
    const onNext = vi.fn();
    render(<StepBasics onNext={onNext} />);

    await userEvent.type(screen.getByLabelText(/UGC deal name/i), "   ");
    expect(screen.getByRole("button", { name: /continue/i })).toBeDisabled();
    expect(calls).toHaveLength(0);
    expect(onNext).not.toHaveBeenCalled();
  });

  it("PERSISTS NOTHING: Continue reports the trimmed name/color to the parent and advances, with no request at all", async () => {
    const onNext = vi.fn();
    const onDraftChange = vi.fn();
    const onSave = vi.fn(async () => null);
    render(
      <StepBasics
        onNext={onNext}
        onDraftChange={onDraftChange}
        onSave={onSave}
      />,
    );

    await userEvent.type(
      screen.getByLabelText(/UGC deal name/i),
      "  Study Content  ",
    );
    await userEvent.click(screen.getByRole("button", { name: /continue/i }));

    await waitFor(() => expect(onNext).toHaveBeenCalledTimes(1));

    // The whole point: no POST, no PATCH, nothing. An abandoned wizard that
    // got this far leaves zero rows behind.
    expect(calls).toHaveLength(0);
    expect(onSave).not.toHaveBeenCalled();

    // The trimmed name reached the parent, which is what the eventual single
    // create is built from.
    expect(onDraftChange).toHaveBeenLastCalledWith("Study Content", "#2563eb");
  });

  it("never offers a Create button — the label is Continue whether or not a row exists yet", () => {
    const { unmount } = render(<StepBasics />);
    expect(
      screen.queryByRole("button", { name: /create UGC deal/i }),
    ).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /continue/i })).toBeInTheDocument();
    unmount();

    render(<StepBasics campaign={existingCampaign()} />);
    expect(
      screen.queryByRole("button", { name: /create UGC deal/i }),
    ).not.toBeInTheDocument();
  });

  it("REVISIT: with a row already created, a changed name PATCHes through onSave (never a second create)", async () => {
    const onNext = vi.fn();
    const onSave = vi.fn(async () => null);
    render(
      <StepBasics campaign={existingCampaign()} onSave={onSave} onNext={onNext} />,
    );

    const input = screen.getByLabelText(/UGC deal name/i);
    await userEvent.clear(input);
    await userEvent.type(input, "Renamed");
    await userEvent.click(screen.getByRole("button", { name: /continue/i }));

    await waitFor(() => expect(onNext).toHaveBeenCalledTimes(1));
    expect(onSave).toHaveBeenCalledWith({ name: "Renamed", color: "#2563eb" });
    // No direct network call from this step, ever.
    expect(calls).toHaveLength(0);
  });

  it("REVISIT: an unchanged name/color writes nothing and just advances", async () => {
    const onNext = vi.fn();
    const onSave = vi.fn(async () => null);
    render(
      <StepBasics campaign={existingCampaign()} onSave={onSave} onNext={onNext} />,
    );

    await userEvent.click(screen.getByRole("button", { name: /continue/i }));

    await waitFor(() => expect(onNext).toHaveBeenCalledTimes(1));
    expect(onSave).not.toHaveBeenCalled();
  });

  it("REVISIT: a save failure surfaces the message and does NOT advance", async () => {
    const onNext = vi.fn();
    const onSave = vi.fn(async () => "A UGC deal with that name already exists");
    render(
      <StepBasics campaign={existingCampaign()} onSave={onSave} onNext={onNext} />,
    );

    const input = screen.getByLabelText(/UGC deal name/i);
    await userEvent.clear(input);
    await userEvent.type(input, "Dupe");
    await userEvent.click(screen.getByRole("button", { name: /continue/i }));

    await waitFor(() =>
      expect(screen.getByRole("alert")).toHaveTextContent(/already exists/i),
    );
    expect(onNext).not.toHaveBeenCalled();
  });
});
