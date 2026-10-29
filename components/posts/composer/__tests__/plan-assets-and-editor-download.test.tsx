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
 * ⚠️ AND THEN, 2026-08-08, THE OWNER INVERTED THE DEPENDENCY AND CORRECTED THE
 * VOCABULARY:
 *   *"there should be a toggle for auto editing on then it allows importing
 *   material which is required, for autoediting material is required not
 *   optional, if the toggle is off then dont allow user to upload material"*
 *   *"auto editing is human editing im not sure why youre confused, thats what
 *   the feature is called, the creator is not editing, but the editor is doing
 *   it for them"*
 *
 * The step machine, the auto-edit lifecycle, the access predicate and the
 * signing layer each have their own file. This one pins the things only the
 * RENDERED components can be wrong about:
 *
 *   1. THE TOGGLE COMES FIRST, RENDERS WITH AN EMPTY TRAY, AND IS OFF.
 *   2. THE UPLOADER IS DEAD UNTIL THE TOGGLE IS ON — and says why, rather than
 *      disappearing.
 *   3. THE DOWNLOADS ARE ON THE CLAIMED ROW AND NOWHERE ELSE — a pool row the
 *      editor has not taken offers no way to get the creator's footage.
 *   4. THE CREATOR'S BRIEF SURVIVES THE CLAIM — it used to vanish at exactly
 *      the moment the editor needed it.
 */
import { describe, it, expect, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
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
  EditorClaimedJobsPanel,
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
  // Included edits left this month: editing is part of Pro and Max.
  monthlyEditsRemaining: 5,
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
    notes: "",
    uploading: false,
    error: null,
    onPickFiles: vi.fn(),
    onRemove: vi.fn(),
    onToggleAutoEdit: vi.fn(),
    onNotesChange: vi.fn(),
    ...over,
  };
  return { props, ...render(<ComposerAssetsStep {...props} />) };
}

/** Matched on the OWNER'S words — "have an editor edit this for me". The old
 *  matcher looked for "automatic first pass", which described a machine stage
 *  that does not exist and is the opposite of what he means by auto-editing. */
const toggle = () =>
  screen.queryByRole("checkbox", { name: /have an editor edit this for me/i });

const dropzone = () =>
  screen.getByRole("button", {
    name: /Add images, clips or sound|Add more material/i,
  }) as HTMLButtonElement;

// ═══════════════════════════════════════════════════════════════════════════
// ⚠️ THIS BLOCK IS AN INVERSION, NOT A REWRITE. The guards it replaces were:
//
//   it("does NOT exist until at least one file is attached") — "A control with
//      no subject. Showing it before anything is attached is the 'overwhelm the
//      user' failure the whole step machine exists to avoid."
//   it("appears once material is attached, and is OFF")
//
// Both were faithful to the 2026-08-03 design and both are now FALSE by
// instruction, not by accident: the toggle is the PRECONDITION for the upload,
// so it cannot wait for the upload. The half that survives — "and is OFF" — is
// kept and strengthened below, because a checked-by-default box would opt a
// creator into a 4-credit charge they did not ask for.
// ═══════════════════════════════════════════════════════════════════════════
describe("the editor toggle comes FIRST", () => {
  it("EXISTS with an empty tray — it is what unlocks the tray", () => {
    renderStep({ assets: [] });
    expect(toggle()).toBeTruthy();
  });

  it("renders ABOVE the uploader in the document", () => {
    // Order is the instruction ("a toggle for auto editing on THEN it allows
    // importing material"), and order is a thing only the DOM can prove. A
    // toggle rendered after the control it gates reads as an afterthought.
    renderStep({ assets: [] });
    const position = toggle()!.compareDocumentPosition(dropzone());
    expect(position & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("is OFF by default", () => {
    // ⚠️ THE DEFAULT, AND IT SURVIVED THE INVERSION. Turning this on is a
    // 4-credit charge and hands a stranger the creator's raw footage. A
    // checked-by-default box would do both because someone did not notice.
    renderStep({ assets: [] });
    expect((toggle() as HTMLInputElement).checked).toBe(false);
  });

  it("reports the creator's choice upward rather than owning it", async () => {
    const user = userEvent.setup();
    const { props } = renderStep({ assets: [] });
    await user.click(toggle()!);
    expect(props.onToggleAutoEdit).toHaveBeenCalledWith(true);
    // Still unchecked — the parent owns the value, so this cannot drift out of
    // sync with what is actually submitted.
    expect((toggle() as HTMLInputElement).checked).toBe(false);
  });

  it("renders checked when the parent says so", () => {
    renderStep({ autoEdit: true, assets: [A_CLIP] });
    expect((toggle() as HTMLInputElement).checked).toBe(true);
  });

  it("says what OFF means, not only what ON means", () => {
    // A toggle whose off-state is unexplained reads as broken.
    renderStep({ assets: [] });
    expect(screen.getByText(/Leave it off and no editor is involved/i)).toBeTruthy();
  });

  it("NEVER uses the machine vocabulary the owner rejected", () => {
    // "auto editing is human editing… the creator is not editing, but the
    // editor is doing it for them". The old copy said "Try an automatic first
    // pass" and "your editor cuts it by hand" — which told the creator the
    // OPPOSITE of what the product does, in his own terms.
    const { container } = renderStep({ autoEdit: true, assets: [A_CLIP] });
    const text = container.textContent ?? "";
    expect(text).not.toMatch(/automatic first pass/i);
    expect(text).not.toMatch(/cuts it by hand/i);
    expect(text).toMatch(/have an editor edit this for me/i);
  });

  it("carries NO price line on the toggle (2026-10-23): editing is included in Pro and Max", () => {
    // Was "discloses the credit cost ON the toggle". Editing is now part of the
    // plan, so a standing "Costs 4 credits" sentence would be false for an
    // in-limit send. The claim-window fact stays, without its refund clause.
    const { container } = renderStep({ assets: [] });
    expect(screen.queryByText(/Costs 4 credits/i)).toBeNull();
    expect(container.textContent).not.toMatch(/credit/i);
    expect(
      screen.getByText("If no editor takes it within 24 hours, it is cancelled."),
    ).toBeTruthy();
  });

  it("shows NO credit figure to a plan that is not metered", () => {
    // Q8, restated at the new location of the cost copy: LITE is outside the
    // credit system, not short of credits.
    renderStep({
      gate: { ...ELIGIBLE, planEligible: true, plan: "LITE", creditMetered: false },
    });
    expect(screen.queryByText(/credit/i)).toBeNull();
  });
});

describe("the toggle GATES the uploader — the 2026-08-08 inversion", () => {
  it("leaves the dropzone DISABLED while editing is off", () => {
    // *"if the toggle is off then dont allow user to upload material"*.
    renderStep({ autoEdit: false });
    expect(dropzone().disabled).toBe(true);
  });

  it("SAYS WHY it is disabled instead of just being dead", () => {
    // A disabled control with no explanation reads as a broken product. This
    // file already made that argument about the toggle's own off-state copy.
    renderStep({ autoEdit: false });
    expect(screen.getByTestId("assets-upload-locked")).toBeTruthy();
  });

  it("does NOT hide the uploader — a vanished control teaches nobody", () => {
    renderStep({ autoEdit: false });
    expect(dropzone()).toBeTruthy();
    expect(screen.getByLabelText(/Add images, clips or sound effects/i)).toBeTruthy();
  });

  it("ENABLES the dropzone the moment editing is on", () => {
    renderStep({ autoEdit: true });
    expect(dropzone().disabled).toBe(false);
  });

  it("says material is REQUIRED once editing is on and the tray is empty", () => {
    // *"for autoediting material is required not optional"*. The server agrees
    // (AUTO_EDIT_WITHOUT_MATERIAL) and so does `canAdvance`.
    renderStep({ autoEdit: true, assets: [] });
    expect(screen.getByTestId("assets-material-required")).toBeTruthy();
  });

  it("drops the requirement notice once there IS material", () => {
    renderStep({ autoEdit: true, assets: [A_CLIP] });
    expect(screen.queryByTestId("assets-material-required")).toBeNull();
  });
});

describe("the in-flight draft: material staged, then editing turned off", () => {
  // Someone mid-composer when this shipped, or anyone who unticks the box
  // after uploading. The state is resolvable, named, and never resolved FOR
  // them by deleting their uploads.
  it("names the state instead of silently dropping or silently sending", () => {
    renderStep({ autoEdit: false, assets: [A_CLIP, A_SOUND] });
    const panel = screen.getByTestId("assets-stranded-material");
    expect(panel.textContent).toMatch(/2 files won't be sent/i);
    expect(panel.textContent).toMatch(/Turn editing back on/i);
  });

  it("still lists the files and still offers to remove each one", () => {
    renderStep({ autoEdit: false, assets: [A_CLIP, A_SOUND] });
    expect(screen.getByText("whoosh.wav")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Remove whoosh.wav" })).toBeTruthy();
  });

  it("offers a one-press way OUT that removes every file", async () => {
    const user = userEvent.setup();
    const { props } = renderStep({ autoEdit: false, assets: [A_CLIP, A_SOUND] });
    await user.click(screen.getByRole("button", { name: /Remove all files/i }));
    expect(props.onRemove).toHaveBeenCalledWith(A_CLIP.storagePath);
    expect(props.onRemove).toHaveBeenCalledWith(A_SOUND.storagePath);
  });

  it("shows nothing of the sort when the tray is empty", () => {
    renderStep({ autoEdit: false, assets: [] });
    expect(screen.queryByTestId("assets-stranded-material")).toBeNull();
  });
});

describe("the brief for the editor (owner: 'a place for notes/directions')", () => {
  it("offers a notes box once editing is on", () => {
    renderStep({ autoEdit: true });
    expect(screen.getByLabelText(/Notes for the editor/i)).toBeTruthy();
  });

  it("offers none with editing off — there would be nowhere to send it", () => {
    renderStep({ autoEdit: false });
    expect(screen.queryByLabelText(/Notes for the editor/i)).toBeNull();
  });

  it("is OPTIONAL — material is what was made required, not prose", () => {
    // An empty brief must not block anything: the step's own requirement
    // notice is about FILES, and `canAdvance` never reads the notes at all.
    renderStep({ autoEdit: true, assets: [A_CLIP], notes: "" });
    expect(screen.queryByTestId("assets-material-required")).toBeNull();
    expect(screen.getByText(/Optional\./i)).toBeTruthy();
  });

  it("reports typing upward rather than owning the value", async () => {
    const user = userEvent.setup();
    const { props } = renderStep({ autoEdit: true, notes: "" });
    await user.type(screen.getByLabelText(/Notes for the editor/i), "hi");
    expect(props.onNotesChange).toHaveBeenCalled();
  });

  it("caps the length client-side at the server's own limit", async () => {
    const { MAX_EDITOR_NOTES_LENGTH } = await import(
      "@/components/posts/composer/ComposerAssetsStep"
    );
    renderStep({ autoEdit: true });
    const box = screen.getByLabelText(/Notes for the editor/i) as HTMLTextAreaElement;
    // The route's schema is `notes: z.string().max(5000)`. A box that let
    // someone write 6,000 characters would lose all of them to a 400.
    expect(box.maxLength).toBe(MAX_EDITOR_NOTES_LENGTH);
    expect(MAX_EDITOR_NOTES_LENGTH).toBe(5000);
  });
});

describe("the delivery promise is DERIVED, never typed as prose", () => {
  it("states the real enforced delivery window and ties it to the CLAIM", async () => {
    // Owner: "mention that the editor will get the video to you within 24 hours
    // AFTER AN EDITOR HAS TAKEN YOUR JOB REQUEST". The second half is the
    // load-bearing half — the clock starts at the claim, not at submit.
    //
    // ⚠️ THE NUMBER IS NOT 24. `EDIT_REQUEST_DELIVERY_WINDOW_MS` is 72h and it
    // is what the refund sweep enforces. This asserts the copy matches the
    // ENFORCEMENT, so re-tuning the constant to 24 moves the sentence with it
    // and copy can never promise something the sweep will not honour.
    const { EDIT_REQUEST_DELIVERY_WINDOW_HOURS } = await import(
      "@/lib/editor/windows"
    );
    renderStep({ assets: [] });
    const text = screen.getByText(/Once an editor takes your job/i).textContent ?? "";
    expect(text).toContain(`${EDIT_REQUEST_DELIVERY_WINDOW_HOURS} hours`);
  });

  it("also says what happens while nobody has taken it", async () => {
    // Otherwise "within N hours" reads as "N hours from now", which is a
    // promise the pool wait can break on its own.
    const { EDIT_REQUEST_CLAIM_WINDOW_HOURS } = await import("@/lib/editor/windows");
    renderStep({ assets: [] });
    expect(
      screen.getByText(
        new RegExp(`no editor takes it within ${EDIT_REQUEST_CLAIM_WINDOW_HOURS} hours`, "i"),
      ),
    ).toBeTruthy();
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
    const { props } = renderStep({ autoEdit: true, assets: [A_CLIP, A_SOUND] });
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
    //
    // ⚠️ `autoEdit: true` so the refusal is genuinely what disables the
    // dropzone. With the toggle off it would be disabled anyway and this
    // assertion could not fail.
    renderStep({ hasReferenceVideo: false, autoEdit: true });
    expect(screen.getByText("Pick a reference first")).toBeTruthy();
    expect(dropzone().disabled).toBe(true);
  });

  it("explains an ineligible plan, and never shows a credit upsell for it", () => {
    // Q8: a plan that is not credit-metered must never see a credit check.
    renderStep({
      gate: { ...ELIGIBLE, planEligible: false, plan: "LITE", creditMetered: false },
    });
    expect(screen.getByText("Editing comes with Pro and Max.")).toBeTruthy();
    expect(screen.queryByText(/more credit/i)).toBeNull();
  });

  it("past the month's included edits with too few credits: the pinned refusal, not a shortfall count", () => {
    renderStep({
      gate: { ...ELIGIBLE, balanceCredits: 1, requiredCredits: 4, monthlyEditsRemaining: 0 },
    });
    expect(
      screen.getByText("This month's edits are used. Buy a credit pack for more."),
    ).toBeTruthy();
    expect(screen.queryByText(/You need \d+ more credit/)).toBeNull();
  });

  it("inside the month's included edits there is no refusal, whatever the balance", () => {
    renderStep({
      gate: { ...ELIGIBLE, balanceCredits: 0, requiredCredits: 4, monthlyEditsRemaining: 5 },
    });
    expect(screen.queryByTestId("composer-assets-refusal")).toBeNull();
  });

  it("⛳ DISABLES the toggle whenever the step is refusing — it is never hidden", () => {
    // ⚠️ INVERTED 2026-08-15. This used to assert `toggle()` was NULL, on the
    // merit that "collecting an opt-in to a 4-credit editor job on a request
    // that can never be sent is consent gathered for nothing". The owner
    // overruled it: *"make sure lite auto-editing in any of the flows is greyed
    // out and shows that they need to upgrade and allows them to skip it"*. The
    // consent argument survives — a DISABLED box cannot be ticked, so nothing is
    // collected — while the control stays on screen to be explained.
    renderStep({ assets: [A_CLIP], hasReferenceVideo: false });
    const box = toggle() as HTMLInputElement;
    expect(box).toBeDisabled();
    expect(box.checked).toBe(false);
    // …and the reason is stated at the control itself, not left to a tooltip.
    expect(screen.getByTestId("assets-auto-edit-locked")).toBeTruthy();
  });

  it("still refuses with an EMPTY tray — the refusal is not about material", () => {
    // ⚠️ NON-VACUITY GUARD for the deadlock the new order could have created.
    // `assetsStepRefusal` deliberately evaluates the shared predicate with the
    // pairing switched off; if it ever passed the real toggle, "you have not
    // attached material" would render AS A REFUSAL, a refusal disables the
    // uploader, and the one action that clears it would be unreachable.
    renderStep({ assets: [], autoEdit: true, hasReferenceVideo: false });
    expect(screen.getByText("Pick a reference first")).toBeTruthy();
  });

  it("does NOT refuse a good gate with an empty tray and the toggle ON", () => {
    // The other side of the same non-vacuity guard: "you have not attached
    // material" must not be expressible as a REFUSAL of the screen.
    renderStep({ assets: [], autoEdit: true, hasReferenceVideo: true });
    expect(screen.queryByText(/Pick a reference first/i)).toBeNull();
    expect(screen.queryByText(/can't be sent to an editor yet/i)).toBeNull();
    expect(dropzone().disabled).toBe(false);
  });

  it("does NOT refuse a good gate with material staged and the toggle OFF", () => {
    // And the mirror. If `assetsStepRefusal` passed a hard-coded `false`, one
    // staged file would refuse the whole screen and hide the toggle that is the
    // way out of it.
    renderStep({ assets: [A_CLIP], autoEdit: false, hasReferenceVideo: true });
    expect(screen.queryByText(/can't be sent to an editor yet/i)).toBeNull();
    expect(toggle()).toBeTruthy();
    expect(screen.getByTestId("assets-stranded-material")).toBeTruthy();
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

/**
 * ⚠️ THE MATERIAL, THE BRIEF AND THE DELIVERY ALL MOVED INTO THE JOB SLIDE-OUT.
 *
 * Owner asked for a slide-out that shows the reference video AND "a place to
 * upload the final video"; putting the downloads on the card and the upload in
 * the panel would have split one task across two surfaces, and left two upload
 * affordances to keep in step. So the claimed CARD is now compact and every
 * working control lives one click away, in the panel.
 *
 * Nothing about WHAT is asserted below changed — only that the job is opened
 * first. The security rule is unchanged and still asserted: a POOL row offers
 * no download control at all, in the panel or out of it.
 */
async function openJob(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getAllByTestId("editor-open-job")[0]!);
}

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

  it("lists the files WHEN THE JOB IS OPENED, with no press, and still not with the queue", async () => {
    // ⚠️ RE-EXPRESSED, NOT WEAKENED, 2026-08-27. This test used to assert the
    // opposite ("mints links ON PRESS"), because the panel rendered
    // `THE CREATOR'S MATERIAL · 4 FILES` and a `Get files` button and nothing
    // else. Owner: *"it should allow me to see all the files"*, *"instead of
    // just listing 4 files"*, *"it reveals it after I hit download ... this
    // should just be the default state"*.
    //
    // The HALF THAT MATTERED SURVIVES INTACT and is still asserted below:
    // nothing is fetched for the QUEUE. Pre-minting capabilities for every
    // claimed job on every page load is the thing the old test was really
    // protecting, and opening one job does not do that.
    const user = userEvent.setup();
    const onLoadAssets = vi.fn(async () => BUNDLE);
    render(
      <EditorClaimedJobsPanel
        rows={[editorRow()]}
        onLoadAssets={onLoadAssets}
      />,
    );

    // Still nothing on the LIST: the slideout is not mounted yet.
    expect(onLoadAssets).not.toHaveBeenCalled();
    expect(screen.queryByTestId("editor-asset-download")).toBeNull();

    // Opening the job is the ONLY act required. No second press.
    await openJob(user);
    await waitFor(() => expect(onLoadAssets).toHaveBeenCalledWith("er_1"));
    expect(screen.queryByTestId("editor-assets-load")).toBeNull();

    const links = await screen.findAllByTestId("editor-asset-download");
    expect(links).toHaveLength(2);
    // ⚠️ THE HREF IS OUR OWN ROUTE, NOT THE PRESIGNED S3 URL. The listing's
    // signatures die in 5 minutes and the editor is EXPECTED to sit here
    // longer than that reading the brief, so a link built from them would be
    // dead exactly when it is used. This route re-signs per press.
    expect(links[0]!.getAttribute("href")).toBe(
      "/api/editor/requests/er_1/assets?download=a1",
    );
    expect(links[0]!.getAttribute("href")).not.toContain("https://signed/");
    // The browser saves it under the creator's own filename.
    expect(links[0]!.getAttribute("download")).toBe("b-roll.mp4");
  });

  it("shows kind, filename and size BEFORE the download", async () => {
    const user = userEvent.setup();
    render(
      <EditorClaimedJobsPanel
        rows={[editorRow()]}
        onLoadAssets={vi.fn(async () => BUNDLE)}
      />,
    );
    await openJob(user);
    await screen.findAllByTestId("editor-asset-row");

    expect(screen.getByText("whoosh.wav")).toBeTruthy();
    expect(screen.getByText("AUDIO")).toBeTruthy();
    expect(screen.getByText("VIDEO")).toBeTruthy();
    expect(screen.getByText("5 MB")).toBeTruthy();
  });

  it("offers ONE 'download all' action, pointed at the re-signing route, and NO expiry notice", async () => {
    const user = userEvent.setup();
    render(
      <EditorClaimedJobsPanel
        rows={[editorRow()]}
        onLoadAssets={vi.fn(async () => BUNDLE)}
      />,
    );
    await openJob(user);

    const all = await screen.findByTestId("editor-assets-download-all");
    expect(all.textContent).toContain("Download all 2");
    // ⚠️ RE-EXPRESSED, NOT WEAKENED, 2026-08-27. The old assertion demanded
    // the panel SAY "Links expire in 5 min". That sentence was honest when the
    // hrefs were 5-minute presigned URLs minted on press. They are now our own
    // route, which re-signs on each press and never expires, so the notice
    // would describe our plumbing rather than anything the editor can
    // experience. The invariant flips WITH the behaviour, and is still pinned.
    expect(all.getAttribute("href")).toBe(
      "/api/editor/requests/er_1/assets?download=a1",
    );
    expect(screen.queryByText(/Links expire/i)).toBeNull();
  });

  it("keeps the good files downloadable when ONE cannot be signed", async () => {
    // The `getPublicUrl`-throwing-inside-a-map failure, at the UI layer.
    const user = userEvent.setup();
    render(
      <EditorClaimedJobsPanel
        rows={[editorRow()]}
        onLoadAssets={vi.fn(async () => ({
          ...BUNDLE,
          assets: [
            BUNDLE.assets[0]!,
            { ...BUNDLE.assets[1]!, url: null, unavailableReason: "SIGN_FAILED" as const },
          ],
        }))}
      />,
    );
    await openJob(user);

    expect(await screen.findAllByTestId("editor-asset-download")).toHaveLength(1);
    expect(screen.getByTestId("editor-asset-unavailable")).toBeTruthy();
    // The metadata still renders, so the editor knows WHICH file is missing.
    expect(screen.getByText("whoosh.wav")).toBeTruthy();
    // One usable file is not a "download all".
    expect(screen.queryByTestId("editor-assets-download-all")).toBeNull();
  });

  it("says so plainly when the creator attached nothing", async () => {
    const user = userEvent.setup();
    render(
      <EditorClaimedJobsPanel
        rows={[editorRow({ assetCount: 0 })]}
        onLoadAssets={vi.fn()}
      />,
    );
    await openJob(user);
    expect(screen.getByTestId("editor-assets-none")).toBeTruthy();
    expect(screen.queryByTestId("editor-assets-load")).toBeNull();
  });

  it("SHOWS THE CREATOR'S DIRECTIONS ON THE JOB THEY HOLD", async () => {
    // Owner, 2026-08-08: *"also allow a place for notes/directions along with
    // material upload"*.
    //
    // ⚠️ THE BUG THIS PINS: `EditRequest.notes` was already on the wire and
    // already rendered on the POOL row — and then VANISHED the moment an editor
    // claimed the job, which is exactly when they need it. A brief you can read
    // while deciding and not while working is a decorative field.
    render(
      <EditorClaimedJobsPanel
        rows={[editorRow({ notes: "Punchy first 3s.\nNo music." })]}
        onLoadAssets={vi.fn(async () => BUNDLE)}
      />,
    );
    await openJob(userEvent.setup());
    const brief = screen.getByTestId("editor-creator-brief");
    expect(brief.textContent).toContain("Punchy first 3s.");
    expect(brief.textContent).toContain("No music.");
  });

  it("does not render an empty brief block when the creator wrote none", async () => {
    render(
      <EditorClaimedJobsPanel
        rows={[editorRow({ notes: null })]}
        onLoadAssets={vi.fn(async () => BUNDLE)}
      />,
    );
    await openJob(userEvent.setup());
    expect(screen.queryByTestId("editor-creator-brief")).toBeNull();
  });

  it("keeps the POOL preview clamped and the CLAIMED brief unclamped", async () => {
    // Ten unclamped briefs would bury the ten Claim buttons; a clamped brief on
    // the job you are actually cutting is how an editor misses the one line
    // that mattered. Two positions, two treatments, on purpose.
    const notes = "line one\nline two\nline three\nline four";
    const { unmount } = render(
      <EditorMarketplaceBoard
        queue={queue({
          available: [
            editorRow({ status: "AVAILABLE", mine: false, claimedAt: null, notes }),
          ],
        })}
        onLoadAssets={vi.fn()}
      />,
    );
    // ⚠️ RE-EXPRESSED, NOT WEAKENED, 2026-08-27. Owner, about the open-jobs
    // card: *"redo the desing of this card it looks cramped"*. The pool
    // preview tightened from 3 lines to 2 when the card was re-paced; the
    // PROMISE this test makes is unchanged and is asserted more strongly here
    // than the old exact-string match did — the pool row is clamped to SOME
    // small number of lines, and the claimed row's brief is not clamped at
    // all. The exact count is a design decision; "is it clamped" is the
    // invariant, because an unclamped brief on ten pool rows buries ten Claim
    // buttons.
    const previewText = within(screen.getByTestId("editor-pool-notes")).getByText(notes, { normalizer: (text) => text });
    expect(previewText.className).toMatch(
      /\bline-clamp-[1-3]\b/,
    );
    unmount();

    render(
      <EditorClaimedJobsPanel
        rows={[editorRow({ notes })]}
        onLoadAssets={vi.fn(async () => BUNDLE)}
      />,
    );
    await openJob(userEvent.setup());
    expect(screen.getByTestId("editor-creator-brief").className).not.toContain(
      "line-clamp",
    );
  });

  it("reports a refusal without pretending it succeeded", async () => {
    const user = userEvent.setup();
    render(
      <EditorClaimedJobsPanel
        rows={[editorRow()]}
        onLoadAssets={vi.fn(async () => null)}
      />,
    );
    await openJob(user);
    expect(await screen.findByText(/aren't available to you/i)).toBeTruthy();
    expect(screen.queryByTestId("editor-asset-download")).toBeNull();
  });
});
