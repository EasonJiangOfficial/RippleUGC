// @vitest-environment jsdom
/**
 * The Plan path's `assets` step, and the editor's download of what it produced.
 *
 * Owner, 2026-08-03:
 *   *"if someone clicks the plan mode they should be able to upload assets…
 *   for an optional auto editing stage, have a toggle for people to enable it."*
 *   *"on the editor side when they take the job they should be able to download
 *   all the assets."*
 *
 * The step machine, the auto-edit lifecycle, the access predicate and the
 * signing layer each have their own file. This one pins the two things only
 * the RENDERED components can be wrong about:
 *
 *   1. THE TOGGLE IS OFF WHEN IT APPEARS, and it does not appear at all until
 *      there is something to auto-edit.
 *   2. THE DOWNLOADS ARE ON THE CLAIMED ROW AND NOWHERE ELSE — a pool row the
 *      editor has not taken offers no way to get the creator's footage.
 */
import { describe, it, expect, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("@/lib/toast-context", () => ({
  useToast: () => ({
    success: vi.fn(),
    error: vi.fn(),
    warning: vi.fn(),
    info: vi.fn(),
    dismiss: vi.fn(),
  }),
}));

import { ComposerAssetsStep } from "@/components/posts/composer/ComposerAssetsStep";
import type { EditRequestGateDto } from "@/components/editing/edit-request-dto";
import {
  EditorMarketplaceBoard,
  type EditorMarketplaceQueueDto,
  type EditorRequestDto,
} from "@/components/editor/EditorMarketplaceBoard";

const ELIGIBLE: EditRequestGateDto = {
  plan: "MAX",
  planEligible: true,
  creditMetered: true,
  balanceCredits: 50,
  requiredCredits: 4,
  accountStatus: "ACTIVE",
};

const A_CLIP = {
  storagePath: "edit-requests/u1/abc/b-roll.mp4",
  filename: "b-roll.mp4",
  kind: "VIDEO" as const,
  sizeBytes: 5_000_000,
};
const A_SOUND = {
  storagePath: "edit-requests/u1/abc/whoosh.wav",
  filename: "whoosh.wav",
  kind: "AUDIO" as const,
  sizeBytes: 240_000,
};

function renderStep(over: Partial<React.ComponentProps<typeof ComposerAssetsStep>> = {}) {
  const props = {
    gate: ELIGIBLE,
    hasReferenceVideo: true,
    assets: [],
    autoEdit: false,
    uploading: false,
    error: null,
    onPickFiles: vi.fn(),
    onRemove: vi.fn(),
    onToggleAutoEdit: vi.fn(),
    ...over,
  };
  return { props, ...render(<ComposerAssetsStep {...props} />) };
}

const toggle = () =>
  screen.queryByRole("checkbox", { name: /automatic first pass/i });

describe("the auto-edit toggle", () => {
  it("does NOT exist until at least one file is attached", () => {
    // A control with no subject. Showing it before anything is attached is the
    // "overwhelm the user" failure the whole step machine exists to avoid.
    renderStep({ assets: [] });
    expect(toggle()).toBeNull();
  });

  it("appears once material is attached, and is OFF", () => {
    // ⚠️ THE DEFAULT. The owner said "optional… have a toggle for people to
    // ENABLE it". A checked-by-default box would run an automated edit on
    // someone's raw footage because they did not notice a tick.
    renderStep({ assets: [A_CLIP] });
    const box = toggle();
    expect(box).toBeTruthy();
    expect((box as HTMLInputElement).checked).toBe(false);
  });

  it("reports the creator's choice upward rather than owning it", async () => {
    const user = userEvent.setup();
    const { props } = renderStep({ assets: [A_CLIP] });
    await user.click(toggle()!);
    expect(props.onToggleAutoEdit).toHaveBeenCalledWith(true);
    // Still unchecked — the parent owns the value, so this cannot drift out of
    // sync with what is actually submitted.
    expect((toggle() as HTMLInputElement).checked).toBe(false);
  });

  it("renders checked when the parent says so", () => {
    renderStep({ assets: [A_CLIP], autoEdit: true });
    expect((toggle() as HTMLInputElement).checked).toBe(true);
  });

  it("says what OFF means, not only what ON means", () => {
    // A toggle whose off-state is unexplained reads as broken.
    renderStep({ assets: [A_CLIP] });
    expect(screen.getByText(/Leave this off/i)).toBeTruthy();
  });
});

describe("the uploader admits sound effects, and says so", () => {
  it("names sound effects in the copy and in the accept attribute", () => {
    // AUDIO is the one ingredient family nothing in this app accepted before
    // the marketplace, so a creator has no reason to assume it is allowed.
    const { container } = renderStep();
    expect(screen.getByText(/sound effects/i)).toBeTruthy();
    const input = container.querySelector('input[type="file"]');
    expect(input).toBeTruthy();
    const accept = input!.getAttribute("accept") ?? "";
    expect(accept).toContain("audio/wav");
    expect(accept).toContain("audio/mpeg");
    expect(accept).toContain("image/png");
    expect(accept).toContain("video/mp4");
    // …and still not the scriptable one.
    expect(accept).not.toContain("svg");
  });

  it("lists a staged sound effect with its size and a way to remove it", async () => {
    const user = userEvent.setup();
    const { props } = renderStep({ assets: [A_CLIP, A_SOUND] });
    expect(screen.getByText("whoosh.wav")).toBeTruthy();
    expect(screen.getByText(/234 KB|240 KB/)).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "Remove whoosh.wav" }));
    expect(props.onRemove).toHaveBeenCalledWith(A_SOUND.storagePath);
  });
});

describe("the step refuses honestly instead of offering a doomed uploader", () => {
  it("explains a missing reference INSTEAD of taking files", () => {
    // Q12.3 makes the reference video NOT NULL in the database, so an upload
    // accepted here could never be sent. This is the "the button always 404s"
    // shape that lib/editor/ingredients.ts exists to prevent.
    renderStep({ hasReferenceVideo: false });
    expect(screen.getByText("Pick a reference first")).toBeTruthy();
    const button = screen.getByRole("button", { name: /Add images, clips or sound/i });
    expect((button as HTMLButtonElement).disabled).toBe(true);
  });

  it("explains an ineligible plan, and never shows a credit upsell for it", () => {
    // Q8: a plan that is not credit-metered must never see a credit check.
    renderStep({
      gate: { ...ELIGIBLE, planEligible: false, plan: "LITE", creditMetered: false },
    });
    expect(screen.getByText("Editing requests are on Pro and Max")).toBeTruthy();
    expect(screen.queryByText(/more credit/i)).toBeNull();
  });

  it("explains a shortfall with the real number", () => {
    renderStep({ gate: { ...ELIGIBLE, balanceCredits: 1, requiredCredits: 4 } });
    expect(screen.getByText("You need 3 more credits")).toBeTruthy();
  });

  it("hides the toggle whenever the step is refusing", () => {
    // Otherwise a creator opts into an automated pass on a request that cannot
    // be sent at all.
    renderStep({ assets: [A_CLIP], hasReferenceVideo: false });
    expect(toggle()).toBeNull();
  });
});

// ═══════════════════════════════════════════════════════════════════════════

function editorRow(over: Partial<EditorRequestDto> = {}): EditorRequestDto {
  return {
    id: "er_1",
    creatorUserId: "u1",
    creatorName: "Sunny",
    brandId: null,
    title: "A planned video",
    caption: null,
    notes: null,
    referenceVideoId: "ref_1",
    assetCount: 2,
    status: "CLAIMED",
    cancelReason: null,
    cancelledAt: null,
    claimedAt: new Date().toISOString(),
    claimDeadlineAt: new Date(Date.now() + 3_600_000).toISOString(),
    deliveryDeadlineAt: new Date(Date.now() + 7_200_000).toISOString(),
    deliveredAt: null,
    deliveryNote: null,
    hasDelivery: false,
    mine: true,
    reclaimCount: 0,
    createdAt: new Date().toISOString(),
    // This suite is about the INGREDIENT DOWNLOAD, not the clocks — a request
    // raised from the standalone board has no planner row, which is also the
    // most common real shape.
    scheduledAt: null,
    ...over,
  };
}

function queue(over: Partial<EditorMarketplaceQueueDto> = {}): EditorMarketplaceQueueDto {
  return {
    available: [],
    claimed: [],
    delivered: [],
    lapsed: [],
    scope: { globalScope: true, active: true, actingBrandId: null },
    // Headroom, so nothing in this suite is disabled by the 6-job cap. A
    // fixture defaulting to at-capacity would silently turn every download
    // assertion here into an assertion about the cap.
    capacity: { activeClaims: 1, maxActiveClaims: 6, atCapacity: false },
    ...over,
  };
}

const BUNDLE = {
  editRequestId: "er_1",
  expiresInSeconds: 300,
  assets: [
    {
      id: "a1",
      kind: "VIDEO",
      filename: "b-roll.mp4",
      contentType: "video/mp4",
      sizeBytes: 5_000_000,
      url: "https://signed/b-roll.mp4",
      unavailableReason: null,
    },
    {
      id: "a2",
      kind: "AUDIO",
      filename: "whoosh.wav",
      contentType: "audio/wav",
      sizeBytes: 240_000,
      url: "https://signed/whoosh.wav",
      unavailableReason: null,
    },
  ],
};

describe("the editor downloads the material ONLY once they hold the job", () => {
  it("offers no download control on a POOL row", () => {
    // "when they take the job" is the security requirement, and the UI must not
    // even suggest otherwise. The server refuses anyway — this stops the editor
    // being offered something that will 404.
    render(
      <EditorMarketplaceBoard
        queue={queue({
          available: [editorRow({ status: "AVAILABLE", mine: false, claimedAt: null })],
        })}
        onLoadAssets={vi.fn()}
      />,
    );
    expect(screen.queryByTestId("editor-assets")).toBeNull();
    expect(screen.queryByTestId("editor-assets-load")).toBeNull();
  });

  it("mints links ON PRESS, not with the queue", async () => {
    // Every URL is a five-minute bearer token. Pre-minting them for every
    // claimed job on every page load hands out live capabilities nobody asked
    // for, and they expire before the editor clicks.
    const user = userEvent.setup();
    const onLoadAssets = vi.fn(async () => BUNDLE);
    render(
      <EditorMarketplaceBoard
        queue={queue({ claimed: [editorRow()] })}
        onLoadAssets={onLoadAssets}
      />,
    );

    expect(onLoadAssets).not.toHaveBeenCalled();
    expect(screen.queryByTestId("editor-asset-download")).toBeNull();

    await user.click(screen.getByTestId("editor-assets-load"));
    await waitFor(() => expect(onLoadAssets).toHaveBeenCalledWith("er_1"));

    const links = await screen.findAllByTestId("editor-asset-download");
    expect(links).toHaveLength(2);
    expect(links[0]!.getAttribute("href")).toBe("https://signed/b-roll.mp4");
    // The browser saves it under the creator's own filename.
    expect(links[0]!.getAttribute("download")).toBe("b-roll.mp4");
  });

  it("shows kind, filename and size BEFORE the download", async () => {
    const user = userEvent.setup();
    render(
      <EditorMarketplaceBoard
        queue={queue({ claimed: [editorRow()] })}
        onLoadAssets={vi.fn(async () => BUNDLE)}
      />,
    );
    await user.click(screen.getByTestId("editor-assets-load"));
    await screen.findAllByTestId("editor-asset-row");

    expect(screen.getByText("whoosh.wav")).toBeTruthy();
    expect(screen.getByText("AUDIO")).toBeTruthy();
    expect(screen.getByText("VIDEO")).toBeTruthy();
    expect(screen.getByText("5 MB")).toBeTruthy();
  });

  it("offers ONE 'download all' action and states the expiry", async () => {
    const user = userEvent.setup();
    render(
      <EditorMarketplaceBoard
        queue={queue({ claimed: [editorRow()] })}
        onLoadAssets={vi.fn(async () => BUNDLE)}
      />,
    );
    await user.click(screen.getByTestId("editor-assets-load"));

    const all = await screen.findByTestId("editor-assets-download-all");
    expect(all.textContent).toContain("Download all 2");
    // A link that quietly stops working reads as broken; saying so reads as a
    // deliberate protection.
    expect(screen.getByText(/Links expire in 5 min/i)).toBeTruthy();
  });

  it("keeps the good files downloadable when ONE cannot be signed", async () => {
    // The `getPublicUrl`-throwing-inside-a-map failure, at the UI layer.
    const user = userEvent.setup();
    render(
      <EditorMarketplaceBoard
        queue={queue({ claimed: [editorRow()] })}
        onLoadAssets={vi.fn(async () => ({
          ...BUNDLE,
          assets: [
            BUNDLE.assets[0]!,
            { ...BUNDLE.assets[1]!, url: null, unavailableReason: "SIGN_FAILED" as const },
          ],
        }))}
      />,
    );
    await user.click(screen.getByTestId("editor-assets-load"));

    expect(await screen.findAllByTestId("editor-asset-download")).toHaveLength(1);
    expect(screen.getByTestId("editor-asset-unavailable")).toBeTruthy();
    // The metadata still renders, so the editor knows WHICH file is missing.
    expect(screen.getByText("whoosh.wav")).toBeTruthy();
    // One usable file is not a "download all".
    expect(screen.queryByTestId("editor-assets-download-all")).toBeNull();
  });

  it("says so plainly when the creator attached nothing", async () => {
    render(
      <EditorMarketplaceBoard
        queue={queue({ claimed: [editorRow({ assetCount: 0 })] })}
        onLoadAssets={vi.fn()}
      />,
    );
    expect(screen.getByTestId("editor-assets-none")).toBeTruthy();
    expect(screen.queryByTestId("editor-assets-load")).toBeNull();
  });

  it("reports a refusal without pretending it succeeded", async () => {
    const user = userEvent.setup();
    render(
      <EditorMarketplaceBoard
        queue={queue({ claimed: [editorRow()] })}
        onLoadAssets={vi.fn(async () => null)}
      />,
    );
    await user.click(screen.getByTestId("editor-assets-load"));
    expect(await screen.findByText(/aren't available to you/i)).toBeTruthy();
    expect(screen.queryByTestId("editor-asset-download")).toBeNull();
  });
});
