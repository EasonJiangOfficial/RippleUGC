// @vitest-environment jsdom
/**
 * The portfolio form's dropdowns are the app's standard Select (owner
 * 2026-10-29: "the ui need to match"). These pin what each pick SENDS: the
 * handle platform row, the per-screenshot CategorySelect, and the connected
 * accounts picker's per-video category. They share PORTFOLIO_CATEGORY_OPTIONS.
 */
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";

import { pickOption, openOptions, closeOptions, selectedText } from "@/__tests__/helpers/select-field";
import { HandlesStep, ViralStep } from "@/components/portfolio/FormSteps";
import { ConnectedAccountsPicker } from "@/components/portfolio/ConnectedAccountsPicker";
import type { PortfolioDraft } from "@/components/portfolio/usePortfolioDraft";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("HandlesStep · platform", () => {
  it("picking a platform patches ONLY that row's platform", async () => {
    const update = vi.fn();
    const draft = {
      handles: [
        { platform: "TIKTOK", handle: "a" },
        { platform: "INSTAGRAM", handle: "b" },
      ],
    } as unknown as PortfolioDraft;
    render(<HandlesStep draft={draft} update={update} errors={{}} />);
    const trigger = screen.getByLabelText("Platform for handle 1");
    expect(selectedText(trigger)).toBe("TIKTOK");
    expect(openOptions(trigger).map((o) => o.textContent)).toEqual([
      "TIKTOK",
      "INSTAGRAM",
      "YOUTUBE",
      "OTHER",
    ]);
    closeOptions();
    await pickOption(screen.getByLabelText("Platform for handle 1"), "YOUTUBE");
    expect(update).toHaveBeenCalledTimes(1);
    expect(update).toHaveBeenCalledWith({
      handles: [
        { platform: "YOUTUBE", handle: "a" },
        { platform: "INSTAGRAM", handle: "b" },
      ],
    });
  });
});

describe("ViralStep · CategorySelect", () => {
  it("picking a category sets it on that screenshot", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ accounts: [], items: [] }) })),
    );
    const update = vi.fn();
    const draft = {
      viralScreenshots: [{ storagePath: "u/shot-one.png" }],
    } as unknown as PortfolioDraft;
    render(<ViralStep draft={draft} update={update} errors={{}} />);
    const trigger = screen.getByLabelText("Category for screenshot 1");
    expect(selectedText(trigger)).toBe("Normal");
    await pickOption(trigger, "Engagement");
    const patch = update.mock.calls.at(-1)![0] as PortfolioDraft;
    expect(patch.viralScreenshots?.[0]).toMatchObject({
      storagePath: "u/shot-one.png",
      category: "ENGAGEMENT",
    });
  });
});

describe("ConnectedAccountsPicker · per-video category", () => {
  it("picking a category calls onCategoryChange(videoId, category)", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        if (String(url).includes("top-videos")) {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              items: [
                { id: "v1", platform: "TIKTOK", brand: null, viewsDisplay: "1.2M", thumbnailUrl: "" },
              ],
            }),
          };
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({
            accounts: [
              {
                id: "a1",
                platform: "TIKTOK",
                username: "alice",
                displayName: null,
                profilePictureUrl: null,
                followersCount: null,
                postCount: 3,
                brandName: null,
                campaignName: null,
              },
            ],
          }),
        };
      }),
    );
    const onCategoryChange = vi.fn();
    render(
      <ConnectedAccountsPicker
        selectedIds={["a1"]}
        onChange={vi.fn()}
        max={3}
        categories={{}}
        onCategoryChange={onCategoryChange}
      />,
    );
    const trigger = await screen.findByLabelText("Category for linked video v1");
    expect(selectedText(trigger)).toBe("Normal");
    await pickOption(trigger, "Example UGC");
    expect(onCategoryChange).toHaveBeenCalledTimes(1);
    expect(onCategoryChange).toHaveBeenCalledWith("v1", "EXAMPLE");
  });
});
